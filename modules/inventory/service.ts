// =============================================================================
// modules/inventory/service.ts
// Business logic per inventory movements e livelli.
// =============================================================================

import { createHash } from 'node:crypto';
import { getPickupSummary } from '@/modules/customers/service';
import { counterClosePickups, counterPickupConflicts } from '@/lib/counter-close';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { createClient } from '@/lib/supabase/server';
import { AuthError, BusinessRuleError, stripRpcPrefix } from '@/lib/errors';
import type { UnitOfMeasure } from '@/lib/database.types';
import * as repo from './repository';
import { plansToCheck } from './lot-review';
import type { StockExitInput } from './schemas';
import {
  createMovementSchema,
  updateThresholdSchema,
  adjustStockSchema,
  recordFinishedGoodsWasteSchema,
  initialStockSchema,
  createBatchSchema,
  closeCounterSchema,
  counterCloseFormSchema,
  stockExitSchema,
  reconcileLotsSchema,
  type CloseCounterInput,
} from './schemas';
import type { InventoryLevel, InventoryMovement, LowStockAlert, IngredientBatch, ExpiringBatch,
  StockSearchResult, StockSearchRow, IngredientAnswer, FinishedAnswer } from './types';
import { stockSearchSchema, answerTargetSchema, movementsFilterSchema, MOVEMENTS_EXPORT_LIMIT,
  type MovementsFilter } from './schemas';
import { collectReferences, movementSource, type MovementSourceInput, type WithSource } from './provenance';
import { z } from 'zod';
import { stockAnswer, splitBatches, plannedUse, finishedFuture, romeToday } from './answer';
import { expectedStock } from '@/lib/fact-state';
import { actorLabel } from '@/lib/passage-receipt';
import { listOpenOrderLines } from '@/modules/ordering/service';
import type { CreateMovementInput, UpdateThresholdInput, AdjustStockInput,
  RecordFinishedGoodsWasteInput, InitialStockInput, CreateBatchInput } from './schemas';

// ---------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------

export async function listLevels(): Promise<InventoryLevel[]> {
  const orgId = await requireOrgId();
  return repo.listInventoryLevels(orgId);
}

export async function getLevelForIngredient(
  ingredientProductId: string,
): Promise<InventoryLevel | null> {
  const orgId = await requireOrgId();
  return repo.getLevelByIngredient(orgId, ingredientProductId);
}

export async function updateThreshold(raw: unknown): Promise<void> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Hai accesso in sola lettura.');
  const input: UpdateThresholdInput = updateThresholdSchema.parse(raw);
  const saved = await repo.updateThreshold(session.organizationId, input);
  if (saved !== input.minThreshold) {
    throw new BusinessRuleError('La soglia è cambiata o la giacenza manca. Ricarica la scheda prima di riprovare.');
  }
}

// ---------------------------------------------------------------------------
// Movements
// ---------------------------------------------------------------------------

export async function listMovements(
  filter: repo.MovementFilter = {},
  limit = 100,
): Promise<InventoryMovement[]> {
  const orgId = await requireOrgId();
  return (await repo.listMovements(orgId, filter, limit)).rows;
}

/** Saldo a fine giornata, esclusivamente dal registro. Una storia assente o
 * con unità discordanti non dimostra uno zero. Precisione del registro, 7 decimali. */
export async function stockThrough(ingredientIds: string[], day: string) {
  const rows = await repo.listDeltasThrough(await requireOrgId(), ingredientIds, day);
  const totals = new Map<string, { quantity: number; unit: string } | null>();
  for (const row of rows) {
    const id = row.ingredient_product_id;
    const prior = totals.get(id);
    if (prior === null) continue;
    const quantity = (prior?.quantity ?? 0) + Math.round(row.quantity_delta * 1e7);
    totals.set(id, (prior && prior.unit !== row.unit) || !Number.isSafeInteger(quantity)
      ? null : { quantity, unit: row.unit });
  }
  for (const balance of totals.values()) {
    if (balance) balance.quantity /= 1e7;
  }
  return totals;
}

