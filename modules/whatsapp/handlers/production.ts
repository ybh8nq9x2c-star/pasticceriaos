// Produzione: piano (vista, creazione, correzione della bozza, fabbisogno),
// produzione effettiva, completamento, settimana tipo ESISTENTE.
// Servizi: modules/production/service.ts. Mai `saveWeekTemplate` (impostazione).
import { doses as doseCount, doseSum } from '@/modules/production/doses';
import { z } from 'zod';
import { PLAN_ORDER, planOrderFor, rangeShortage } from './plan-orders';
import { BusinessRuleError } from '@/lib/errors';
import { formatQuantityFull, unitConversionFactor } from '@/lib/units';
import * as production from '@/modules/production/service';
import { canPostRecipe } from '@/modules/production/preflight';
import { getPreparationPlan, internalProductIds } from '@/modules/production/preparation-service';
import { getIngredientRequirements } from '@/modules/reporting/service';
import type { ProductionPlan, ProductionPlanItem } from '@/modules/production/types';
import { doseOutputText, pieceName, wholeBatches } from '@/modules/production/simulation';
import { pickupCoverage, simulationPickupLines } from '@/modules/production/pickup-coverage';
import { amountText, fold, formatDate, formatQty, sameWord } from '../language';
import { reasonOf } from '../errors';
import { siteLink } from '../site-link';
import { WRITERS, READERS, blocked, type ReadAction, type WriteAction } from '../contract';
import { derivedKey } from './counter';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();

const PLAN_STATE: Record<string, string> = {
  draft: 'in bozza', in_progress: 'in lavorazione', completed: 'completato', cancelled: 'annullato',
};

function planForDate(date: string): Promise<ProductionPlan | null> {
  return production.getPlanForDate(date);
}

function incompleteRecipe(recipeId: string, name: string) {
  const link = siteLink(`/recipes/${recipeId}/edit`);
  return blocked(`Prima di registrare la produzione, verifica gli ingredienti e le unità di misura di «${name}» nel ricettario.${link ? ` ${link}` : ''}`);
}

// «Dose» = dose di ricetta (batch_count); l'infornata è il carico del forno. Chi scrive può dire l'una o l'altra.
const batches = (n: number) => `${formatQuantityFull(n)} ${n === 1 ? 'dose' : 'dosi'}`;
/** «3 dosi → 3 crostate (24 porzioni)»: pezzi e porzioni distinti, stessa frase dell'app. */
const output = (i: Pick<ProductionPlanItem, 'recipeName' | 'batchCount'> & Partial<Pick<ProductionPlanItem, 'piecesPerBatch' | 'basePortions'>>) =>
  doseOutputText({ recipeName: i.recipeName, batches: i.batchCount, piecesPerBatch: i.piecesPerBatch ?? null, portionsPerBatch: i.basePortions ?? null });

export const planView: ReadAction<{ date: string }> = {
  id: 'production.plan_view', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: legge il piano di produzione di un giorno.',
  service: 'production.getPlanForDate',
  schema: z.object({ date: isoDate }).strict(),
  async answer({ date }, ctx, role) {
    const plan = await planForDate(date);
    if (date < ctx.today) {
      const day = formatDate(date, ctx.today);
      const check = 'Controlla i movimenti in Magazzino prima di recuperare una dose. Se hai già scalato gli ingredienti a mano, evita un secondo scarico.';
      if (!plan) return [`Non trovo un piano per ${day}. Non ho registrato nulla oggi.`, check];
      const link = siteLink(`/production/${plan.id}`);
      const open = plan.status === 'draft' || plan.status === 'in_progress';
      return [
        `Piano di ${day} (${PLAN_STATE[plan.status] ?? plan.status})`,
        ...plan.items.map(i => {
          const remaining = Math.max(0, doseSum(i.batchCount - i.postedBatchCount));
          return `• ${i.recipeName} · piano ${batches(i.batchCount)} · registrate ${formatQuantityFull(i.postedBatchCount)}${open ? ` · da controllare ${formatQuantityFull(remaining)}` : ''}`;
        }),
        open ? 'Verifica le dosi effettivamente prodotte. Confermare tutto il piano può scaricare anche le altre dosi.' : 'Il piano è già chiuso.',
        check,
        link ? `Apri il piano · ${link}` : `Nell’app apri Produzione e scegli il piano di ${day}.`,
      ];
    }
    if (!plan) return [
      `Per ${formatDate(date, ctx.today)} non c'è ancora un piano di produzione.`,
      ...(WRITERS.some(r => r === role) ? ['Per iniziare scrivi «Crea il piano» oppure «Fammi 3 prodotti con le scorte».'] : []),
    ];
    return [
      `Piano di ${formatDate(date, ctx.today)} (${PLAN_STATE[plan.status] ?? plan.status}):`,
      ...plan.items.map(i => {
        const remaining = Math.max(0, doseSum(i.batchCount - i.postedBatchCount));
        const open = plan.status === 'draft' || plan.status === 'in_progress';
        return `• ${i.recipeName} · ${output(i)} · dosi registrate ${formatQuantityFull(i.postedBatchCount)}`
          + (open ? ` · da registrare ${formatQuantityFull(remaining)}` : '');
      }),
    ];
  },
};

