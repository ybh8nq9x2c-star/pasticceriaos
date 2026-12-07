// Produzione: piano (vista, creazione, correzione della bozza, fabbisogno),
// produzione effettiva, completamento, settimana tipo ESISTENTE.
// Servizi: modules/production/service.ts. Mai `saveWeekTemplate` (impostazione).
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { formatQuantityFull } from '@/lib/units';
import * as production from '@/modules/production/service';
import type { ProductionPlan, ProductionPlanItem } from '@/modules/production/types';
import { doseOutputText, wholeBatches } from '@/modules/production/simulation';
import { formatDate, formatQty } from '../language';
import { reasonOf } from '../errors';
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

// «Dose» = dose di ricetta (batch_count); l'infornata è il carico del forno. Chi scrive può dire l'una o l'altra.
const batches = (n: number) => `${formatQty(n)} ${n === 1 ? 'dose' : 'dosi'}`;
/** «3 dosi → 3 crostate (24 porzioni)»: pezzi e porzioni distinti, stessa frase dell'app. */
const output = (i: Pick<ProductionPlanItem, 'recipeName' | 'batchCount'> & Partial<Pick<ProductionPlanItem, 'piecesPerBatch' | 'basePortions'>>) =>
  doseOutputText({ recipeName: i.recipeName, batches: i.batchCount, piecesPerBatch: i.piecesPerBatch ?? null, portionsPerBatch: i.basePortions ?? null });

export const planView: ReadAction<{ date: string }> = {
  id: 'production.plan_view', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: legge il piano di produzione di un giorno.',
  service: 'production.getPlanForDate',
  schema: z.object({ date: isoDate }).strict(),
  async answer({ date }, ctx) {
    const plan = await planForDate(date);
    if (!plan) return [`Per ${formatDate(date, ctx.today)} non c'è ancora un piano di produzione.`];
    return [
      `Piano di ${formatDate(date, ctx.today)} (${PLAN_STATE[plan.status] ?? plan.status}):`,
      ...plan.items.map((i) => `• ${i.recipeName} · ${output(i)}`),
    ];
  },
};

export const requirements: ReadAction<{ date: string }> = {
  id: 'production.requirements', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: calcola il fabbisogno di ingredienti del piano e lo confronta con il magazzino.',
  service: 'production.computePlanRequirements',
  schema: z.object({ date: isoDate }).strict(),
  async answer({ date }, ctx) {
    const plan = await planForDate(date);
    if (!plan) return [`Per ${formatDate(date, ctx.today)} non c'è un piano: senza piano non c'è un fabbisogno da calcolare.`];
    const rows = await production.computePlanRequirements(plan.items.map((i) => ({ recipeId: i.recipeId, batchCount: i.batchCount })));
    if (rows.length === 0) return [`Il piano di ${formatDate(date, ctx.today)} non ha ingredienti da calcolare.`];
    const short = rows.filter((r) => r.shortage > 0);
    const odd = rows.filter((r) => r.status === 'unit_incompatible');
    return [
      `Fabbisogno del piano di ${formatDate(date, ctx.today)}:`,
      // Per intero (fino a 7 decimali): 0,4 g su una scorta in kg si leggono «0,0004 kg», mai «0 kg».
      ...rows.map((r) => `• ${r.ingredientName}: servono ${formatQuantityFull(r.totalRequired)} ${r.unit}, in magazzino ${formatQuantityFull(r.currentStock)} ${r.unit}${r.shortage > 0 ? ` → mancano ${formatQuantityFull(r.shortage)} ${r.unit}` : ''}`),
      short.length === 0 ? 'Il magazzino copre tutto.' : `Mancano ${short.length} ingredient${short.length === 1 ? 'e' : 'i'}.`,
      ...(odd.length > 0 ? [`Attenzione: ${odd.map((r) => r.ingredientName).join(', ')} ha righe con unità non convertibili, escluse dal totale.`] : []),
    ];
  },
};

// ── Crea o corregge il piano di un giorno ───────────────────────────────────
const planItem = z.object({
  recipeId: uuid, recipeName: z.string(), batchCount: z.number().int().positive(), line: z.string(),
  requestedPieces: z.number().nullable(), piecesPerBatch: z.number().nullable(), correctedFrom: z.number().nullable().optional(),
  // R4 (092): pezzi DAVVERO ottenuti, quando chi scrive li dichiara («ho sfornato 92 su 100»).
  obtainedPieces: z.number().min(0).max(1_000_000).nullable().optional(),
}).strict();
type PlanSetPayload = { planDate: string; items: z.infer<typeof planItem>[] };
interface PlanSetResolved {
  mode: 'create' | 'update';
  planId: string | null;
  planDate: string;
  /** Righe COMPLETE che il servizio riceve (in aggiornamento: esistenti + nuove). */
  items: { recipeId: string; batchCount: number; sortOrder: number; notes?: string | null }[];
}