// ---------------------------------------------------------------------------
// V4 — Provenienza: ogni movimento con la sua fonte apribile
// ---------------------------------------------------------------------------

/**
 * Aggiunge a ogni riga la fonte uniforme (`movementSource`). I riferimenti sono
 * riletti con il client di sessione e filtro org: un riferimento non riletto
 * resta un'etichetta senza link. Se la rilettura fallisce in blocco, le righe
 * escono comunque (solo etichette) con `partial: true`.
 */
export async function attachSources<T extends MovementSourceInput>(
  rows: ReadonlyArray<T>,
): Promise<{ rows: WithSource<T>[]; partial: boolean }> {
  const resolved = await readReferences(await requireOrgId(), rows);
  return {
    rows: rows.map((r) => ({ ...r, source: movementSource(r, resolved.index) })),
    partial: resolved.partial,
  };
}

function readReferences(orgId: string, rows: ReadonlyArray<MovementSourceInput>): Promise<repo.ResolvedReferences> {
  const refs = collectReferences(rows);
  if (!Object.values(refs).some(ids => ids.length)) {
    return Promise.resolve({ index: new Map(), partial: false });
  }
  return repo.resolveReferences(orgId, refs).catch(() => ({ index: new Map(), partial: true }));
}

function movementFilter(filter: MovementsFilter): repo.MovementFilter {
  return { ingredientProductId: filter.ingredient, movementType: filter.tipo, from: filter.dal, to: filter.al };
}

/** Il registro e il totale sono già consultabili mentre si verificano i collegamenti. */
export async function readMovementPage(filter: MovementsFilter, limit: number, withTotal = true) {
  const orgId = await requireOrgId();
  const { rows, total } = await repo.listMovements(orgId, movementFilter(filter), limit, withTotal);
  return { rows, total, references: readReferences(orgId, rows) };
}

export async function listMovementsWithSources(filter: MovementsFilter, limit = 100, withTotal = false) {
  const { rows, total, references } = await readMovementPage(filter, limit, withTotal);
  const { index, partial } = await references;
  return { rows: rows.map(row => ({ ...row, source: movementSource(row, index) })), total, partial };
}

/**
 * Export CSV: stessi filtri della pagina (schema STRETTO, un parametro non
 * valido è un errore), client di sessione + RLS, al massimo
 * MOVEMENTS_EXPORT_LIMIT righe. `truncated` = c'erano altre righe oltre il limite.
 */
export async function exportMovements(raw: unknown): Promise<{ rows: InventoryMovement[]; truncated: boolean; filter: MovementsFilter }> {
  const orgId = await requireOrgId();
  const filter = movementsFilterSchema.parse(raw);
  // La prima pagina include il totale esatto. Evitiamo una pagina in più per la riga 5.001.
  const { rows, total } = await repo.listMovements(orgId, movementFilter(filter), MOVEMENTS_EXPORT_LIMIT, true);
  if (total === null || rows.length !== Math.min(total, MOVEMENTS_EXPORT_LIMIT)) {
    throw new BusinessRuleError('Lettura incompleta dei movimenti.');
  }
  return { rows, truncated: total > MOVEMENTS_EXPORT_LIMIT, filter };
}

/** Resoconto di produzione: i movimenti che il piano ha scritto nei due registri. */
export async function getPlanMovements(rawPlanId: unknown) {
  const orgId = await requireOrgId();
  const planId = z.string().uuid().parse(rawPlanId);
  const [ingredients, finished] = await Promise.all([
    soft(repo.listPlanIngredientMovements(orgId, planId)),
    soft(repo.listPlanFinishedMovements(orgId, planId)),
  ]);
  return { ingredients, finished };
}