export const requirements: ReadAction<{ date: string }> = {
  id: 'production.requirements', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: calcola il fabbisogno di ingredienti del piano e lo confronta con il magazzino.',
  service: 'reporting.getIngredientRequirements + production.getPreparationPlan',
  schema: z.object({ date: isoDate }).strict(),
  async answer({ date }, ctx) {
    const plan = await planForDate(date);
    if (!plan) return [`Per ${formatDate(date, ctx.today)} non c'è ancora un piano. Dimmi cosa fare, es. «${date === ctx.today ? 'oggi' : 'domani'} 2 dosi di crostata».`];
    const day = formatDate(date, ctx.today);
    if (plan.status === 'completed' || plan.status === 'cancelled') return [`Il piano di ${day} è ${PLAN_STATE[plan.status]}.`];
    const rows = await getIngredientRequirements(plan.id);
    if (rows.length === 0) return [`Il piano di ${day} non ha ingredienti da calcolare.`];
    const odd = rows.filter((r) => r.unitIncompatible);
    const oddLine = odd.length > 0 ? [`⚠️ ${odd.map((r) => r.ingredientName).join(', ')}: unità non convertibile, esclus${odd.length === 1 ? 'o' : 'i'} dal conto.`] : [];
    // Le materie prime comprendono sia quelle usate direttamente sia quelle delle basi.
    // Lo stesso calcolo alimenta l'anteprima dell'ordine, senza prodotti interni tra gli acquisti.
    const { steps, purchasing } = await getPreparationPlan(rows);
    const short = purchasing.filter((r) => r.estimatedShortage > 0);
    const order = { label: 'Ordina i mancanti', actionId: PLAN_ORDER, payload: planOrderFor(date) };
    if (steps.length > 0) {
      const first = steps[0];
      const link = siteLink(`/production?base=${first.recipeId}&dosi=${first.doses}#semilavorati`);
      return {
        lines: [
          `Piano di ${day} · Semilavorati da preparare`,
          ...steps.map((s, i) => `${i + 1}. ${s.name} · ${batches(s.doses)} · disponibili ${formatQuantityFull(s.available)} ${s.unit}, mancano ${formatQuantityFull(s.missing)} ${s.unit}`),
          ...(short.length > 0 ? [
            'Materie prime mancanti per tutto il piano',
            ...short.map((r) => `• ${r.ingredientName} · servono ${formatQuantityFull(r.totalRequired)} ${r.unit}, mancano ${formatQuantityFull(r.estimatedShortage)} ${r.unit}`),
          ] : []),
          ...oddLine,
          `Quando hai finito, scrivi «Ho preparato ${batches(first.doses)} di ${first.name}». Ti chiederò quanto ne hai ottenuto.`,
          link ? `Apri ${first.name} in Produzione · ${link}` : 'Per registrare la preparazione vai su Produzione › Semilavorati.',
        ],
        offers: short.length > 0 ? [order] : [],
      };
    }
    if (short.length === 0) return odd.length ? oddLine : [`✅ Piano di ${day}: il magazzino copre tutto.`];
    const covered = rows.length - short.length;
    return {
      lines: [
        `⚠️ Piano di ${day}: ${short.length === 1 ? 'manca 1 ingrediente' : `mancano ${short.length} ingredienti`}.`,
        // Per intero (fino a 7 decimali): 0,4 g su una scorta in kg si leggono «0,0004 kg», mai «0 kg».
        ...short.map((r) => `• ${r.ingredientName}: servono ${formatQuantityFull(r.totalRequired)} ${r.unit}, in magazzino ${formatQuantityFull(r.currentStock)} ${r.unit} → mancano ${formatQuantityFull(r.estimatedShortage)} ${r.unit}`),
        ...(covered > 0 ? [`Il resto è coperto (${covered}).`] : []),
        ...oddLine,
      ],
      offers: [order],
    };
  },
};

// ── Crea o corregge il piano di un giorno ───────────────────────────────────
const planItem = z.object({
  recipeId: uuid, recipeName: z.string(), batchCount: doseCount, line: z.string(),
  requestedPieces: z.number().nullable(), piecesPerBatch: z.number().nullable(), correctedFrom: z.number().nullable().optional(),
  // R4 (092): pezzi DAVVERO ottenuti, quando chi scrive li dichiara («ho sfornato 92 su 100»).
  obtainedPieces: z.number().min(0).max(1_000_000).nullable().optional(),
}).strict();
const planSetItem = planItem.extend({
  planChange: z.union([z.literal('add'), z.object({ from: doseCount }).strict()]).optional(),
});
const copyPlan = z.object({ source: isoDate, exclude: z.string().trim().min(1).max(120) }).strict();
type PlanSetPayload = { planDate: string; items: z.infer<typeof planSetItem>[]; stockCount?: number; copy?: z.infer<typeof copyPlan> };
export { suggestStockPlan } from '@/modules/production/service';
interface PlanSetResolved {
  mode: 'create' | 'update';
  planId: string | null;
  planDate: string;
  /** Righe COMPLETE che il servizio riceve (in aggiornamento: esistenti + nuove). */
  items: { recipeId: string; batchCount: number; sortOrder: number; notes?: string | null }[];
  short?: string[];
  hasBases?: boolean;
}

/** La bozza usa le scadenze del giorno scelto. Dopo il salvataggio si calcolano anche le basi da preparare. */
async function shortOf(items: { recipeId: string; batchCount: number }[], date: string) {
  const rows = await production.computePlanRequirements(items, date);
  const bases = rows.length ? await internalProductIds() : new Set<string>();
  const hasBases = rows.some((r) => bases.has(r.ingredientProductId));
  const short = rows.filter((r) => r.shortage > 0 && !bases.has(r.ingredientProductId))
    .map((r) => `${r.ingredientName.toLowerCase()} ${amountText(r.shortage, r.unit)}`);
  const shortageLines = [
    ...(short.length > 0 ? [`⚠️ Mancano: ${short.join(', ')}.`] : []),
    ...(hasBases ? ['Dopo il salvataggio verifico quali semilavorati saranno disponibili il giorno del piano.'] : []),
  ];
  return { short, hasBases, shortageLines };
}

function afterSave(date: string, preview: { short?: string[]; hasBases?: boolean }) {
  if (preview.hasBases) return { next: { actionId: requirements.id, payload: { date } } };
  return preview.short?.length ? { next: { actionId: PLAN_ORDER, payload: planOrderFor(date) } } : {};
}

