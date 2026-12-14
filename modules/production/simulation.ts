// =============================================================================
// modules/production/simulation.ts — «Cosa riesco a produrre domani?»
//
// Simulazione PURA di un piano non salvato: nessun database, nessun modello.
// Stessa funzione in chat (Telegram, e WhatsApp con lo stesso motore) e nella
// pagina dell'app, che la ricalcola a ogni tocco senza tornare al server.
//
//   1. Righe: per ogni ricetta si sommano prima i pezzi chiesti (due righe da 10
//      brioche sono 20 brioche, una dose), poi si arrotonda a dosi intere con la
//      resa della ricetta, o con una resa valida SOLO per la simulazione (la
//      ricetta non cambia). Le dosi chieste esplicitamente restano e si sommano.
//      Se per quel giorno c'è già una bozza, le quantità chieste si sommano o
//      sostituiscono quelle del piano: lo decide la persona, mai il calcolo.
//   2. Fabbisogno CONGIUNTO: le ricette che condividono un ingrediente si contano
//      insieme (`sumRequirements`, precisione piena), poi il confronto con il
//      saldo utilizzabile alla data del piano, tolto ciò che useranno PRIMA gli altri piani aperti (da
//      oggi al giorno prima di quello simulato, solo le dosi non ancora postate).
//      Un saldo mai registrato resta sconosciuto, non zero. Una ricetta senza
//      ingredienti registrati non vale zero: la copertura resta indeterminata,
//      la parte nota si calcola lo stesso e la ricetta da completare è nominata.
//   3. Suggerimento: quante dosi di una riga stanno nel saldo tenendo ferme le
//      altre (stessa tolleranza dei float della copertura: 1,4 − 0,9 non perde
//      la seconda crostata).
//   4. Ciò che il calcolo NON prova resta detto accanto alla decisione: merce in
//      arrivo (mai sommata al saldo), piani successivi che resterebbero scoperti,
//      lotti scaduti dentro il saldo, saldi sconosciuti, rese di sola
//      simulazione, forno e personale. Ciò che CAMBIA la decisione (un piano di
//      prima sullo stesso ingrediente, lotti scaduti che creano una mancanza) sta
//      nella prima risposta, con le quantità.
//   5. Dosi, pezzi e porzioni restano distinti: «3 dosi → 3 crostate (24 porzioni)».
//
// Le frasi italiane nascono qui, dagli stessi numeri, per chat e app: la stessa
// domanda ha la stessa risposta nei due canali.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';
import { formatQuantityFull } from '@/lib/units';
import { doseSum } from './doses';
import { netOfExpiry } from './planning-stock';
import { QUANTITY_EPS as EPS, sumRequirements, type RecipeBomForReq } from './requirements';
import type { CoverageCounter, CoverageOrder } from './pickup-coverage';

export interface SimRecipe extends RecipeBomForReq {
  name: string;
  /** Pezzi per dose dichiarati in ricetta (resa in pezzi). null = resa non dichiarata. */
  piecesPerBatch: number | null;
  /** Porzioni per dose (`base_portions`): una crostata da 8 porzioni resta UNA crostata. null = non dichiarate. */
  portionsPerBatch: number | null;
}

/** Una riga chiesta: in pezzi oppure in dosi. */
export interface SimRequest {
  recipeId: string;
  /** Pezzi chiesti. null = la richiesta è in dosi (`batches`). */
  pieces: number | null;
  /** Dosi chieste quando `pieces` è null. */
  batches: number | null;
  /** Resa usata SOLO per questa simulazione (pezzi per dose): la ricetta resta com'è. */
  yieldOverride?: number | null;
}

export interface SimPlan {
  id: string;
  status: 'draft' | 'in_progress' | 'completed' | 'cancelled';
  updatedAt: string;
  items: { recipeId: string; batchCount: number; notes?: string | null }[];
}

export interface SimIncoming {
  ingredientId: string;
  orderId: string;
  /** Residuo (ordinato − ricevuto) nell'unità di magazzino. */
  quantity: number;
  expectedDate: string | null;
  supplierName: string | null;
}

/** Tutto ciò che la simulazione legge: serializzabile, viaggia anche verso la pagina. */
export interface SimWorld {
  /** Giorno simulato (YYYY-MM-DD). */
  date: string;
  recipes: SimRecipe[];
  /** Saldi registrati, limitati ai lotti tracciati per le basi. Assente = mai registrato. */
  stock: Record<string, number>;
  /** Merce attesa da ordini aperti con invio attestato: mostrata a parte, mai sommata al saldo. */
  incoming: SimIncoming[];
  /** Ordini aperti con invio non attestato: non sono «in arrivo». */
  unconfirmedIncoming: { ingredientId: string; orderId: string }[];
  /**
   * Consumo degli ALTRI piani aperti (bozza o in corso, da oggi in poi, dosi non ancora postate), per
   * ingrediente: `before` sono i giorni prima di quello simulato (usano il saldo per primi), `after` quelli dopo.
   * Il piano del giorno simulato non c'è mai: è quello che si sta esaminando.
   */
  committed: Record<string, { before: SimCommitted; after: SimCommitted }>;
  /** Quantità del saldo in lotti con scadenza PRIMA del giorno simulato, per ingrediente (unità di magazzino). */
  expired?: Record<string, number>;
  /**
   * Ritiri prenotati per il giorno simulato sulle sue ricette (e voci senza ricetta), con i pezzi già caricati a
   * banco dal piano e le dosi già postate: l'anteprima dice se le dosi li coprono (pickup-coverage.ts).
   */
  pickups?: SimPickups;
  /** Piano già presente per il giorno simulato. */
  plan: SimPlan | null;
}