// movement_type → quantity_delta sign convention (must match DB CHECK constraints)
const MUST_BE_NEGATIVE: CreateMovementInput['movementType'][] = [
  'production_usage',
  'waste',
  'return_to_supplier',
];
const MUST_BE_POSITIVE: CreateMovementInput['movementType'][] = [
  'purchase_receipt',
  'initial_stock',
];

// La guardia "no stock sotto zero" per i movimenti operativi in uscita (waste,
// return_to_supplier) vive nella RPC record_inventory_movement (059): lì è
// valutata SOTTO LOCK della giacenza, quindi regge anche con richieste
// concorrenti (qui era una lettura separata dall'insert → race). P0052.

function normalizeSign(input: CreateMovementInput): CreateMovementInput {
  let delta = input.quantityDelta;
  if (MUST_BE_NEGATIVE.includes(input.movementType)) {
    delta = -Math.abs(delta);
  } else if (MUST_BE_POSITIVE.includes(input.movementType)) {
    delta = Math.abs(delta);
  }
  // Vincolo DB reference_consistency: reference_type e reference_id vanno
  // valorizzati in coppia. Se ne arriva solo uno, azzera entrambi.
  const hasRef = !!input.referenceType && !!input.referenceId;
  return {
    ...input,
    quantityDelta: delta,
    referenceType: hasRef ? input.referenceType : undefined,
    referenceId:   hasRef ? input.referenceId : undefined,
  };
}

export async function recordMovement(raw: unknown): Promise<InventoryMovement> {
  const orgId = await requireOrgId();
  const input: CreateMovementInput = createMovementSchema.parse(raw);
  const normalized = normalizeSign(input);

  // 059: unico write-path = RPC (org-check, ruolo, unità, guardia stock).
  return repo.insertMovement(orgId, normalized);
}

/**
 * P0-3 — Invenduto/scarto PRODOTTI FINITI (fine giornata). Scrive SOLO sul
 * ledger finished_goods_movements ('waste', delta negativo, append-only): le
 * materie prime non c'entrano — quelle si consumano in produzione. La vista
 * teorica (056) sottrae il buttato dalla rimanenza del giorno.
 * Riservata a owner/baker; il viewer è sola lettura.
 */
export async function recordFinishedGoodsWaste(raw: unknown): Promise<void> {
  const session = await requireSession();
  if (session.role === 'viewer') {
    throw new AuthError('Non hai i permessi per registrare l\'invenduto.');
  }
  const input: RecordFinishedGoodsWasteInput = recordFinishedGoodsWasteSchema.parse(raw);

  // 059: RPC record_finished_goods_waste (org-check su ricetta, viewer escluso).
  await repo.insertFinishedGoodsWaste({
    recipeId: input.recipeId,
    quantity: input.quantity,
    notes: `${input.reason}${input.note?.trim() ? ` — ${input.note.trim()}` : ''}`,
    requestKey: input.requestKey,
  });
}

/**
 * R4 (092) — scarto o reso al fornitore di una MATERIA PRIMA: il registro e i lotti
 * scendono insieme. Prima il registro scendeva e i lotti restavano com'erano.
 * L'esito dichiara i lotti toccati e la quota senza lotto (mai compensata).
 */
export async function recordStockExit(raw: unknown, recovering?: 'inspect' | 'retry'): Promise<repo.StockExitRow> {
  const session = await requireSession();
  if (session.role === 'viewer') {
    throw new AuthError('Non hai i permessi per modificare il magazzino.');
  }
  const input: StockExitInput = stockExitSchema.parse(raw);
  return repo.recordStockExitRpc({
    verify: recovering ? { org: session.organizationId, user: session.userId, inspectOnly: recovering === 'inspect' } : undefined,
    ingredientProductId: input.ingredientProductId, kind: input.kind, quantity: input.quantity, unit: input.unit,
    batchId: input.batchId, notes: input.notes || null, requestKey: input.requestKey,
  });
}