export const planSet: WriteAction<PlanSetPayload, PlanSetResolved> = {
  id: 'production.plan_set', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Crea il piano del giorno (bozza) oppure aggiorna le righe nominate di una bozza esistente. Nessun movimento di magazzino.',
  service: 'production.createPlan (requestKey) / production.updatePlan',
  schema: z.union([
    z.object({ planDate: isoDate, items: z.array(planSetItem).min(1).max(40), stockCount: z.number().int().min(1).max(40).optional() }).strict(),
    z.object({ planDate: isoDate, items: z.array(planSetItem).max(0), copy: copyPlan }).strict(),
  ]),
  async preview({ planDate, items, stockCount, copy }, ctx) {
    if (planDate < ctx.today) return blocked('Non pianifico una data passata. Se è già prodotto, scrivimi «ho sfornato …».');
    const copying: string[] = [];
    if (copy) {
      if (copy.source !== ctx.today || planDate <= ctx.today) return blocked('Il giorno di partenza è cambiato. Quale piano vuoi copiare?');
      const source = await planForDate(copy.source);
      if (!source || source.status === 'cancelled') return blocked('Non trovo un piano valido da copiare per oggi.');
      const omit = source.items.filter(i => sameWord(fold(i.recipeName), fold(copy.exclude))
        || sameWord(fold(i.recipeName).split(' ')[0], fold(copy.exclude)));
      if (!omit.length) return blocked('Non trovo «' + copy.exclude + '» nel piano di oggi. Quali righe vuoi escludere?');
      items = source.items.filter(i => !omit.includes(i)).map(i => ({
        recipeId: i.recipeId, recipeName: i.recipeName, batchCount: i.batchCount,
        requestedPieces: null, piecesPerBatch: i.piecesPerBatch ?? null, line: i.recipeName + ' · ' + output(i),
      }));
      if (!items.length) return blocked('Tolte le righe indicate il piano è vuoto. Che cosa vuoi preparare?');
      if (items.length > 40 || items.some(i => !ctx.catalog.recipes.some(r => r.id === i.recipeId))) {
        return blocked('Controlla le righe del piano di oggi nel ricettario prima di copiarlo.');
      }
      copying.push('Copio le dosi previste oggi. Escludo ' + omit.map(i => i.recipeName).join(', ') + '.');
    }
    // Stessa ricetta nominata due volte: una riga sola, con i PEZZI sommati prima di arrotondare alle dosi
    // (10 + 10 brioche da 20 per dose = 1 dose, non 2) e le dosi dette esplicitamente che restano.
    // Anche al tap (dal sito o dalla chat) si ricontrollano le stesse righe,
    // senza scegliere altri prodotti al posto di quelli visti dall'utente.
    const stock = stockCount ? await production.checkStockPlan({ planDate,
      items: items.map(({ recipeId, batchCount }) => ({ recipeId, batchCount })),
    }) : null;
    if (stock?.status === 'blocked') return blocked(stock.message ?? 'Controlla le scorte prima di proseguire.');
    if (stock && items.some(item => item.planChange || !stock.items.some(row => row.recipeId === item.recipeId && row.recipeName === item.recipeName))) {
      return blocked('Le ricette sono cambiate. Chiedimi di preparare un nuovo piano dalle scorte.');
    }
    const existing = stock ? stock.plan : await planForDate(planDate);
    if (copy && existing) return blocked('Per ' + formatDate(planDate, ctx.today) + ' esiste già un piano. Quali righe vuoi aggiornare?');
    const stockLines = stockCount ? [
      ...(items.length < stockCount ? [`Ti propongo ${items.length} ${items.length === 1 ? 'prodotto' : 'prodotti'} su ${stockCount} richiesti.`] : []),
      'Le scorte bastano per tutte queste dosi insieme. Salvi la bozza senza scaricare ingredienti.',
    ] : [];
    const stockState = stock ? { stock: stock.fingerprint } : {};
    const day = formatDate(planDate, ctx.today);
    const acc = new Map<string, { name: string; explicit: number; pieces: number; perBatch: number | null; lines: string[];
      change?: PlanSetPayload['items'][number]['planChange'] }>();
    for (const item of items) {
      const previous = acc.get(item.recipeId);
      if (previous && (previous.change !== item.planChange || typeof item.planChange === 'object')) {
        return blocked('Per la stessa ricetta ho trovato più istruzioni. Indicami solo il totale di dosi da mettere nel piano.');
      }
      const a = previous ?? { name: item.recipeName, explicit: 0, pieces: 0, perBatch: item.piecesPerBatch, lines: [], change: item.planChange };
      if (item.requestedPieces !== null && item.piecesPerBatch) a.pieces += item.requestedPieces;
      else a.explicit += item.batchCount;
      a.lines.push(item.line);
      acc.set(item.recipeId, a);
    }
    const wanted = new Map<string, { name: string; batchCount: number; line: string }>();
    for (const [recipeId, a] of acc) {
      // Ricalcolo alla conferma sul piano riletto. Al servizio passano solo totali assoluti.
      const current = existing?.items.find(i => i.recipeId === recipeId);
      const before = current?.batchCount ?? 0;
      const amount = wholeBatches(a.explicit, a.pieces, a.perBatch);
      if (typeof a.change === 'object' && (before !== a.change.from || amount <= before)) {
        return blocked(`Nel piano di ${day} risultano ${batches(before)} di ${a.name}. A quante dosi vuoi arrivare? Scrivi il nuovo totale con la ricetta e il giorno.`);
      }
      if (a.change && a.pieces > 0 && (current
        ? current.piecesPerBatch !== a.perBatch
        : ctx.catalog.recipes.find(recipe => recipe.id === recipeId)?.piecesPerBatch !== a.perBatch)) {
        return blocked(`La resa di ${a.name} è cambiata. Verifica quanti pezzi ottieni per dose e ripeti la richiesta.`);
      }
      const batchCount = a.change === 'add' ? doseSum(before + amount) : amount;
      if (!doseCount.safeParse(batchCount).success) return blocked(`Controlla il numero di dosi di ${a.name} e indica il totale.`);
      const made = a.perBatch ? ` · ${formatQty(batchCount * a.perBatch)} pezzi previsti` : '';
      const asked = a.pieces > 0 ? ` · ${formatQty(a.pieces + (a.perBatch ? a.explicit * a.perBatch : 0))} pezzi richiesti in tutto` : '';
      const line = a.lines.length === 1 ? a.lines[0] : `${a.name}${asked} · ${batches(amount)}${a.perBatch ? ` da ${formatQty(a.perBatch)}` : ''}${made}`;
      const more = a.pieces ? ` · ${formatQty(a.pieces)} pezzi aggiuntivi richiesti` : '';
      wanted.set(recipeId, {
        name: a.name, batchCount,
        line: a.change === 'add' ? `${a.name} · ${batches(before)} + ${batches(amount)} = ${batches(batchCount)}${more}${made}` : line,
      });
    }
    if (!existing) {
      const rows = [...wanted.entries()].map(([recipeId, w], i) => ({ recipeId, batchCount: w.batchCount, sortOrder: i }));
      const { short, hasBases, shortageLines } = stock ? { short: [], hasBases: false, shortageLines: stockLines } : await shortOf(rows, planDate);
      return {
        kind: 'ready', title: `Piano di ${day}`, confirmLabel: 'Crea piano',
        lines: [...copying, ...[...wanted.values()].map((w) => `• ${w.line}`), ...shortageLines],
        resolved: { mode: 'create', planId: null, planDate, items: rows, short, hasBases },
        state: { plan: null, ...stockState, ...(copy ? { copying, items } : {}) },
      };
    }
    if (existing.status !== 'draft') {
      return blocked(`Il piano di ${day} è ${PLAN_STATE[existing.status]}: da qui non cambio le sue righe. ${existing.status === 'in_progress' ? 'Se hai sfornato qualcosa in più scrivimi «ho sfornato …».' : ''}`.trim());
    }
    const merged: { recipeId: string; batchCount: number; name: string; notes: string | null }[] =
      existing.items.map((i) => ({ recipeId: i.recipeId, batchCount: i.batchCount, name: i.recipeName, notes: i.notes }));
    const lines: string[] = [];
    for (const [recipeId, w] of wanted) {
      const at = merged.findIndex((m) => m.recipeId === recipeId);
      if (at >= 0) {
        if (acc.get(recipeId)?.change === 'add') lines.push(`• ${w.line}`);
        else if (merged[at].batchCount === w.batchCount) lines.push(`• ${w.name}: già ${batches(w.batchCount)} (invariato)`);
        else lines.push(`• ${w.line} (prima ${batches(merged[at].batchCount)})`);
        merged[at].batchCount = w.batchCount;
      } else {
        lines.push(`• ${w.line} (nuova riga)`);
        merged.push({ recipeId, batchCount: w.batchCount, name: w.name, notes: null });
      }
    }
    const untouched = merged.filter((m) => !wanted.has(m.recipeId));
    if (untouched.length > 0) lines.push(`Restano come sono: ${untouched.map((m) => `${m.name} ${batches(m.batchCount)}`).join(', ')}.`);
    const same = existing.items.length === merged.length && existing.items.every((i) => merged.some((m) => m.recipeId === i.recipeId && m.batchCount === i.batchCount));
    if (same) return { kind: 'done', message: `Il piano di ${day} è già così: ${existing.items.map((i) => `${i.recipeName} ${batches(i.batchCount)}`).join(', ')}.` };
    const rows = merged.map((m, i) => ({ recipeId: m.recipeId, batchCount: m.batchCount, sortOrder: i, notes: m.notes }));
    const { short, hasBases, shortageLines } = stock ? { short: [], hasBases: false, shortageLines: stockLines } : await shortOf(rows, planDate);
    return {
      kind: 'ready', title: `Piano di ${day}: c'è già una bozza`, confirmLabel: 'Aggiorna piano', lines: [...lines, ...shortageLines],
      resolved: { mode: 'update', planId: existing.id, planDate, items: rows, short, hasBases },
      state: { plan: existing.id, status: existing.status, updatedAt: existing.updatedAt, items: existing.items.map((i) => [i.recipeId, i.batchCount]), ...stockState },
    };
  },
  async apply(resolved, ctx) {
    const plan = resolved.mode === 'create'
      ? await production.createPlan({ planDate: resolved.planDate, notes: '', items: resolved.items, requestKey: ctx.requestKey })
      : await production.updatePlan(resolved.planId!, { items: resolved.items });
    // Esito verificato sul piano riletto dal gestionale.
    const missing = resolved.items.filter((w) => !plan.items.some((i) => i.recipeId === w.recipeId && i.batchCount === w.batchCount));
    if (missing.length > 0) throw new BusinessRuleError('Il piano salvato non corrisponde al riepilogo: controllalo dal sito.');
    return {
      lines: [
        `${resolved.mode === 'create' ? 'Piano creato' : 'Piano aggiornato'} per ${formatDate(plan.planDate, ctx.today)} (bozza):`,
        ...plan.items.map((i) => `• ${i.recipeName} · ${output(i)}`),
      ],
      ...afterSave(resolved.planDate, resolved),
    };
  },
};