export interface SimPickups {
  orders: CoverageOrder[];
  counter?: CoverageCounter | null;
  /** Pezzi caricati a banco dal piano del giorno, per ricetta. */
  produced: Record<string, number>;
  /** Dosi già postate del piano del giorno, per ricetta. */
  posted: Record<string, number>;
}

export interface SimCommitted {
  quantity: number;
  dates: string[];
  /** Quota che scadrebbe comunque prima del giorno simulato, anche senza il piano precedente. */
  usedBeforeExpiry?: number;
}

export type ExistingMode = 'add' | 'replace';

export interface SimLine {
  recipeId: string;
  recipeName: string;
  /** Dosi intere: è ciò che il piano salva. */
  batches: number;
  /** Pezzi chiesti (null = chiesta in dosi, o riga del piano non nominata). */
  pieces: number | null;
  /** Resa usata: di simulazione se c'è, altrimenti quella della ricetta. */
  piecesPerBatch: number | null;
  /** Porzioni per dose della ricetta (mai pezzi). */
  portionsPerBatch: number | null;
  yieldSource: 'catalog' | 'simulation' | null;
  /** Pezzi che escono dalle dosi (batches × resa). */
  madePieces: number | null;
  /** Dosi della stessa ricetta già nel piano del giorno, prima della richiesta. */
  before: number | null;
  /** Riga del piano non nominata nella richiesta: resta com'è. */
  untouched: boolean;
}

export interface SimNeedPart { recipeId: string; recipeName: string; batches: number; perBatch: number; quantity: number }

export interface SimNeed {
  ingredientId: string;
  name: string;
  unit: UnitOfMeasure;
  /** Fabbisogno congiunto a precisione piena. */
  required: number;
  parts: SimNeedPart[];
  /** Saldo registrato; null = mai registrato. */
  stock: number | null;
  /** Saldo al netto dei lotti scaduti e dei piani precedenti. null = saldo sconosciuto. */
  available: number | null;
  shortage: number;
  /** Mancanza se gli altri piani aperti non usassero prima lo stesso ingrediente. */
  shortageWithoutOthers: number;
  status: 'ok' | 'short' | 'unknown' | 'unit_incompatible';
  incoming: SimIncoming[];
  unconfirmedOrders: number;
  committed: { before: SimCommitted; after: SimCommitted } | null;
  /** Quanto mancherebbe ai piani dei giorni dopo, se questo piano si fa (0 = nulla, o mancava comunque). */
  laterShortage: number;
  /** Quota esclusa perché scade prima del giorno simulato. */
  expired: number;
}

export interface SimFit {
  recipeId: string;
  recipeName: string;
  /** Dosi massime di questa riga tenendo ferme le altre, con il saldo registrato. */
  maxBatches: number;
  maxPieces: number | null;
  batches: number;
  /** Ingredienti che la limitano (quelli che oggi mancano). */
  limitedBy: string[];
}

export interface SimResult {
  date: string;
  lines: SimLine[];
  needs: SimNeed[];
  /** Ricette senza ingredienti registrati: fuori dal conto, la copertura resta indeterminata. */
  incomplete: { recipeId: string; recipeName: string }[];
  verdict: 'covered' | 'short' | 'unknown';
  /** Riga da ridurre perché il piano stia nel saldo, tenendo ferme le altre. */
  fit: SimFit | null;
}

export type Resolution =
  | { kind: 'lines'; lines: SimLine[] }
  /** Manca la resa di una ricetta chiesta in pezzi: si chiede SOLO quella. */
  | { kind: 'missing_yield'; recipeId: string; recipeName: string; index: number }
  /** C'è già una bozza per il giorno: sommare o sostituire lo decide la persona. */
  | { kind: 'needs_mode'; plan: SimPlan }
  /** Il piano del giorno non è più una bozza: la simulazione non lo riscrive. */
  | { kind: 'plan_locked'; plan: SimPlan }
  | { kind: 'unknown_recipe'; recipeId: string };

const ceilDiv = (pieces: number, perBatch: number) => Math.max(1, Math.ceil(pieces / perBatch - EPS));

/**
 * Dosi intere di una ricetta: i pezzi chiesti (già sommati fra tutte le righe) si arrotondano UNA volta, le dosi
 * chieste esplicitamente si aggiungono così come sono. Senza resa in pezzi contano solo le dosi esplicite.
 */
export function wholeBatches(explicitBatches: number, pieces: number, perBatch: number | null): number {
  const fromPieces = pieces > 0 && perBatch !== null && perBatch > 0 ? ceilDiv(pieces, perBatch) : 0;
  return doseSum(explicitBatches + fromPieces) || 1;
}