/** R4 (092): registro contro lotti. Quantità senza lotto e lotti oltre il registro restano visibili. */
export async function getLotCoverage(ingredientProductIds?: string[]): Promise<repo.LotCoverageRow[]> {
  const orgId = await requireOrgId();
  return repo.listLotCoverage(orgId, ingredientProductIds);
}

export async function getLotReview(rawProduct?: unknown) {
  const orgId = await requireOrgId();
  return repo.listLotReview(orgId, z.string().uuid().optional().parse(rawProduct));
}

export async function countReceiptsForStocktake(today: string, tab: 'open' | 'expected') {
  return repo.countReceiptsForStocktake(await requireOrgId(), z.string().date().parse(today), tab);
}

export async function getPlansForStocktake(today: string) {
  return plansToCheck(await repo.listPlanLinesForStocktake(await requireOrgId(), z.string().date().parse(today)));
}

export async function getRecentLotCounts(rawProduct: unknown) {
  const orgId = await requireOrgId();
  return repo.listRecentLotCounts(orgId, z.string().uuid().parse(rawProduct));
}

export async function reconcileLots(raw: unknown) {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Hai accesso in sola lettura.');
  return repo.reconcileInventoryLots(reconcileLotsSchema.parse(raw));
}

export type CounterCloseStatus = 'recorded' | 'none' | 'replayed' | 'failed';
export interface CounterCloseOutcome {
  key: string;
  recipeId: string;
  status: CounterCloseStatus;
  message: string | null;
  /** 092: numeri della rilevazione registrata (null per righe fallite). */
  counted: number | null;
  wasted: number | null;
  kept: number | null;
  /** contati − registrati al momento del conteggio: rettifica di conteggio, né vendita né scarto. */
  difference: number | null;
}

/**
 * V7 — chiusura banco multi-prodotto: UNA conferma, esito PER RIGA (072).
 * Una riga rifiutata non annulla le altre; la riprova con la stessa chiave non
 * scarica due volte. Riservata a owner/baker (il viewer è sola lettura, come
 * la RPC che lo rifiuta comunque).
 */
export async function closeCounter(raw: unknown): Promise<CounterCloseOutcome[]> {
  await requireCounterWriter();
  return postCounterLines(closeCounterSchema.parse(raw).lines);
}

async function requireCounterWriter() {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per registrare l’invenduto.');
  return session;
}

export async function getCounterClosePickups(day: string) {
  return counterClosePickups((await getPickupSummary(day)).summary);
}

/** Come nella vendita rapida, il consenso vale soltanto per i ritiri e i conteggi appena riletti.
 * La RPC continua a controllare il saldo sotto lock e a riconoscere ogni chiave già registrata. */
export async function closeCounterFromForm(raw: unknown) {
  const session = await requireCounterWriter();
  const { day, lines, confirmed } = counterCloseFormSchema.parse(raw);
  if (day !== romeToday(new Date())) throw new BusinessRuleError('È cambiato il giorno. Riapri la chiusura e ricontrolla il banco.');
  const current = await getPickupSummary(day).catch(() => {
    throw new BusinessRuleError('Non riesco a verificare i ritiri di oggi. Riprova prima di chiudere il banco.');
  });
  const pickups = counterClosePickups(current.summary);
  const conflicts = counterPickupConflicts(lines, pickups);
  if (conflicts) {
    const ids = new Set(lines.map(l => l.recipeId));
    const open = current.orders.flatMap(o => {
      if (o.status === 'cancelled' || o.status === 'delivered') return [];
      return o.items.filter(i => !i.recipeId || ids.has(i.recipeId))
        .map(i => [o.id, o.pickupTime, o.status, i.id, i.recipeId, i.quantity]);
    });
    const fingerprint = createHash('sha256').update(JSON.stringify([
      session.organizationId, session.userId, day, lines, conflicts, open,
    ])).digest('hex');
    if (confirmed !== fingerprint) {
      return { status: 'confirm' as const, fingerprint, conflicts, pickups, changed: confirmed !== undefined };
    }
  }
  return { status: 'done' as const, outcomes: await postCounterLines(lines) };
}