// ── Produzione effettiva ─────────────────────────────────────────────────────
// R4 (092). Tre garanzie: (1) ogni ricetta della proposta ha la sua chiave, quindi un
// reinvio non consuma due volte; (2) la proposta porta l'impronta della ricetta vista
// (resa e dosi): se cambia prima della conferma non si applica; (3) i pezzi ottenuti
// dichiarati vanno a banco così come sono, mentre gli ingredienti si scalano per le
// dosi dichiarate. Quando i soli pezzi sono ambigui chiediamo il dato che manca.
function askProductionDoses(recipeId: string, name: string, obtained: number, planned: number | null, per: number, index = 0) {
  const suggested = new Set<number>();
  if (planned && planned > 0) suggested.add(planned);
  if (per > 0 && obtained > 0 && doseCount.safeParse(obtained / per).success) suggested.add(obtained / per);
  const known = planned && planned > 0 ? ` Sul piano restano ${batches(planned)}.${per > 0 ? ` Resa prevista di ${formatQty(planned * per)} pezzi.` : ''}` : '';
  return {
    kind: 'ask' as const, field: 'production_doses' as const, index, production: { recipeId, obtained },
    question: `${name} · ${formatQty(obtained)} pezzi ottenuti.${known} Quante dosi hai impastato? Puoi scrivere anche una frazione, per esempio 3,5.`,
    options: [...suggested].map(n => ({ label: batches(n), value: String(n).replace('.', ',') + ' dosi' })),
  };
}
interface ProducedLine { key: string; recipeId: string; recipeName: string; batchCount: number; actualOutput: number | null; expected: number | null; fingerprint: string | null }
const producedItem = planItem.extend({ correctionUnit: z.enum(['batches', 'pieces']).optional() });
export const quickProduce: WriteAction<{ items: z.infer<typeof producedItem>[] }, { items: ProducedLine[] }> = {
  id: 'production.quick_produce', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Registra dosi GIÀ prodotte sul piano di oggi: scarica gli ingredienti (FEFO) per le dosi indicate e carica a banco i pezzi previsti dalla ricetta oppure quelli ottenuti dichiarati. Ripetibile senza doppio consumo; se la ricetta cambia dopo il riepilogo non si applica.',
  service: 'production.quickProduce (requestKey, actualOutput, expectedFingerprint)',
  idempotent: true,
  schema: z.object({ items: z.array(producedItem).min(1).max(20) }).strict(),
  async preview({ items }, ctx) {
    // Anche alla conferma dal sito. Le vecchie autocorrezioni «anzi 52» potevano
    // trasformare i pezzi in dosi e non indicavano quale unità era stata corretta.
    if (items.some(i => i.correctedFrom != null && i.correctionUnit !== (i.requestedPieces == null ? 'batches' : 'pieces'))) {
      return blocked('Questa correzione non distingue dosi e pezzi. Riscrivi la sfornata con entrambi i valori prima di confermare.');
    }
    const lines: ProducedLine[] = [];
    const shown: string[] = [];
    // 093: le infornate dette contano prima fra quelle che il piano di oggi prevede e non sono ancora
    // registrate. Lo si dice PRIMA della conferma: stesso fatto, una volta sola.
    const [todayPlan, runs] = await Promise.all([production.getPlanForDate(ctx.today), production.getDailyRuns(ctx.today)]);
    const planned = new Map((todayPlan && todayPlan.status !== 'cancelled' ? todayPlan.items : []).map((i) => [i.recipeId, i]));
    const counting: string[] = [];
    const pickups: string[] = [];
    const measured: string[] = [];
    const planState: [string, number, number][] = [];
    for (const [index, input] of items.entries()) {
      // Dosi, resa e impronta devono descrivere la stessa versione, anche se il ricettario cambia durante la lettura.
      const recipe = (await production.getUsageRecipe(input.recipeId))?.current;
      if (!recipe?.fingerprint) return blocked(`Non posso verificare la versione della ricetta «${input.recipeName}». Riprova tra poco.`);
      if (!canPostRecipe(recipe.lines)) return incompleteRecipe(input.recipeId, recipe.name);
      if (input.requestedPieces !== null && input.piecesPerBatch !== recipe.output) {
        return blocked(`La resa di «${recipe.name}» è cambiata. Indicami quante dosi hai preparato.`);
      }
      const item = { ...input, recipeName: recipe.name };
      const inPlan = planned.get(item.recipeId);
      const left = inPlan ? Math.max(0, doseSum(inPlan.batchCount - inPlan.postedBatchCount)) : 0;
      // Il solo numero dei pezzi non dimostra che si sia impastata un'altra dose.
      // Se sono dichiarate sia la resa sia le dosi, le dosi prevalgono sempre.
      const obtained = item.obtainedPieces ?? item.requestedPieces;
      if (item.requestedPieces !== null && obtained !== null &&
          (item.requestedPieces !== item.batchCount * recipe.output || obtained > item.requestedPieces ||
           (item.obtainedPieces == null && left > 0 && item.batchCount > left))) {
        return askProductionDoses(item.recipeId, recipe.name, obtained, left || null, recipe.output, index);
      }
      if (inPlan) {
        planState.push([item.recipeId, inPlan.batchCount, inPlan.postedBatchCount]);
        if (left >= item.batchCount) {
          const after = doseSum(left - item.batchCount);
          counting.push(`Il piano di oggi prevede ${batches(inPlan.batchCount)} di ${item.recipeName}${inPlan.postedBatchCount > 0 ? ` (${formatQuantityFull(inPlan.postedBatchCount)} già registrat${inPlan.postedBatchCount === 1 ? 'a' : 'e'})` : ''}: ${item.batchCount === 1 ? 'questa la conto fra quelle' : 'queste le conto fra quelle'}, non in più. ${after > 0 ? `Ne ${after === 1 ? 'resterà' : 'resteranno'} ${formatQuantityFull(after)} da fare.` : 'Il piano per questa ricetta sarà fatto.'}`);
        } else if (left > 0) {
          counting.push(`Il piano di oggi prevede ancora ${batches(left)} di ${item.recipeName}: ${formatQuantityFull(doseSum(item.batchCount - left))} ${doseSum(item.batchCount - left) === 1 ? 'è' : 'sono'} in più rispetto al piano.`);
        } else {
          counting.push(`Le dosi di ${item.recipeName} previste dal piano di oggi sono già registrate: ${item.batchCount === 1 ? 'questa è' : 'queste sono'} in più.`);
        }
      }
      const expected = Number((recipe.output * item.batchCount).toFixed(8));
      // Pezzi detti («ho sfornato 92 brioche»): sono l'ottenuto. Senza pezzi detti vale la resa di ricetta.
      const said = item.obtainedPieces ?? item.requestedPieces ?? null;
      const actualOutput = said !== null && said !== expected ? said : null;
      const key = derivedKey(ctx.requestKey, `produce:${index}:${item.recipeId}`);
      if (said !== null) {
        pickups.push(...await pickupsAfterOutput(ctx.today, item.recipeId, recipe.name, item.batchCount, said));
        if (items.length === 1 && (actualOutput !== null || !Number.isInteger(item.batchCount))) {
          const details = recipe.lines.slice(0, 3).map(line => {
            const unit = line.stockUnit ?? line.unit;
            const factor = unitConversionFactor(line.unit, unit);
            if (factor === null) return `${line.name} · verifica l’unità di misura`;
            return `${line.name} ${formatQuantityFull(line.quantity * item.batchCount * factor)} ${unit}`;
          });
          measured.push(`Consumo previsto per ${batches(item.batchCount)} · ${details.join(' · ')}${recipe.lines.length > 3 ? ' …' : ''}`);
          const link = siteLink(`/production?registra=1&recipe=${item.recipeId}&dosi=${item.batchCount}&ottenuti=${said}&invio=${key}#registra`);
          if (link) measured.push(`Hai pesato quantità diverse? Puoi correggere e confermare nell’app al posto della chat. ${link}`);
        }
      }
      lines.push({
        key, recipeId: item.recipeId, recipeName: item.recipeName,
        batchCount: item.batchCount, actualOutput, expected, fingerprint: recipe.fingerprint,
      });
      shown.push(actualOutput !== null
        ? `• ${item.recipeName} · ${batches(item.batchCount)} · ottenuti ${formatQty(actualOutput)} su ${formatQty(expected)} previsti: a banco carico ${formatQty(actualOutput)}`
        : `• ${item.recipeName} · ${batches(item.batchCount)} · ${formatQty(expected)} a banco`);
    }
    // Due vocali distinti hanno chiavi diverse. Confronta la dichiarazione con quanto è stato
    // registrato negli ultimi 15 minuti, anche dall’app o da una seconda persona.
    const similar = lines.flatMap(l => {
      const match = runs.find(r => r.recipeId === l.recipeId && r.doses === l.batchCount &&
        (r.declared ?? r.expected) === (l.actualOutput ?? l.expected) &&
        Math.abs(ctx.now.getTime() - Date.parse(r.at)) <= 15 * 60_000);
      return match ? [match] : [];
    });
    const declared = lines.some((l) => l.actualOutput !== null);
    return {
      kind: 'ready', title: 'Produzione di oggi, già sfornata', confirmLabel: similar.length ? 'È un’altra sfornata' : items.length === 1 ? `Registra ${batches(items[0].batchCount)}`.slice(0, 20) : 'Registra produzione',
      lines: [
        ...(similar.length ? ['Una sfornata con le stesse dosi e gli stessi pezzi risulta già registrata negli ultimi 15 minuti. Se è la stessa, scegli Annulla. Se è un’altra, la conferma scaricherà di nuovo gli ingredienti.'] : []),
        ...shown,
        lines.some(l => !Number.isInteger(l.batchCount))
          ? 'Scarico gli ingredienti in proporzione alle dosi indicate. I pezzi ottenuti vanno a banco.'
          : declared
          ? 'Gli ingredienti li scalo per le dosi intere, come da ricetta (è un calcolo): la resa diversa non cambia il consumo. Se hai cambiato le dosi, correggi il numero.'
          : 'Alla conferma scarico gli ingredienti dal magazzino e carico i pezzi a banco.',
        ...counting, ...pickups, ...measured,
      ],
      resolved: { items: lines },
      // Ricetta cambiata fra riepilogo e conferma (resa o dosi), o piano avanzato nel frattempo
      // (un collega ha registrato un'infornata): la proposta non vale più, si rilegge.
      state: { recipes: lines.map((l) => [l.recipeId, l.fingerprint]), plan: planState, similar: similar.map(r => r.id) },
    };
  },
  async apply({ items }) {
    const lines: string[] = [];
    for (const [index, item] of items.entries()) {
      try {
        const result = await production.quickProduce({
          recipeId: item.recipeId, batchCount: item.batchCount, requestKey: item.key,
          ...(item.actualOutput !== null ? { actualOutput: item.actualOutput } : {}),
          ...(item.fingerprint ? { expectedFingerprint: item.fingerprint } : {}),
        });
        lines.push(`• ${item.recipeName} · ${batches(item.batchCount)} — ${result.summary}`);
      } catch (error) {
        // Le righe già registrate restano dichiarate: niente «tutto fallito» se una è passata.
        if (index === 0) throw error;
        lines.push(`• ${item.recipeName}: NON registrata (${reasonOf(error).replace(/\.$/, '')}).`);
      }
    }
    return { lines: ['Produzione registrata:', ...lines] };
  },
};