/**
 * Righe finali del giorno: pezzi → dosi, poi l'incontro con la bozza esistente. Le dosi sono ASSOLUTE:
 * ripetere la stessa conferma non somma due volte (chi salva scrive queste righe, non un incremento).
 *
 * Per ricetta si sommano PRIMA i pezzi chiesti e solo dopo si arrotonda a dosi intere: due righe da 10 brioche
 * (20 per dose) sono una dose, non due. Le dosi chieste esplicitamente restano e si aggiungono: «una dose e 10
 * pezzi» sono 2 dosi (30 pezzi chiesti, 40 che escono).
 */
export function resolveLines(world: SimWorld, requests: readonly SimRequest[], mode: ExistingMode | null): Resolution {
  const acc = new Map<string, { recipe: SimRecipe; explicit: number; pieces: number; askedPieces: boolean; override: number | null; firstPieceIndex: number }>();
  for (const [index, r] of requests.entries()) {
    const recipe = world.recipes.find((x) => x.id === r.recipeId);
    if (!recipe) return { kind: 'unknown_recipe', recipeId: r.recipeId };
    const a = acc.get(recipe.id) ?? { recipe, explicit: 0, pieces: 0, askedPieces: false, override: null, firstPieceIndex: -1 };
    if (r.yieldOverride && r.yieldOverride > 0) a.override = r.yieldOverride;
    if (r.pieces !== null) {
      a.pieces += r.pieces;
      if (!a.askedPieces) a.firstPieceIndex = index;
      a.askedPieces = true;
    } else {
      a.explicit = doseSum(a.explicit + (r.batches && r.batches > 0 ? r.batches : 1));
    }
    acc.set(recipe.id, a);
  }
  // La sola domanda che manca: la resa della prima ricetta chiesta in pezzi che non ce l'ha.
  const missing = [...acc.values()].filter((a) => a.askedPieces && (a.override ?? a.recipe.piecesPerBatch) === null)
    .sort((x, y) => x.firstPieceIndex - y.firstPieceIndex)[0];
  if (missing) return { kind: 'missing_yield', recipeId: missing.recipe.id, recipeName: missing.recipe.name, index: missing.firstPieceIndex };

  const asked = new Map<string, SimLine>();
  for (const a of acc.values()) {
    const perBatch = a.override ?? a.recipe.piecesPerBatch;
    const batches = a.askedPieces ? a.explicit + ceilDiv(a.pieces, perBatch!) : a.explicit;
    asked.set(a.recipe.id, {
      recipeId: a.recipe.id, recipeName: a.recipe.name, batches,
      // Pezzi chiesti in tutto: quelli detti più quelli delle dosi dette (se la resa li dà).
      pieces: a.askedPieces ? a.pieces + (perBatch !== null ? a.explicit * perBatch : 0) : null,
      piecesPerBatch: perBatch, portionsPerBatch: a.recipe.portionsPerBatch ?? null,
      yieldSource: a.override ? 'simulation' : perBatch !== null ? 'catalog' : null,
      madePieces: perBatch !== null ? batches * perBatch : null, before: null, untouched: false,
    });
  }

  const plan = world.plan && world.plan.items.length > 0 ? world.plan : null;
  if (!plan) return { kind: 'lines', lines: [...asked.values()] };
  if (plan.status !== 'draft') return { kind: 'plan_locked', plan };
  if (!mode) return { kind: 'needs_mode', plan };

  const lines: SimLine[] = [];
  for (const item of plan.items) {
    const recipe = world.recipes.find((x) => x.id === item.recipeId);
    const ask = asked.get(item.recipeId);
    if (ask) {
      const batches = mode === 'add' ? doseSum(item.batchCount + ask.batches) : ask.batches;
      const madePieces = ask.piecesPerBatch !== null ? batches * ask.piecesPerBatch : null;
      // Sommate al piano, le righe si leggono per quello che esce in tutto (pezzi se la resa li dà).
      const pieces = mode === 'add' ? madePieces : ask.pieces;
      lines.push({ ...ask, batches, pieces, before: item.batchCount, madePieces });
      asked.delete(item.recipeId);
    } else {
      const perBatch = recipe?.piecesPerBatch ?? null;
      lines.push({
        recipeId: item.recipeId, recipeName: recipe?.name ?? 'Ricetta', batches: item.batchCount, pieces: null,
        piecesPerBatch: perBatch, portionsPerBatch: recipe?.portionsPerBatch ?? null, yieldSource: perBatch !== null ? 'catalog' : null,
        madePieces: perBatch !== null ? item.batchCount * perBatch : null, before: item.batchCount, untouched: true,
      });
    }
  }
  // Righe nuove dopo quelle del piano, nell'ordine in cui sono state dette.
  for (const ask of asked.values()) lines.push(ask);
  return { kind: 'lines', lines };
}

const NONE: SimCommitted = { quantity: 0, dates: [] };
const hasIngredients = (r: SimRecipe | undefined) => !!r && r.ingredients.some((i) => i.product && i.quantity > 0);