async function postCounterLines(lines: CloseCounterInput['lines']): Promise<CounterCloseOutcome[]> {
  const keys = new Set(lines.map((l) => l.key));
  if (keys.size !== lines.length) throw new BusinessRuleError('Righe duplicate nella chiusura.');
  const res = await repo.closeCounterBatch(lines);
  const known: CounterCloseStatus[] = ['recorded', 'none', 'replayed', 'failed'];
  return res.map((r) => ({
    key: r.key,
    recipeId: r.recipeId,
    status: (known as string[]).includes(r.status) ? (r.status as CounterCloseStatus) : 'failed',
    message: r.message ? stripRpcPrefix(r.message) : null,
    counted: r.counted, wasted: r.wasted, kept: r.kept, difference: r.difference,
  }));
}

// P5 round 2: il saldo della chiusura banco si legge con la rimanenza in una sola
// lettura (reporting.getCounterCloseSnapshot, vista 083), non più con una query a parte.

/** Rettifiche delle materie prime o conteggi del banco nel giorno civile di Roma. */
export async function listTodayCounts(kind: 'materia' | 'banco', now: Date = new Date()) {
  const orgId = await requireOrgId();
  return repo.listTodayCounts(orgId, kind, romeToday(now));
}

export interface AdjustStockResult {
  previousQuantity: number;
  newQuantity: number;
  delta: number;
  unit: UnitOfMeasure;
  /** true = stessa richiesta già registrata (risposta persa): esito di allora, nessun nuovo movimento. */
  replayed: boolean;
}

/**
 * Conteggio: porta lo stock di un ingrediente ESATTAMENTE al conteggio reale.
 * Il database calcola la differenza sul saldo sotto lock e la registra come
 * movimento manual_adjustment (il trigger riproietta inventory_levels). Con
 * `expectedQuantity` un saldo cambiato nel frattempo respinge il conteggio (P0271);
 * con `requestKey` la ripetizione restituisce l'esito già registrato.
 * Riservata a owner/baker; il viewer è sola lettura.
 */
export async function adjustStockToCount(raw: unknown, recovering?: 'inspect' | 'retry'): Promise<AdjustStockResult> {
  const session = await requireSession();
  if (session.role === 'viewer') {
    throw new AuthError('Non hai i permessi per rettificare il magazzino.');
  }

  const input: AdjustStockInput = adjustStockSchema.parse(raw);

  // 089: conteggio, saldo visto e differenza nella STESSA transazione, sotto lock
  // (record_inventory_count). Prima il delta nasceva qui, da una lettura separata: due
  // conteggi partiti dallo stesso saldo si sommavano (audit §4).
  const result = await repo.recordInventoryCount({
    verify: recovering ? { org: session.organizationId, user: session.userId, inspectOnly: recovering === 'inspect' } : undefined,
    ingredientProductId: input.ingredientProductId,
    counted: input.countedQuantity,
    unit: input.unit,
    expectedBalance: input.expectedQuantity,
    requestKey: input.requestKey,
  });
  if (result.delta === 0 && !result.replayed) {
    throw new BusinessRuleError('Lo stock è già allineato al conteggio inserito.');
  }
  return { previousQuantity: result.previous, newQuantity: result.counted, delta: result.delta, unit: result.unit, replayed: result.replayed };
}

/**
 * Carico iniziale di stock per un ingrediente.
 * Shortcut: crea un movimento di tipo 'initial_stock' con delta positivo.
 */