// ── «Ne sono uscite 54 invece di 60»: la sfornata del piano di oggi, detta senza il prodotto ─────────────
// Prodotto e dosi si riconoscono dal piano di OGGI: le dosi di una ricetta non ancora registrate che danno proprio i
// pezzi previsti detti («invece di 60»). Una sola: il riepilogo è quello di «ho sfornato …» (stessa azione di dominio
// production.quickProduce, stessa chiave, ingredienti per le dosi indicate, a banco l'ottenuto) con previsti, ottenuti e i
// ritiri di oggi che cambiano. Più d'una: si chiede quale. Nessuna: si dice che cosa resta da registrare. Per i pezzi
// che mancano ai ritiri nessun cliente viene scelto: si dice quanti sono, da assegnare. Le dosi già registrate non
// si registrano di nuovo (niente doppio scarico).
const outputSchema = z.object({
  obtained: z.number().int().min(0).max(100_000),
  expected: z.number().int().positive().max(100_000).nullable(),
  recipeId: uuid.nullable().optional(),
}).strict();
type OutputPayload = z.infer<typeof outputSchema>;
export const OUTPUT_ACTUAL = 'production.output_actual';

/** I ritiri di oggi della ricetta con i pezzi davvero usciti: ciò che cambierebbe alla conferma. */
async function pickupsAfterOutput(today: string, recipeId: string, recipeName: string, doses: number, obtained: number): Promise<string[]> {
  const input = await production.getPickupCoverageInput({ date: today, until: null, recipeIds: [recipeId] });
  // Lo stesso conteggio dei ritiri, con le dosi registrate e i pezzi usciti al posto della resa di ricetta.
  const before = pickupCoverage(input).products.find((p) => p.recipeId === recipeId);
  const after = pickupCoverage({
    ...input,
    produced: { ...input.produced, [recipeId]: (before?.produced ?? 0) + obtained },
    plan: input.plan ? { ...input.plan, items: input.plan.items.map((i) => (i.recipeId === recipeId ? { ...i, postedBatches: Math.min(i.batches, doseSum(i.postedBatches + doses)) } : i)) } : null,
  });
  const product = after.products.find((p) => p.recipeId === recipeId);
  if (!product || product.window.booked === 0) return [`Nessun ritiro di ${pieceName(recipeName, 2)} prenotato per oggi: i ${formatQty(obtained)} pezzi vanno tutti a banco.`];
  const lines = simulationPickupLines(after, (iso) => formatDate(iso, today));
  if ((product.missing ?? 0) > 0) {
    lines.push(`Le prenotazioni restano come sono: i ${formatQty(product.missing!)} pezzi che mancano li assegni tu, nessun cliente viene tolto da solo.`);
  }
  return lines;
}