/** Fabbisogno congiunto, confronto con il saldo che resta dopo i piani di prima, suggerimento. */
export function simulate(world: SimWorld, lines: readonly SimLine[]): SimResult {
  const used = lines.filter((l) => l.batches > 0);
  const recipes = used.map((l) => world.recipes.find((r) => r.id === l.recipeId)).filter((r): r is SimRecipe => !!r);
  // Una ricetta senza ingredienti registrati (o non più leggibile) non vale zero: resta fuori e lo si dice.
  const incomplete = used.filter((l) => !hasIngredients(recipes.find((r) => r.id === l.recipeId)))
    .map((l) => ({ recipeId: l.recipeId, recipeName: l.recipeName }));
  const batchByRecipe = new Map(used.map((l) => [l.recipeId, l.batches]));
  const sums = sumRequirements(recipes, batchByRecipe);

  const needs: SimNeed[] = sums.map((s) => {
    const parts: SimNeedPart[] = [];
    for (const l of used) {
      const recipe = recipes.find((r) => r.id === l.recipeId);
      if (!recipe) continue;
      const [one] = sumRequirements([recipe], new Map([[recipe.id, 1]])).filter((x) => x.ingredientProductId === s.ingredientProductId);
      if (!one || one.required <= 0) continue;
      parts.push({ recipeId: l.recipeId, recipeName: l.recipeName, batches: l.batches, perBatch: one.required, quantity: one.required * l.batches });
    }
    const stock = Object.prototype.hasOwnProperty.call(world.stock, s.ingredientProductId) ? world.stock[s.ingredientProductId] : null;
    const c = world.committed[s.ingredientProductId];
    const committed = c ? { before: c.before ?? NONE, after: c.after ?? NONE } : null;
    const before = committed?.before.quantity ?? 0;
    const after = committed?.after.quantity ?? 0;
    const expired = stock === null ? 0 : Math.max(world.expired?.[s.ingredientProductId] ?? 0, 0);
    const usable = stock === null ? null : Math.max(netOfExpiry(stock, expired), 0);
    const available = usable === null ? null : usable - before;
    const gapOf = (have: number) => { const gap = s.required - Math.max(have, 0); return gap > EPS ? gap : 0; };
    const shortage = available === null ? 0 : gapOf(available);
    const shortageWithoutOthers = usable === null ? 0 : gapOf(usable - (committed?.before.usedBeforeExpiry ?? 0));
    const laterWith = available === null ? 0 : Math.max(after - Math.max(available - s.required, 0), 0);
    const laterWithout = available === null ? 0 : Math.max(after - Math.max(available, 0), 0);
    const status: SimNeed['status'] = s.excluded.length > 0 ? 'unit_incompatible' : stock === null ? 'unknown' : shortage > 0 ? 'short' : 'ok';
    return {
      ingredientId: s.ingredientProductId, name: s.ingredientName, unit: s.unit, required: s.required, parts, stock, available,
      shortage, shortageWithoutOthers, status,
      incoming: world.incoming.filter((i) => i.ingredientId === s.ingredientProductId),
      unconfirmedOrders: new Set(world.unconfirmedIncoming.filter((u) => u.ingredientId === s.ingredientProductId).map((u) => u.orderId)).size,
      committed,
      laterShortage: laterWith - laterWithout > EPS && laterWith > EPS ? laterWith : 0,
      expired: expired > EPS ? expired : 0,
    };
  }).sort((a, b) => rank(a) - rank(b) || b.shortage - a.shortage || a.name.localeCompare(b.name));

  const short = needs.filter((n) => n.status === 'short');
  const verdict: SimResult['verdict'] = short.length > 0 ? 'short'
    : incomplete.length > 0 || needs.some((n) => n.status !== 'ok') ? 'unknown' : 'covered';
  return { date: world.date, lines: [...lines], needs, incomplete, verdict, fit: short.length > 0 ? fitOf(used, needs, short) : null };
}

const rank = (n: SimNeed) => (n.status === 'short' ? 0 : n.status === 'unit_incompatible' ? 1 : n.status === 'unknown' ? 2 : 3);

/**
 * La riga da ridurre: l'ultima nominata che usa TUTTI gli ingredienti che mancano (ridurla li risolve tutti),
 * con le dosi massime che stanno nel saldo tenendo ferme le altre righe.
 */
function fitOf(lines: readonly SimLine[], needs: readonly SimNeed[], short: readonly SimNeed[]): SimFit | null {
  for (const line of [...lines].reverse()) {
    if (line.untouched) continue;
    const mine = needs.filter((n) => n.parts.some((p) => p.recipeId === line.recipeId));
    if (!short.every((s) => mine.includes(s))) continue;
    let max = Number.POSITIVE_INFINITY;
    for (const n of mine) {
      if (n.available === null || n.status === 'unit_incompatible') continue;
      const part = n.parts.find((p) => p.recipeId === line.recipeId)!;
      const others = n.required - part.quantity;
      const fits = Math.floor((Math.max(n.available, 0) - others + EPS) / part.perBatch);
      max = Math.min(max, Math.max(fits, 0));
    }
    if (!Number.isFinite(max) || max >= line.batches) continue;
    return {
      recipeId: line.recipeId, recipeName: line.recipeName, maxBatches: max,
      maxPieces: line.piecesPerBatch !== null ? max * line.piecesPerBatch : null, batches: line.batches,
      limitedBy: short.map((s) => s.name),
    };
  }
  return null;
}