export async function recordInitialStock(raw: unknown): Promise<InventoryMovement> {
  const orgId = await requireOrgId();
  const input: InitialStockInput = initialStockSchema.parse(raw);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();

  const movement: CreateMovementInput = {
    ingredientProductId: input.ingredientProductId,
    movementType:        'initial_stock',
    quantityDelta:       input.quantity,
    unit:                input.unit,
    notes:               input.notes || undefined,
  };

  return repo.insertMovement(orgId, movement);
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

export async function getLowStockAlerts(): Promise<LowStockAlert[]> {
  const orgId = await requireOrgId();
  return repo.listLowStockAlerts(orgId);
}

// Il dispositivo memorizza solo impronte opache. Un movimento o una soglia cambiata
// generano una nuova segnalazione, anche se il numero di ingredienti rimane uguale.
export async function getStockAlertKeys(): Promise<string[]> {
  const orgId = await requireOrgId();
  const versions = await repo.listStockAlertVersions(orgId);
  return versions.map(v => createHash('sha256').update(JSON.stringify([orgId, ...v])).digest('hex').slice(0, 24));
}

// ---------------------------------------------------------------------------
// Lotti e scadenze
// ---------------------------------------------------------------------------

/**
 * Registra un lotto ricevuto (lotto fornitore + scadenza). NON crea movimenti:
 * lo stock è già stato caricato dalla ricezione ordine; il lotto è il livello
 * di tracciabilità HACCP sopra il ledger.
 */
export async function recordBatch(raw: unknown): Promise<string> {
  await requireOrgId();
  const input: CreateBatchInput = createBatchSchema.parse(raw);
  return repo.insertBatch({
    ingredientProductId: input.ingredientProductId,
    purchaseOrderId:     input.purchaseOrderId || null,
    lotNumber:           input.lotNumber || null,
    expiryDate:          input.expiryDate,
    quantity:            input.quantity,
    unit:                input.unit,
    notes:               input.notes || null,
  });
}

export async function getBatchesForOrder(purchaseOrderId: string): Promise<IngredientBatch[]> {
  const orgId = await requireOrgId();
  return repo.listBatchesForOrder(orgId, purchaseOrderId);
}

/** Per scarti e resi leggiamo soltanto l'ingrediente scelto e i suoi lotti con residuo. */
export async function getOpenBatches(rawId: unknown) {
  const { organizationId: orgId, role } = await requireSession();
  if (role === 'viewer') throw new AuthError('Hai accesso in sola lettura.');
  const id = stockExitSchema.shape.ingredientProductId.parse(rawId);
  const [lots, [coverage]] = await Promise.all([
    repo.listActiveBatches(orgId, id),
    repo.listLotCoverage(orgId, [id]),
  ]);
  if (coverage && coverage.openLots !== lots.length) {
    throw new BusinessRuleError('I lotti sono cambiati durante la lettura. Ricarica l’elenco.');
  }
  return { lots, coverage: coverage ?? null, today: romeToday(new Date()) };
}

/** Lotti in scadenza entro N giorni (default 7) con ricette suggerite. */
export async function getExpiringBatches(withinDays = 7): Promise<ExpiringBatch[]> {
  const orgId = await requireOrgId();
  return repo.listExpiringBatches(orgId, withinDays);
}

// ---------------------------------------------------------------------------
// V3 — «Quanto ho adesso?»: ricerca e schede risposta (sola lettura).
// Parametri validati con Zod, letture con il client di sessione + RLS.
// ---------------------------------------------------------------------------

/** Esegue una lettura e trasforma il fallimento in `null` (→ «non disponibile»). */
async function soft<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export async function searchStock(raw: unknown): Promise<StockSearchResult> {
  const orgId = await requireOrgId();
  const { q } = stockSearchSchema.parse(raw);

  const [ingredients, recipes, lots] = await Promise.all([
    soft(repo.searchIngredients(orgId, q)),
    soft(repo.searchRecipes(orgId, q)),
    soft(repo.searchLots(orgId, q)),
  ]);
  const ingIds = (ingredients ?? []).map((i) => i.id);
  const recIds = (recipes ?? []).map((r) => r.id);
  const [ingLevels, finLevels, ingLast, finLast] = await Promise.all([
    soft(repo.listIngredientLevelsFor(orgId, ingIds)),
    soft(repo.listFinishedLevelsFor(orgId, recIds)),
    soft(repo.searchLastMovements(orgId, ingIds, 'materia')),
    soft(repo.searchLastMovements(orgId, recIds, 'finito')),
  ]);

  const rowFor = (
    kind: 'materia' | 'finito',
    id: string,
    levels: repo.LevelSnapshot[] | null,
    ledger: typeof ingLast,
  ) => {
    const level = levels?.find((l) => l.productId === id) ?? null;
    const last = ledger?.get(id);
    return {
      answer: stockAnswer({
        readFailed: levels === null || last === undefined,
        currentQuantity: level ? level.currentQuantity : null,
        hasMovements: !!last,
      }),
      lastMovement: last ? { movementType: last.movementType, createdAt: last.createdAt } : null,
    };
  };

  const rows: StockSearchRow[] = [
    ...(ingredients ?? []).map((i) => ({
      kind: 'materia' as const, id: i.id, name: i.name, unit: i.unit as UnitOfMeasure, isActive: i.isActive,
      ...rowFor('materia', i.id, ingLevels, ingLast),
    })),
    ...(recipes ?? []).map((r) => ({
      kind: 'finito' as const, id: r.id, name: r.emoji ? `${r.emoji} ${r.name}` : r.name, unit: 'pz' as const, isActive: true,
      ...rowFor('finito', r.id, finLevels, finLast),
    })),
  ];

  return {
    q,
    rows,
    lots: (lots ?? []).map((l) => ({ ...l, unit: l.unit as UnitOfMeasure })),
    partial: [ingredients, recipes, lots, ingLevels, finLevels, ingLast, finLast].includes(null),
  };
}

/** Saldo e azioni non attendono la verifica dei documenti dei singoli movimenti. */
export async function getStockCard(raw: unknown, { showRecent = true } = {}) {
  const orgId = await requireOrgId();
  const { id, kind } = answerTargetSchema.parse(raw);
  const [ingredient, recipe, level, ledger] = await Promise.all([
    kind === 'materia' ? repo.getIngredientHead(orgId, id) : null,
    kind === 'finito' ? repo.getRecipeHead(orgId, id) : null,
    soft(kind === 'materia'
      ? repo.getLevelByIngredient(orgId, id).then(row => ({ quantity: row?.currentQuantity ?? null, threshold: row?.minThreshold ?? null }))
      : repo.listFinishedLevelsFor(orgId, [id]).then(([row]) => ({ quantity: row?.currentQuantity ?? null, threshold: null }))),
    soft(kind === 'materia' ? repo.listIngredientLedger(orgId, id, showRecent ? 3 : 1) : repo.listFinishedLedger(orgId, id, 3)),
  ]);
  const head = ingredient ?? recipe;
  if (!head) return null;
  // Con lo storico aperto serve solo la data dell'ultimo movimento reale:
  // i filtri possono nasconderlo e i collegamenti sono già verificati dallo storico.
  const rows = showRecent ? ledger ?? [] : [];
  return {
    name: head.name,
    sku: ingredient?.sku ?? null,
    minThreshold: level?.threshold ?? null,
    lastMovement: ledger?.[0] ?? null,
    isActive: ingredient?.isActive ?? true,
    unit: ingredient ? ingredient.unit as UnitOfMeasure : null,
    answer: stockAnswer({
      readFailed: level === null || ledger === null,
      currentQuantity: level?.quantity ?? null,
      hasMovements: (ledger?.length ?? 0) > 0,
    }),
    recent: ledger === null ? null : { rows, references: readReferences(orgId, rows) },
    at: new Date().toISOString(),
  };
}

export async function getIngredientAnswer(rawId: unknown, now = new Date(), rawLotId?: unknown): Promise<IngredientAnswer | null> {
  const orgId = await requireOrgId();
  const { id } = answerTargetSchema.parse({ kind: 'materia', id: rawId });
  const head = await repo.getIngredientHead(orgId, id);
  if (!head) return null;
  const unit = head.unit as UnitOfMeasure;
  const today = romeToday(now);

  const [level, ledger, batches, lines, planned] = await Promise.all([
    // { l } = lettura riuscita (l null = riga di proiezione assente); null = fallita.
    soft(repo.getLevelByIngredient(orgId, id).then((l) => ({ l }))),
    soft(repo.listIngredientLedger(orgId, id, 1)),
    soft(repo.listActiveBatches(orgId, id)),
    soft(listOpenOrderLines(id)),
    soft(repo.listPlannedUseLines(orgId, id, today)),
  ]);
  const last = ledger?.[0] ?? null;
  const lastWithSource = last ? (await attachSources([last])).rows[0] : null;
  const lotId = z.string().uuid().safeParse(rawLotId);
  const selectedLot = lotId.success
    ? batches?.find(b => b.id === lotId.data) ?? await soft(repo.getAnswerBatch(orgId, id, lotId.data))
    : null;
  return {
    kind: 'materia',
    id: head.id,
    name: head.name,
    unit,
    isActive: head.isActive,
    answer: stockAnswer({
      readFailed: ledger === null || level === null,
      currentQuantity: level?.l ? Number(level.l.currentQuantity) : null,
      hasMovements: !!last,
    }),
    lastMovement: lastWithSource,
    batches: batches ? splitBatches(batches, today) : null,
    ...(rawLotId !== undefined && { selectedLot }),
    incoming: lines ? expectedStock(lines, unit) : null,
    plannedUse: planned
      ? plannedUse(planned.map((p) => ({ ...p, unit: p.unit as UnitOfMeasure })), unit, today)
      : null,
  };
}

export async function getFinishedAnswer(rawId: unknown, now = new Date()): Promise<FinishedAnswer | null> {
  const orgId = await requireOrgId();
  const { id } = answerTargetSchema.parse({ kind: 'finito', id: rawId });
  const head = await repo.getRecipeHead(orgId, id);
  if (!head) return null;
  const today = romeToday(now);

  const [levels, recent, todayRow, reservations, planned] = await Promise.all([
    soft(repo.listFinishedLevelsFor(orgId, [id])),
    soft(repo.listFinishedLedger(orgId, id, 10)),
    soft(repo.getFinishedTodayRow(orgId, id, today).then((r) => ({ r }))),
    soft(repo.listReservationLines(orgId, id, today)),
    soft(repo.listPlannedOutputLines(orgId, id, today, head.piecesPerBatch)),
  ]);
  const level = levels?.[0] ?? null;
  const recentWithSource = recent ? (await attachSources(recent)).rows : [];
  return {
    kind: 'finito',
    id: head.id,
    name: head.name,
    emoji: head.emoji,
    answer: stockAnswer({
      readFailed: levels === null || recent === null,
      currentQuantity: level ? level.currentQuantity : null,
      hasMovements: (recent?.length ?? 0) > 0,
    }),
    recent: recentWithSource,
    today: todayRow?.r ?? null,
    todayReadFailed: todayRow === null,
    future: reservations && planned ? finishedFuture(reservations, planned, today) : null,
  };
}

/**
 * V5 — «chi ha confermato e quando» per la ricevuta di passaggio, dal registro.
 * Con reportReadFailure il chiamante può distinguere una lettura fallita da un registro senza movimenti.
 */
export async function getPassageActor(
  referenceType: 'purchase_receipt' | 'production_plan',
  rawId: unknown,
  { reportReadFailure = false }: { reportReadFailure?: boolean } = {},
): Promise<{ actor: string | null; at: string } | null> {
  const session = await requireSession();
  const id = z.string().uuid().parse(rawId);
  const posting = repo.getLastPosting(session.organizationId, referenceType, id);
  const row = reportReadFailure ? await posting : await soft(posting);
  if (!row) return null;
  return { actor: actorLabel(row.performedBy, session.userId), at: row.createdAt };
}