export const planSet: WriteAction<PlanSetPayload, PlanSetResolved> = {
  id: 'production.plan_set', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Crea il piano del giorno (bozza) oppure aggiorna le righe nominate di una bozza esistente. Nessun movimento di magazzino.',
  service: 'production.createPlan (requestKey) / production.updatePlan',
  schema: z.object({ planDate: isoDate, items: z.array(planItem).min(1).max(40) }).strict(),
  async preview({ planDate, items }, ctx) {
    if (planDate < ctx.today) return blocked('Non pianifico una data passata. Se è già prodotto, scrivimi «ho sfornato …».');
    // Stessa ricetta nominata due volte: una riga sola, con i PEZZI sommati prima di arrotondare alle dosi
    // (10 + 10 brioche da 20 per dose = 1 dose, non 2) e le dosi dette esplicitamente che restano.
    const acc = new Map<string, { name: string; explicit: number; pieces: number; perBatch: number | null; lines: string[] }>();
    for (const item of items) {
      const a = acc.get(item.recipeId) ?? { name: item.recipeName, explicit: 0, pieces: 0, perBatch: item.piecesPerBatch, lines: [] };
      if (item.requestedPieces !== null && item.piecesPerBatch) a.pieces += item.requestedPieces;
      else a.explicit += item.batchCount;
      a.lines.push(item.line);
      acc.set(item.recipeId, a);
    }
    const wanted = new Map<string, { name: string; batchCount: number; line: string }>();
    for (const [recipeId, a] of acc) {
      const batchCount = wholeBatches(a.explicit, a.pieces, a.perBatch);
      const made = a.perBatch ? ` · ${formatQty(batchCount * a.perBatch)} pezzi previsti` : '';
      const asked = a.pieces > 0 ? ` · ${formatQty(a.pieces + (a.perBatch ? a.explicit * a.perBatch : 0))} pezzi richiesti in tutto` : '';
      wanted.set(recipeId, { name: a.name, batchCount, line: a.lines.length === 1 ? a.lines[0] : `${a.name}${asked} · ${batches(batchCount)}${a.perBatch ? ` da ${formatQty(a.perBatch)}` : ''}${made}` });
    }
    const existing = await planForDate(planDate);
    const day = formatDate(planDate, ctx.today);
    if (!existing) {
      const rows = [...wanted.entries()].map(([recipeId, w], i) => ({ recipeId, batchCount: w.batchCount, sortOrder: i }));
      return {
        kind: 'ready', title: `Piano di ${day}`, confirmLabel: 'Crea piano',
        lines: [...[...wanted.values()].map((w) => `• ${w.line}`), 'Nasce in bozza: il magazzino non si muove finché non completi la produzione.'],
        resolved: { mode: 'create', planId: null, planDate, items: rows },
        state: { plan: null },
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
        if (merged[at].batchCount === w.batchCount) lines.push(`• ${w.name}: già ${batches(w.batchCount)} (invariato)`);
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
    return {
      kind: 'ready', title: `Piano di ${day}: c'è già una bozza`, confirmLabel: 'Aggiorna piano', lines,
      resolved: { mode: 'update', planId: existing.id, planDate, items: merged.map((m, i) => ({ recipeId: m.recipeId, batchCount: m.batchCount, sortOrder: i, notes: m.notes })) },
      state: { plan: existing.id, status: existing.status, updatedAt: existing.updatedAt, items: existing.items.map((i) => [i.recipeId, i.batchCount]) },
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
    };
  },
};

// ── Produzione effettiva ─────────────────────────────────────────────────────
// R4 (092). Tre garanzie: (1) ogni ricetta della proposta ha la sua chiave, quindi un
// reinvio non consuma due volte; (2) la proposta porta l'impronta della ricetta vista
// (resa e dosi): se cambia prima della conferma non si applica; (3) i pezzi ottenuti
// dichiarati vanno a banco così come sono, mentre gli ingredienti si scalano per le
// infornate intere della ricetta — nessuna riduzione proporzionale inventata.
interface ProducedLine { key: string; recipeId: string; recipeName: string; batchCount: number; actualOutput: number | null; expected: number | null; fingerprint: string | null }
export const quickProduce: WriteAction<{ items: z.infer<typeof planItem>[] }, { items: ProducedLine[] }> = {
  id: 'production.quick_produce', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Registra infornate GIÀ prodotte sul piano di oggi: scarica gli ingredienti (FEFO) per le infornate intere e carica a banco i pezzi previsti dalla ricetta oppure quelli ottenuti dichiarati. Ripetibile senza doppio consumo; se la ricetta cambia dopo il riepilogo non si applica.',
  service: 'production.quickProduce (requestKey, actualOutput, expectedFingerprint)',
  idempotent: true,
  schema: z.object({ items: z.array(planItem).min(1).max(20) }).strict(),
  async preview({ items }, ctx) {
    const lines: ProducedLine[] = [];
    const shown: string[] = [];
    // 093: le infornate dette contano prima fra quelle che il piano di oggi prevede e non sono ancora
    // registrate. Lo si dice PRIMA della conferma: stesso fatto, una volta sola.
    const todayPlan = await production.getPlanForDate(ctx.today);
    const planned = new Map((todayPlan && todayPlan.status !== 'cancelled' ? todayPlan.items : []).map((i) => [i.recipeId, i]));
    const counting: string[] = [];
    const planState: [string, number, number][] = [];
    for (const [index, item] of items.entries()) {
      const inPlan = planned.get(item.recipeId);
      if (inPlan) {
        planState.push([item.recipeId, inPlan.batchCount, inPlan.postedBatchCount]);
        const left = Math.max(0, inPlan.batchCount - inPlan.postedBatchCount);
        if (left >= item.batchCount) {
          const after = left - item.batchCount;
          counting.push(`Il piano di oggi prevede ${batches(inPlan.batchCount)} di ${item.recipeName}${inPlan.postedBatchCount > 0 ? ` (${inPlan.postedBatchCount} già registrat${inPlan.postedBatchCount === 1 ? 'a' : 'e'})` : ''}: ${item.batchCount === 1 ? 'questa la conto fra quelle' : 'queste le conto fra quelle'}, non in più. ${after > 0 ? `Ne ${after === 1 ? 'resterà' : 'resteranno'} ${after} da fare.` : 'Il piano per questa ricetta sarà fatto.'}`);
        } else if (left > 0) {
          counting.push(`Il piano di oggi prevede ancora ${batches(left)} di ${item.recipeName}: ${item.batchCount - left} ${item.batchCount - left === 1 ? 'è' : 'sono'} in più rispetto al piano.`);
        } else {
          counting.push(`Le dosi di ${item.recipeName} previste dal piano di oggi sono già registrate: ${item.batchCount === 1 ? 'questa è' : 'queste sono'} in più.`);
        }
      }
      const proposal = await production.getProducedProposal(item.recipeId);
      const expected = proposal.outputPerBatch === null ? null : proposal.outputPerBatch * item.batchCount;
      // Pezzi detti («ho sfornato 92 brioche»): sono l'ottenuto. Senza pezzi detti vale la resa di ricetta.
      const said = item.obtainedPieces ?? item.requestedPieces ?? null;
      const actualOutput = said !== null && said !== expected ? said : null;
      lines.push({
        key: derivedKey(ctx.requestKey, `produce:${index}:${item.recipeId}`), recipeId: item.recipeId, recipeName: item.recipeName,
        batchCount: item.batchCount, actualOutput, expected, fingerprint: proposal.fingerprint,
      });
      shown.push(actualOutput !== null
        ? `• ${item.recipeName} · ${batches(item.batchCount)} · ottenuti ${formatQty(actualOutput)}${expected !== null ? ` su ${formatQty(expected)} previsti` : ''}: a banco carico ${formatQty(actualOutput)}`
        : `• ${item.recipeName} · ${batches(item.batchCount)}${expected !== null ? ` · ${formatQty(expected)} a banco` : ''}`);
    }
    const declared = lines.some((l) => l.actualOutput !== null);
    return {
      kind: 'ready', title: 'Produzione di oggi, già sfornata', confirmLabel: items.length === 1 ? `Registra ${batches(items[0].batchCount)}`.slice(0, 20) : 'Registra produzione',
      lines: [
        ...shown,
        declared
          ? 'Gli ingredienti li scalo per le dosi intere, come da ricetta (è un calcolo): la resa diversa non cambia il consumo. Se hai fatto meno dosi, correggi il numero.'
          : 'Alla conferma scarico gli ingredienti dal magazzino e carico i pezzi a banco.',
        ...counting,
      ],
      resolved: { items: lines },
      // Ricetta cambiata fra riepilogo e conferma (resa o dosi), o piano avanzato nel frattempo
      // (un collega ha registrato un'infornata): la proposta non vale più, si rilegge.
      state: { recipes: lines.map((l) => [l.recipeId, l.fingerprint]), plan: planState },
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

export const planComplete: WriteAction<{ planDate: string }, { planId: string; planDate: string }> = {
  id: 'production.plan_complete', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Completa il piano del giorno: scarica gli ingredienti delle infornate non ancora registrate e carica i prodotti finiti. Un reinvio restituisce l\'esito già registrato, senza secondo scarico.',
  service: 'production.completePlan (requestKey)',
  idempotent: true,
  schema: z.object({ planDate: isoDate }).strict(),
  async preview({ planDate }, ctx) {
    const plan = await planForDate(planDate);
    const day = formatDate(planDate, ctx.today);
    if (!plan) return blocked(`Per ${day} non c'è un piano da completare.`);
    if (plan.status === 'completed') return { kind: 'done', message: `Il piano di ${day} risulta già completato.` };
    if (planDate > ctx.today) return blocked(`Il piano di ${day} è nel futuro: lo completo il giorno in cui si produce.`);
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
    return {
      lines: [
        result.created.length > 0 ? `Piani creati: ${result.created.map((d) => formatDate(d, ctx.today)).join(', ')}.` : 'Nessun piano nuovo da creare.',
        ...(result.skipped.length > 0 ? [`Già presenti, non toccati: ${result.skipped.map((d) => formatDate(d, ctx.today)).join(', ')}.`] : []),
      ],
    };
  },
};