// ── Parole: le stesse in chat e nell'app ─────────────────────────────────────

/** Una massa o un volume per intero, in g/ml sotto il chilo o il litro: 0,25 kg → «250 g». */
export function amountText(quantity: number, unit: UnitOfMeasure): string {
  if (unit === 'kg' && Math.abs(quantity) < 1 - EPS) return `${formatQuantityFull(quantity * 1000)} g`;
  if (unit === 'l' && Math.abs(quantity) < 1 - EPS) return `${formatQuantityFull(quantity * 1000)} ml`;
  return `${formatQuantityFull(quantity)} ${unit}`;
}

const lower = (name: string) => (name.length > 1 && name[1] === name[1].toUpperCase() ? name : name.charAt(0).toLowerCase() + name.slice(1));

/** Plurale del nome di un prodotto («crostata» → «crostate», «cornetto» → «cornetti»; «brioche» resta). */
export function pieceName(recipeName: string, count: number): string {
  const name = lower(recipeName);
  if (count === 1) return name;
  const [first, ...rest] = name.split(' ');
  let plural = first;
  if (/[cg]a$/u.test(first)) plural = `${first.slice(0, -1)}he`;
  else if (/[^aeiou][cg]ia$/u.test(first)) plural = `${first.slice(0, -2)}e`;
  else if (/a$/u.test(first)) plural = `${first.slice(0, -1)}e`;
  else if (/o$/u.test(first)) plural = `${first.slice(0, -1)}i`;
  return [plural, ...rest].join(' ');
}

/** «Quante brioche ottieni da una dose?»: la sola domanda che manca, nel genere del nome. */
export function yieldQuestion(recipeName: string): string {
  const name = lower(recipeName).split(' ')[0];
  return `${/o$/u.test(name) ? 'Quanti' : 'Quante'} ${pieceName(recipeName, 2)} ottieni da una dose?`;
}