export const outputActual: WriteAction<OutputPayload, { items: ProducedLine[] }> = {
  id: OUTPUT_ACTUAL, kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Registra la sfornata di una ricetta del piano di oggi con i pezzi davvero ottenuti, riconoscendola dai pezzi previsti: ingredienti scaricati per le dosi indicate, a banco i pezzi ottenuti, dosi contate nel piano. Mostra prima i ritiri di oggi che cambiano; nessuna prenotazione viene toccata. Ripetibile senza doppio scarico.',
  service: 'production.getPlanForDate + getPickupCoverageInput; production.quickProduce (requestKey, actualOutput)',
  idempotent: true,
  schema: outputSchema,
  async preview({ obtained, expected, recipeId }, ctx) {
    const plan = await production.getPlanForDate(ctx.today);
    const said = `Ne sono uscite ${formatQty(obtained)}${expected !== null ? ` invece di ${formatQty(expected)}` : ''}`;
    if (!plan || (plan.status !== 'draft' && plan.status !== 'in_progress')) {
      return blocked(`${said}: oggi non c'è un piano in corso a cui legarle. Dimmi il prodotto, ad esempio «ho sfornato ${formatQty(obtained)} brioche».`);
    }
    const open = plan.items
      .map((i) => ({ item: i, left: Math.max(0, doseSum(i.batchCount - i.postedBatchCount)), per: i.piecesPerBatch ?? null }))
      .filter((x) => x.left > 0);
    const leftText = (x: (typeof open)[number]) =>
      `${x.item.recipeName} ${batches(x.left)}${x.per !== null ? ` (${formatQty(x.left * x.per)} ${pieceName(x.item.recipeName, x.left * x.per)})` : ''}`;
    // Le dosi che danno i pezzi previsti detti: tutte quelle che restano, oppure un'infornata di una parte di esse
    // (60 previsti con 20 a dose = 3 dosi). Senza previsto: tutte le dosi che restano.
    const doses = (x: (typeof open)[number]): number | null => {
      if (expected === null) return x.left;
      if (x.per === null || x.per <= 0) return null;
      if (Math.abs(x.left * x.per - expected) < 1e-9) return x.left;
      if (expected % x.per !== 0) return null;
      const n = expected / x.per;
      return n >= 1 && n <= x.left ? n : null;
    };
    const pool = open
      .filter((x) => !recipeId || x.item.recipeId === recipeId)
      .map((x) => ({ ...x, doses: doses(x) }))
      .filter((x): x is (typeof open)[number] & { doses: number } => x.doses !== null);
    if (pool.length === 0) {
      if (open.length === 0) return blocked(`${said}: le dosi del piano di oggi risultano già tutte registrate, quindi non le registro una seconda volta. Se a banco i pezzi sono diversi, correggili dal conteggio del banco.`);
      return blocked(`${said}: nel piano di oggi non trovo dosi da registrare che diano ${expected !== null ? `${formatQty(expected)} pezzi` : 'quei pezzi'}. Restano da registrare: ${open.map(leftText).join(', ')}. Dimmi il prodotto, ad esempio «ho sfornato ${formatQty(obtained)} ${pieceName(open[0].item.recipeName, obtained)}».`);
    }
    if (pool.length > 3) {
      return blocked(`${said}: nel piano di oggi più prodotti danno ${expected !== null ? `${formatQty(expected)} pezzi` : 'quei pezzi'} (${pool.map((x) => x.item.recipeName).join(', ')}). Dimmi quale, ad esempio «ho sfornato ${formatQty(obtained)} ${pieceName(pool[0].item.recipeName, obtained)}».`);
    }
    if (pool.length > 1) {
      return {
        kind: 'choose',
        question: `${said}: di quale prodotto del piano di oggi? ${pool.map((x) => `${x.item.recipeName}, ${batches(x.doses)}${x.per !== null ? ` da ${formatQty(x.per)}` : ''}`).join(' · ')}.`,
        options: pool.map((x) => ({ label: x.item.recipeName.slice(0, 20), payload: { obtained, expected, recipeId: x.item.recipeId } })),
      };
    }
    const target = pool[0];
    if (!target.per || obtained > target.doses * target.per + 1e-9) {
      return askProductionDoses(target.item.recipeId, target.item.recipeName, obtained, target.doses, target.per ?? 0);
    }
    const base = await quickProduce.preview({
      items: [{
        recipeId: target.item.recipeId, recipeName: target.item.recipeName, batchCount: target.doses,
        line: `${target.item.recipeName} · ${formatQty(obtained)} pezzi`, requestedPieces: null, piecesPerBatch: target.per, obtainedPieces: obtained,
      }],
    }, ctx);
    if (base.kind !== 'ready') return base;
    return {
      ...base,
      title: `Sfornata di oggi: ${target.item.recipeName}, ${batches(target.doses)} del piano`,
    };
  },
  async apply(resolved, ctx) {
    const done = await quickProduce.apply(resolved, ctx);
    const banco = siteLink('/banco');
    const plan = await production.getPlanForDate(ctx.today);
    const planLink = plan ? siteLink(`/production/${plan.id}`) : null;
    return {
      lines: [
        ...done.lines,
        'Piano di oggi, Oggi e Banco leggono questa registrazione: nessuna prenotazione è cambiata.',
        ...(planLink ? [`Apri il piano di oggi: ${planLink}`] : []),
        ...(banco ? [`Apri il banco: ${banco}`] : []),
      ],
    };
  },
};