const doses = (n: number) => `${formatQuantityFull(n)} ${n === 1 ? 'dose' : 'dosi'}`;
const joinAnd = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`);
const plainDay = (iso: string) => iso;

/** Porzioni da dire: solo se dichiarate (più di una per dose) e diverse dai pezzi. Una brioche è una porzione, una crostata no. */
function portionsOf(x: { batches: number; piecesPerBatch: number | null; portionsPerBatch: number | null }): number | null {
  if (x.portionsPerBatch === null || !(x.portionsPerBatch > 1)) return null;
  if (x.piecesPerBatch !== null && Math.abs(x.portionsPerBatch - x.piecesPerBatch) <= EPS) return null;
  return x.batches * x.portionsPerBatch;
}

/**
 * Che cosa esce dalle dosi, senza confondere pezzi e porzioni: «3 dosi → 60 brioche», «3 dosi → 3 crostate
 * (24 porzioni)», «3 dosi (30 porzioni)» se la resa in pezzi non è dichiarata. Stessa frase in simulazione,
 * dettaglio del piano, riepilogo di conferma e ricevuta.
 */
export function doseOutputText(x: DoseOutput): string {
  const out = outputText(x);
  if (out === null) return doses(x.batches);
  return x.piecesPerBatch !== null && x.piecesPerBatch > 0 ? `${doses(x.batches)} → ${out}` : `${doses(x.batches)} (${out})`;
}

export interface DoseOutput { recipeName: string; batches: number; piecesPerBatch: number | null; portionsPerBatch: number | null }

/** Solo ciò che esce, senza le dosi: «60 brioche», «3 crostate (24 porzioni)», «30 porzioni». null = non dichiarato. */
export function outputText(x: DoseOutput): string | null {
  const made = x.piecesPerBatch !== null && x.piecesPerBatch > 0 ? x.batches * x.piecesPerBatch : null;
  const portions = portionsOf(x);
  if (made !== null) return `${formatQuantityFull(made)} ${pieceName(x.recipeName, made)}${portions !== null ? ` (${formatQuantityFull(portions)} porzioni)` : ''}`;
  return portions !== null ? `${formatQuantityFull(portions)} porzioni` : null;
}

/** Pezzi per dose dalla resa della ricetta: solo se dichiarata in pezzi (le porzioni non sono pezzi). */
export function piecesPerBatchOf(yieldQuantity: number | string | null | undefined, yieldUnit: string | null | undefined): number | null {
  const q = Number(yieldQuantity);
  return yieldUnit === 'pz' && yieldQuantity !== null && yieldQuantity !== undefined && Number.isFinite(q) && q > 0 ? q : null;
}

/** Come la persona chiama la riga: in pezzi se li ha detti (o se la resa li dà), altrimenti in dosi. */
export function lineText(line: SimLine): string {
  const pieces = line.pieces ?? (line.untouched ? line.madePieces : null);
  if (pieces !== null) return `${formatQuantityFull(pieces)} ${pieceName(line.recipeName, pieces)}`;
  return `${doses(line.batches)} di ${line.recipeName}`;
}

/** «60 brioche e 3 crostate»: le righe del piano simulato. */
export function subjectText(result: Pick<SimResult, 'lines'>): string {
  return joinAnd(result.lines.filter((l) => l.batches > 0).map(lineText));
}

/** «il piano di oggi, lunedì 7 dicembre» / «i piani di …». */
function plansOf(dates: readonly string[], dayLabel: (iso: string) => string): { name: string; many: boolean } {
  const many = dates.length > 1;
  return { name: `${many ? 'i piani' : 'il piano'} di ${joinAnd([...dates].sort().map(dayLabel))}`, many };
}

/** «meno 600 g per il piano di oggi, lunedì 7 dicembre»: ciò che i piani di prima tolgono dal saldo. null = niente. */
export function committedBeforeText(n: SimNeed, dayLabel: (iso: string) => string): string | null {
  if (!n.committed || n.committed.before.quantity <= EPS) return null;
  return `meno ${amountText(n.committed.before.quantity, n.unit)} per ${plansOf(n.committed.before.dates, dayLabel).name}`;
}

/** La stessa riga di calcolo nella pagina e nella chat. */
export function stockText(n: SimNeed): string | null {
  if (n.stock === null) return null;
  const gross = amountText(n.stock, n.unit);
  if (n.expired <= EPS) return `in magazzino ${gross}`;
  return `${gross} registrati, meno ${amountText(n.expired, n.unit)} per scadenza`;
}

/** Un piano dei giorni prima, sullo stesso ingrediente, cambia la risposta. */
const othersChange = (n: SimNeed) => !!n.committed && n.committed.before.quantity > EPS && n.shortage - n.shortageWithoutOthers > EPS;

function othersClause(n: SimNeed, dayLabel: (iso: string) => string): string {
  const { name, many } = plansOf(n.committed!.before.dates, dayLabel);
  const without = n.shortageWithoutOthers > EPS ? `ne mancherebbero ${amountText(n.shortageWithoutOthers, n.unit)}` : 'basterebbe';
  return `contando i ${amountText(n.committed!.before.quantity, n.unit)} che ${many ? 'useranno' : 'userà'} prima ${name} (senza ${many ? 'quei piani' : 'quel piano'} ${without})`;
}

/** La parte dopo il soggetto: quanto manca, oppure che basta e che cosa resta. null = niente da contare. */
function verdictPhrase(needs: readonly SimNeed[], dayLabel: (iso: string) => string): string | null {
  const short = needs.filter((n) => n.status === 'short');
  if (short.length > 0) {
    const parts = short.map((n) => `${amountText(n.shortage, n.unit)} di ${lower(n.name)}`);
    const verb = short.length === 1 && /^1 /u.test(parts[0]) ? 'manca' : 'mancano';
    return short.length <= 2 ? `${verb} ${joinAnd(parts)}` : `mancano ${short.length} ingredienti: ${joinAnd(short.map((n) => lower(n.name)))}`;
  }
  const unknown = needs.filter((n) => n.status === 'unknown' || n.status === 'unit_incompatible');
  if (unknown.length > 0) return `non posso dirlo per intero: manca un saldo utilizzabile di ${joinAnd(unknown.map((n) => lower(n.name)))}`;
  if (needs.length === 0) return null;
  // Il più stretto: quello che resta di meno rispetto a quanto serve, dopo i piani dei giorni prima.
  const room = (n: SimNeed) => (n.required > EPS ? (n.available! - n.required) / n.required : Number.POSITIVE_INFINITY);
  const tight = [...needs].sort((a, b) => room(a) - room(b))[0];
  const left = tight.available! - tight.required;
  if (left <= EPS) {
    const others = tight.committed && tight.committed.before.quantity > EPS ? plansOf(tight.committed.before.dates, dayLabel).name : null;
    return `gli ingredienti bastano, ma di ${lower(tight.name)} non resta nulla: servono ${amountText(tight.required, tight.unit)} e ne ${others ? 'restano' : 'hai'} ${amountText(tight.available!, tight.unit)}${others ? ` dopo ${others}` : ''}`;
  }
  return `gli ingredienti bastano; di ${lower(tight.name)} restano ${amountText(left, tight.unit)}`;
}

const incompleteText = (incomplete: SimResult['incomplete']) => (incomplete.length === 1
  ? `la ricetta ${incomplete[0].recipeName} non ha ingredienti registrati`
  : `le ricette ${joinAnd(incomplete.map((r) => r.recipeName))} non hanno ingredienti registrati`);

/**
 * La frase che decide: quanto manca, oppure che basta e che cosa resta. Se un piano dei giorni prima usa lo
 * stesso ingrediente e cambia la risposta, lo dice qui con le quantità; una ricetta senza ingredienti rende la
 * copertura indeterminata (e una mancanza certa resta detta).
 */
export function headlineText(result: SimResult, dayLabel: (iso: string) => string = plainDay): string {
  const subject = subjectText(result);
  const short = result.needs.filter((n) => n.status === 'short');
  if (short.length > 0) {
    let text = `Per ${subject} ${verdictPhrase(result.needs, dayLabel)}`;
    if (short.length === 1 && othersChange(short[0])) text += `, ${othersClause(short[0], dayLabel)}`;
    if (result.incomplete.length > 0) text += `, e forse altro: ${incompleteText(result.incomplete)}`;
    return text;
  }
  if (result.incomplete.length > 0) return `Per ${subject} non posso dire se gli ingredienti bastano: ${incompleteText(result.incomplete)}`;
  const phrase = verdictPhrase(result.needs, dayLabel);
  return phrase === null ? `Per ${subject} la ricetta non ha ingredienti registrati: non posso fare il conto` : `Per ${subject} ${phrase}`;
}

/** Ciò che cambia la decisione, subito sotto la frase che decide e con le quantità. */
export function firstText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const out: string[] = [];
  if (result.incomplete.length > 0) {
    const known = result.lines.filter((l) => l.batches > 0 && !result.incomplete.some((r) => r.recipeId === l.recipeId));
    const phrase = verdictPhrase(result.needs, dayLabel);
    if (known.length > 0 && phrase) out.push(`Per la parte nota, ${joinAnd(known.map(lineText))}, ${phrase}.`);
  }
  const short = result.needs.filter((n) => n.status === 'short');
  if (short.length > 1) {
    for (const n of short) if (othersChange(n)) out.push(`Di ${lower(n.name)} ne mancano ${amountText(n.shortage, n.unit)}, ${othersClause(n, dayLabel)}.`);
  }
  for (const n of result.needs) {
    if (n.status === 'ok' && n.laterShortage > EPS && n.committed) {
      const { name, many } = plansOf(n.committed.after.dates, dayLabel);
      out.push(`Dopo, ${name} ${many ? 'resterebbero' : 'resterebbe'} senza ${amountText(n.laterShortage, n.unit)} di ${lower(n.name)}.`);
    }
    if (n.expired > EPS && n.available !== null && n.status !== 'unit_incompatible') {
      out.push(`Di ${lower(n.name)} servono ${amountText(n.required, n.unit)}. Puoi usarne ${amountText(Math.max(0, n.available), n.unit)}. Ho escluso ${amountText(n.expired, n.unit)} con scadenza prima di ${dayLabel(result.date)}.`);
    }
  }
  return out;
}

export interface SimAnswer {
  /** La frase che decide. */
  headline: string;
  /** Ciò che cambia la decisione, nella prima risposta. */
  first: string[];
  /** Ricette da completare: l'app porta dritta alla ricetta. */
  complete: { recipeId: string; recipeName: string }[];
}

/** La prima risposta, uguale in chat e nell'app. */
export function answerOf(result: SimResult, dayLabel: (iso: string) => string): SimAnswer {
  return { headline: headlineText(result, dayLabel), first: firstText(result, dayLabel), complete: result.incomplete };
}

/** «Tenendo 60 brioche, con il burro che hai oggi ci stanno 2 crostate.» */
export function fitText(result: SimResult, dayLabel: (iso: string) => string = plainDay): string | null {
  const fit = result.fit;
  if (!fit) return null;
  const others = result.lines.filter((l) => l.recipeId !== fit.recipeId && l.batches > 0).map(lineText);
  const names = joinAnd(fit.limitedBy.map(lower));
  const before = result.needs.filter((n) => fit.limitedBy.includes(n.name) && n.committed && n.committed.before.quantity > EPS);
  const what = before.length > 0
    ? `${fit.limitedBy.length === 1 ? `il saldo di ${names} che resta` : `i saldi di ${names} che restano`} dopo ${plansOf([...new Set(before.flatMap((n) => n.committed!.before.dates))], dayLabel).name}`
    : `il saldo ${result.needs.some(n => fit.limitedBy.includes(n.name) && n.expired > EPS) ? 'utilizzabile' : 'attuale'} di ${names}`;
  const keep = others.length > 0 ? `Tenendo ${joinAnd(others)}, ` : '';
  const amount = fit.maxPieces !== null
    ? `${formatQuantityFull(fit.maxPieces)} ${pieceName(fit.recipeName, fit.maxPieces)}`
    : `${doses(fit.maxBatches)} di ${fit.recipeName}`;
  const one = fit.maxPieces !== null ? fit.maxPieces === 1 : fit.maxBatches === 1;
  const sentence = fit.maxBatches === 0
    ? `con ${what} ${pieceName(fit.recipeName, 2)} non ci stanno`
    : `con ${what} ${one ? 'ci sta' : 'ci stanno'} ${amount}`;
  const text = `${keep}${sentence}.`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Merce in arrivo per gli ingredienti che mancano: detta a parte, mai sommata. */
export function incomingText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const out: string[] = [];
  for (const n of result.needs) {
    if (n.incoming.length === 0 || (n.status !== 'short' && result.verdict === 'short')) continue;
    const total = n.incoming.reduce((s, i) => s + i.quantity, 0);
    const dates = [...new Set(n.incoming.map((i) => i.expectedDate))];
    const when = dates.length === 1 && dates[0] ? `consegna attesa ${dayLabel(dates[0])}` : 'consegna senza data';
    const who = [...new Set(n.incoming.map((i) => i.supplierName).filter(Boolean))];
    out.push(`In arrivo: ${amountText(total, n.unit)} di ${lower(n.name)}, ${when}${who.length === 1 ? ` da ${who[0]}` : ''} (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.`);
  }
  return out;
}

export const REGISTERED_NOTE = 'Escludo i lotti che scadono prima del giorno di produzione.';

/** Che cosa il calcolo non prova, accanto alla decisione (ciò che la cambia sta già in `firstText`). */
export function limitsText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const out: string[] = [];
  for (const n of result.needs) {
    if (n.status === 'unknown') out.push(`Non so quanto ${lower(n.name)} hai: il saldo non è mai stato registrato.`);
    if (n.status === 'unit_incompatible') out.push(`${n.name}: una ricetta lo indica in un'unità che non si converte, quindi resta fuori dal conto.`);
    if (n.unconfirmedOrders > 0) out.push(`${n.name}: ${n.unconfirmedOrders === 1 ? 'un ordine ha' : `${n.unconfirmedOrders} ordini hanno`} l'invio da verificare, non lo conto come in arrivo.`);
    // Un piano dei giorni prima che non cambia la risposta: già tolto dal saldo, detto per trasparenza.
    if (n.committed && n.committed.before.quantity > EPS && !othersChange(n)) {
      const { name, many } = plansOf(n.committed.before.dates, dayLabel);
      out.push(`Ho già tolto dal saldo di ${lower(n.name)} i ${amountText(n.committed.before.quantity, n.unit)} che ${many ? 'useranno' : 'userà'} prima ${name}.`);
    }
  }
  for (const l of result.lines) {
    if (l.yieldSource === 'simulation' && l.piecesPerBatch !== null) {
      out.push(`Resa di ${l.recipeName} solo per questa simulazione: ${formatQuantityFull(l.piecesPerBatch)} per dose. La ricetta non cambia.`);
    }
  }
  out.push('Conto gli ingredienti: forno, personale e orari non li verifico.');
  return out;
}