export const planComplete: WriteAction<{ planDate: string }, { planId: string; planDate: string }> = {
  id: 'production.plan_complete', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Completa il piano del giorno: scarica gli ingredienti delle dosi non ancora registrate e carica i prodotti finiti. Un reinvio restituisce l\'esito già registrato, senza secondo scarico.',
  service: 'production.completePlan (requestKey)',
  idempotent: true,
  schema: z.object({ planDate: isoDate }).strict(),
  async preview({ planDate }, ctx) {
    const plan = await planForDate(planDate);
    const day = formatDate(planDate, ctx.today);
    if (!plan) return blocked(`Per ${day} non c'è un piano da completare.`);
    if (plan.status === 'completed') return { kind: 'done', message: `Il piano di ${day} risulta già completato.` };
    if (planDate > ctx.today) return blocked(`Il piano di ${day} è nel futuro: lo completo il giorno in cui si produce.`);
    const preflight = await production.getPlanPreflight(plan.id);
    const invalid = preflight.exceptions.find(e => e.kind !== 'insufficient_stock');
    if (invalid) return incompleteRecipe(invalid.recipeId, invalid.recipeName);
    return {
      kind: 'ready', title: `Completare il piano di ${day}`, confirmLabel: 'Completa piano',
      lines: [...plan.items.map((i) => `• ${i.recipeName} · ${output(i)}`), 'Alla conferma scarico gli ingredienti delle dosi non ancora registrate e carico i prodotti finiti.'],
      resolved: { planId: plan.id, planDate },
      state: { status: plan.status, updatedAt: plan.updatedAt, items: plan.items.map((i) => [i.recipeId, i.batchCount]) },
    };
  },
  async apply({ planId, planDate }, ctx) {
    const report = await production.completePlan(planId, { requestKey: ctx.requestKey });
    const plan = await production.getPlan(planId);
    if (plan.status !== 'completed') throw new BusinessRuleError('Il piano non risulta completato: controllalo dal sito.');
    const done = report ?? plan.completionReport;
    const skipped = done?.skipped.length ?? 0;
    return {
      lines: [
        `Piano di ${formatDate(planDate, ctx.today)} completato: ${done?.consumed.length ?? 0} ingredienti scaricati${report?.replayed ? ' (già registrato prima: non ripetuto)' : ''}.`,
        ...(skipped > 0 ? [`${skipped} rig${skipped === 1 ? 'a non scaricata' : 'he non scaricate'} per unità non convertibile: correggile dal sito.`] : []),
      ],
    };
  },
};