/** «Restano da coprire 250 g di burro»: la stessa frase accanto al salvataggio, in chat e nell'app. */
export function shortText(result: Pick<SimResult, 'needs'>): string | null {
  const short = result.needs.filter((n) => n.status === 'short').map((n) => `${amountText(n.shortage, n.unit)} di ${n.name.toLowerCase()}`);
  return short.length > 0 ? `Restano da coprire ${short.join(' e ')}` : null;
}

/** Etichetta del salvataggio: con qualcosa ancora da coprire il piano si salva comunque, in bozza, e lo si dice. */
export const saveLabel = (verdict: SimResult['verdict']): string => (verdict === 'short' ? 'Salva in bozza' : 'Salva piano');

/** «Vedi il calcolo»: dosi, fabbisogno congiunto per ingrediente, saldo, poi arrivi e limiti. */
export function calcText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const lines = result.lines.filter((l) => l.batches > 0).map((l) => {
    const yieldNote = l.piecesPerBatch !== null ? ` da ${formatQuantityFull(l.piecesPerBatch)}${l.yieldSource === 'simulation' ? ' (resa di simulazione)' : ''}` : '';
    const said = l.pieces !== null ? `${formatQuantityFull(l.pieces)} ${pieceName(l.recipeName, l.pieces)} = ` : '';
    const made = l.madePieces === null ? ''
      : l.pieces === null ? ` → ${formatQuantityFull(l.madePieces)} ${pieceName(l.recipeName, l.madePieces)}`
        : l.madePieces !== l.pieces ? ` → ne escono ${formatQuantityFull(l.madePieces)}` : '';
    const portions = portionsOf(l);
    const portionNote = portions !== null ? ` (${formatQuantityFull(portions)} porzioni)` : '';
    const before = l.before !== null && !l.untouched ? ` (nel piano: ${doses(l.before)})` : l.untouched ? ' (già nel piano, non nominata)' : '';
    const missing = result.incomplete.some((r) => r.recipeId === l.recipeId) ? ' · ricetta senza ingredienti registrati: fuori dal conto' : '';
    return `• ${l.recipeName}: ${said}${doses(l.batches)}${yieldNote}${made}${portionNote}${before}${missing}`;
  });
  const needs = result.needs.map((n) => {
    const sum = n.parts.map((p) => `${doses(p.batches)} × ${amountText(p.perBatch, n.unit)}`).join(' + ');
    const total = `${n.parts.length > 0 ? `${sum} = ` : ''}${amountText(n.required, n.unit)}`;
    if (n.status === 'unknown') return `${n.name}: ${total}; saldo mai registrato → non so se basta`;
    if (n.status === 'unit_incompatible') return `${n.name}: ${total} (righe in un'unità non convertibile escluse)`;
    const before = committedBeforeText(n, dayLabel);
    const others = before ? `, ${before}` : '';
    const verdict = n.status === 'short' ? ` → mancano ${amountText(n.shortage, n.unit)}` : ': basta';
    const net = n.expired > EPS ? ` → disponibili ${amountText(Math.max(0, n.available!), n.unit)}` : '';
    return `${n.name}: ${total}; ${stockText(n)}${others}${net}${verdict}`;
  });
  return [
    `Calcolo per ${dayLabel(result.date)}:`,
    ...lines,
    ...needs,
    ...incomingText({ ...result, verdict: 'covered' }, dayLabel),
    REGISTERED_NOTE,
    ...limitsText(result, dayLabel),
  ];
}