// ── «Il piano di domani, non oggi»: sposta righe da un giorno all'altro ─────
// Le righe delle ricette nominate passano dalla bozza di un giorno a quella di un altro (dosi sommate se la ricetta
// c'è già). La bozza di partenza che resta vuota si annulla. Un riepilogo, un tocco; niente magazzino.
function planSnapshot(plan: ProductionPlan) {
  return { id: plan.id, items: Object.fromEntries(plan.items.map(i => [i.recipeId, [i.batchCount, i.postedBatchCount] as [number, number]])) };
}
interface PlanMoveResolved {
  command: import('@/modules/production/types').PlanMoveCommand;
  remaining: number;
  short: string[];
  hasBases?: boolean;
}
export const planMove: WriteAction<{ from: string; to: string; recipeIds: string[] }, PlanMoveResolved> = {
  id: 'production.plan_move', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Sposta le righe delle ricette indicate dalla bozza di piano di un giorno a quella di un altro (crea la bozza se manca, somma le dosi se la ricetta c\'è già). La bozza di partenza rimasta vuota viene annullata. Nessun movimento di magazzino.',
  service: 'production.movePlanItems (requestKey)',
  idempotent: true,
  schema: z.object({ from: isoDate, to: isoDate, recipeIds: z.array(uuid).min(1).max(40) }).strict(),
  async preview({ from, to, recipeIds }, ctx) {
    if (from === to) return { kind: 'done', message: 'Il piano è già su quel giorno.' };
    if (to < ctx.today) return blocked('Non pianifico una data passata.');
    const source = await planForDate(from);
    const fromDay = formatDate(from, ctx.today);
    const toDay = formatDate(to, ctx.today);
    if (!source) return blocked(`Per ${fromDay} non c'è un piano: non c'è niente da spostare.`);
    if (source.status !== 'draft') return blocked(`Il piano di ${fromDay} non è più in bozza: da qui non lo sposto.`);
    const moving = source.items.filter((i) => recipeIds.includes(i.recipeId));
    if (moving.length === 0) return blocked(`Nel piano di ${fromDay} queste ricette non ci sono più: non c'è niente da spostare.`);
    if (moving.some(i => i.postedBatchCount > 0)) return blocked('Ci sono già dosi registrate per queste ricette. Puoi spostare solo quelle ancora interamente in bozza.');
    const target = await planForDate(to);
    if (target && target.status !== 'draft') return blocked(`Il piano di ${toDay} non è più in bozza: da qui non cambio le sue righe.`);
    const items = (target?.items ?? []).map((i) => ({ recipeId: i.recipeId, batchCount: i.batchCount, notes: i.notes }));
    for (const m of moving) {
      const at = items.find((i) => i.recipeId === m.recipeId);
      if (at) at.batchCount = doseSum(at.batchCount + m.batchCount); else items.push({ recipeId: m.recipeId, batchCount: m.batchCount, notes: m.notes });
    }
    const keep = source.items.filter((i) => !recipeIds.includes(i.recipeId)).map((i, n) => ({ recipeId: i.recipeId, batchCount: i.batchCount, sortOrder: n, notes: i.notes }));
    const rows = items.map((i, n) => ({ ...i, sortOrder: n }));
    const { short, hasBases, shortageLines } = await shortOf(rows, to);
    const moved = moving.map((m) => `${m.recipeName} · ${batches(m.batchCount)}`);
    return {
      kind: 'ready', title: `Sposto su ${toDay}`, confirmLabel: `Sposta`,
      lines: [
        ...moved.map((m) => `• ${m}`),
        keep.length > 0
          ? `Resta su ${fromDay.replace(/,.*$/u, '')}: ${source.items.filter((i) => !recipeIds.includes(i.recipeId)).map((i) => `${i.recipeName} ${batches(i.batchCount)}`).join(', ')}.`
          : `La bozza di ${fromDay.replace(/,.*$/u, '')} resta vuota: la annullo.`,
        ...shortageLines,
      ],
      resolved: {
        command: { from, to, recipes: moving.map(m => m.recipeId), source: planSnapshot(source), target: target ? planSnapshot(target) : null },
        remaining: keep.length, short, hasBases,
      },
      state: { source: planSnapshot(source), target: target ? planSnapshot(target) : null },
    };
  },
  async apply(resolved, ctx) {
    const target = await production.movePlanItems(resolved.command, ctx.requestKey);
    return {
      lines: [
        `✅ Spostato su ${formatDate(resolved.command.to, ctx.today)}:`,
        ...target.items.map((i) => `• ${i.recipeName} · ${output(i)}`),
        resolved.remaining > 0 ? `Su ${formatDate(resolved.command.from, ctx.today).replace(/,.*$/u, '')} restano ${resolved.remaining} righe.` : `La bozza di ${formatDate(resolved.command.from, ctx.today).replace(/,.*$/u, '')} è annullata.`,
      ],
      ...afterSave(resolved.command.to, resolved),
    };
  },
};

export const applyTemplate: WriteAction<Record<string, never>, { days: number }> = {
  id: 'production.apply_template', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Applica la settimana tipo GIÀ SALVATA ai prossimi 7 giorni senza piano. Non modifica la settimana tipo.',
  service: 'production.applyWeekTemplate',
  schema: z.object({}).strict(),
  async preview() {
    const week = await production.getWeekTemplate();
    const filled = week.filter((d) => d.items.length > 0);
    if (filled.length === 0) return blocked('La settimana tipo è vuota. Si compila dal sito (Produzione → Settimana tipo): da WhatsApp non si modifica.');
    return {
      kind: 'ready', title: 'Applicare la settimana tipo', confirmLabel: 'Applica settimana',
      lines: [`Creo i piani in bozza dei prossimi 7 giorni che non ne hanno uno (${filled.length} giorni della settimana tipo hanno ricette).`, 'I giorni che hanno già un piano non vengono toccati.'],
      resolved: { days: filled.length }, state: null,
    };
  },
  async apply(_resolved, ctx) {
    const result = await production.applyWeekTemplate();
    // La settimana appena pianificata: se manca qualcosa, l'ordine dei mancanti è il tocco successivo.
    const days = [...result.created, ...result.skipped].sort();
    const range = days.length > 0 ? { from: days[0], to: days[days.length - 1] } : null;
    const missing = range && result.created.length > 0 ? await rangeShortage(range) : [];
    return {
      lines: [
        result.created.length > 0 ? `Piani creati: ${result.created.map((d) => formatDate(d, ctx.today)).join(', ')}.` : 'Nessun piano nuovo da creare.',
        ...(result.skipped.length > 0 ? [`Già presenti, non toccati: ${result.skipped.map((d) => formatDate(d, ctx.today)).join(', ')}.`] : []),
        ...(missing.length > 0 ? [`⚠️ Per la settimana ${missing.length === 1 ? 'manca 1 ingrediente' : `mancano ${missing.length} ingredienti`}.`] : []),
      ],
      ...(missing.length > 0 && range ? { next: { actionId: PLAN_ORDER, payload: range } } : {}),
    };
  },
};
