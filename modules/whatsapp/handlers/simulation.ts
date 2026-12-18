// «Per domani riesco a fare 60 brioche e 3 crostate?» — simulazione del piano di un giorno.
//
// UNA sola azione per chat e app (`production.plan_check`): l'anteprima legge i dati con la sessione di chi
// chiede (production.loadSimulationWorld) e calcola dentro BakeryOs (modules/production/simulation.ts), senza
// modelli; la conferma salva il piano in bozza (production.createPlan con la chiave della proposta, o
// updatePlan sulla bozza del giorno). Simulare, salvare il piano, preparare un ordine in bozza e inviarlo
// restano decisioni distinte: questa azione arriva al piano salvato e indica l'ordine come passo facoltativo.
//
// Le righe salvate sono ASSOLUTE (già sommate o sostituite in anteprima) e l'impronta contiene la bozza del
// giorno com'era: una seconda conferma non somma due volte, trova lo stato cambiato.
// Chi ha un profilo in sola lettura riceve la stessa simulazione da `production.simulate`, senza salvataggio.
import * as reporting from '@/modules/reporting/service';
import { formatQuantityFull } from '@/lib/units';
import { formatCurrency } from '@/lib/utils';
import { naturalAnswer } from '../scenario';
import { doses as doseCount } from '@/modules/production/doses';
import { z } from 'zod';
import { PLAN_ORDER, planOrderFor } from './plan-orders';
import { BusinessRuleError } from '@/lib/errors';
import * as production from '@/modules/production/service';
import {
  amountText, answerOf, calcText, doseOutputText, fitText, incomingText, limitsText, pieceName, resolveLines, saveLabel, shortText, simulate,
  type ExistingMode, type SimRequest, type SimResult, type SimWorld,
} from '@/modules/production/simulation';
import { simulationPickupLines, simulationPickups, type PickupCoverage } from '@/modules/production/pickup-coverage';
import { formatDate, formatQty } from '../language';
import { siteLink } from '../site-link';
import { READERS, WRITERS, blocked, type ActionContext, type PreviewResult, type ReadAction, type SimulationView, type WriteAction } from '../contract';

export const PLAN_CHECK = 'production.plan_check';
export const SIMULATE = 'production.simulate';

const uuid = z.string().uuid();
const checkItem = z.object({
  recipeId: uuid, recipeName: z.string().max(200), batchCount: doseCount.max(999), line: z.string().max(500),
  requestedPieces: z.number().int().positive().max(1_000_000).nullable(), piecesPerBatch: z.number().positive().max(1_000_000).nullable(),
  // Resa detta per la sola simulazione: la ricetta non cambia.
  yieldOverride: z.number().int().positive().max(100_000).nullable().optional(),
}).strict();
export const checkSchema = z.object({
  planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  items: z.array(checkItem).min(1).max(5),
  existing: z.enum(['add', 'replace']).nullable().optional(),
}).strict();
export type CheckPayload = z.infer<typeof checkSchema>;

interface CheckResolved {
  mode: 'create' | 'update';
  planId: string | null;
  planDate: string;
  items: { recipeId: string; batchCount: number; sortOrder: number; notes?: string | null }[];
  /** Ciò che manca ancora al momento del salvataggio: la ricevuta lo ricorda col passo facoltativo dell'ordine. */
  short: string[];
  /** I ritiri del giorno con le dosi salvate, come nell'anteprima (assente nelle proposte di prima). */
  pickups?: string[];
}

const PLAN_STATE: Record<string, string> = { draft: 'in bozza', in_progress: 'in lavorazione', completed: 'completato', cancelled: 'annullato' };
const doses = (n: number) => `${formatQuantityFull(n)} ${n === 1 ? 'dose' : 'dosi'}`;

export function requestsOf(payload: CheckPayload): SimRequest[] {
  return payload.items.map((i) => ({
    recipeId: i.recipeId,
    pieces: i.requestedPieces,
    batches: i.requestedPieces === null ? i.batchCount : null,
    yieldOverride: i.yieldOverride ?? null,
  }));
}

type Prepared =
  | { kind: 'blocked'; message: string }
  | { kind: 'mode'; question: string; planLines: string }
  | { kind: 'result'; world: SimWorld; fingerprint: string; result: SimResult; existing: ExistingMode | null };

/** Lettura + calcolo, condivisi dall'azione che salva e da quella in sola lettura. */
async function prepare(payload: CheckPayload, ctx: Pick<ActionContext, 'today'>, defaultMode: ExistingMode | null): Promise<Prepared> {
  const day = formatDate(payload.planDate, ctx.today);
  if (payload.planDate < ctx.today) return { kind: 'blocked', message: 'Non simulo un giorno passato: per quello che hai già prodotto scrivimi «ho sfornato …».' };
  const { world, fingerprint } = await production.loadSimulationWorld({ planDate: payload.planDate, recipeIds: payload.items.map((i) => i.recipeId) });
  const existing = payload.existing ?? defaultMode;
  const resolution = resolveLines(world, requestsOf(payload), existing);
  const name = (id: string) => world.recipes.find((r) => r.id === id)?.name ?? 'Ricetta';
  switch (resolution.kind) {
    case 'unknown_recipe': return { kind: 'blocked', message: 'Una delle ricette non è fra quelle della tua pasticceria: riscrivimi la domanda.' };
    case 'missing_yield': return { kind: 'blocked', message: `Non so quante ${pieceName(resolution.recipeName, 2)} escono da una dose: riscrivimi la domanda con la resa o in dosi.` };
    case 'plan_locked':
      return { kind: 'blocked', message: `Il piano di ${day} è ${PLAN_STATE[resolution.plan.status] ?? resolution.plan.status}: la simulazione non lo riscrive.` };
    case 'needs_mode': {
      const planLines = resolution.plan.items.map((i) => `${name(i.recipeId)} ${doses(i.batchCount)}`).join(', ');
      return {
        kind: 'mode', planLines,
        question: `Per ${day} c'è già una bozza: ${planLines}. Le quantità che mi hai detto sostituiscono quelle del piano o si aggiungono?`,
      };
    }
    case 'lines':
      return { kind: 'result', world, fingerprint, result: simulate(world, resolution.lines), existing };
  }
}

/**
 * Le frasi della risposta, uguali in chat e nell'app: la frase che decide, subito sotto ciò che la cambia (piani
 * di prima sullo stesso ingrediente, piani dopo che resterebbero scoperti, lotti scaduti, la parte nota quando una
 * ricetta non ha ingredienti) e il collegamento alla ricetta da completare; poi suggerimento, arrivi e limiti.
 */
export function answerLines(result: SimResult, today: string, pickups: PickupCoverage | null = null): { title: string; lines: string[]; calc: string[] } {
  const dayLabel = (iso: string) => formatDate(iso, today);
  const answer = answerOf(result, dayLabel);
  const complete = answer.complete.map((r) => {
    const link = siteLink(`/recipes/${r.recipeId}/edit`);
    return link ? `Completa la ricetta ${r.recipeName}: ${link}` : `Completa la ricetta ${r.recipeName} dal sito, in Ricette.`;
  });
  return {
    title: answer.headline,
    // Subito dopo la decisione sugli ingredienti: i ritiri del giorno con queste dosi (coperti, mancanti, pezzi per il banco).
    lines: [...answer.first, ...complete, ...(pickups ? simulationPickupLines(pickups, dayLabel) : []), fitText(result, dayLabel), ...incomingText(result, dayLabel), ...limitsText(result, dayLabel)]
      .filter((l): l is string => !!l),
    calc: calcText(result, dayLabel),
  };
}

function view(result: SimResult, today: string): SimulationView {
  const fit = result.fit;
  const options: { label: string; value: string }[] = [];
  if (fit && fit.maxBatches > 0) {
    const said = fit.maxPieces !== null ? `${formatQty(fit.maxPieces)} ${pieceName(fit.recipeName, fit.maxPieces)}` : `${doses(fit.maxBatches)} di ${fit.recipeName.toLowerCase()}`;
    if (said.length <= 20) options.push({ label: said, value: fit.maxPieces !== null ? said : `${fit.maxBatches} dosi di ${fit.recipeName.toLowerCase()}` });
  }
  const example = options[0]?.value ?? (result.lines[0] ? `${result.lines[0].pieces ?? result.lines[0].batches} ${pieceName(result.lines[0].recipeName, 2)}` : '2 crostate');
  const fitLabel = options[0] && `Usa ${options[0].label}`.length <= 20 ? `Usa ${options[0].label}` : null;
  const toCover = shortText(result);
  return {
    verdict: result.verdict,
    // Il conto finisce con ciò che resta da coprire: è la riga accanto a «Salva in bozza».
    calc: [...answerLines(result, today).calc, ...(toCover ? [`${toCover}.`] : [])],
    fixPrompt: `Che quantità cambio? Scrivimi solo quella nuova, ad esempio «${example}»: giorno e altre righe restano come sono.${fit && fit.maxBatches > 0 ? ` ${fitText(result, (iso) => formatDate(iso, today))}` : ''}`,
    fixOptions: options,
    fitLabel,
  };
}


export const planCheck: WriteAction<CheckPayload, CheckResolved> = {
  id: PLAN_CHECK, kind: 'write', domain: 'produzione', roles: WRITERS,
  // updatePlan non registra una chiave e potrebbe sovrascrivere una modifica successiva.
  idempotent: resolved => resolved.mode === 'create',
  effects: 'Simula il piano di un giorno (fabbisogno congiunto delle ricette, saldi registrati, merce in arrivo, limiti). Alla conferma salva il piano in bozza: nessun movimento di magazzino, nessun ordine.',
  service: 'production.loadSimulationWorld + simulate; production.createPlan (requestKey) / production.updatePlan',
  schema: checkSchema,
  async preview(payload, ctx): Promise<PreviewResult<CheckResolved>> {
    const prepared = await prepare(payload, ctx, null);
    if (prepared.kind === 'blocked') return blocked(prepared.message);
    if (prepared.kind === 'mode') {
      return {
        kind: 'choose', question: prepared.question,
        options: [
          { label: 'Sostituiscono', payload: { ...payload, existing: 'replace' } },
          { label: 'Si aggiungono', payload: { ...payload, existing: 'add' } },
        ],
      };
    }
    const { result, world, fingerprint } = prepared;
    const pickups = simulationPickups(world, result);
    const { title, lines } = answerLines(result, ctx.today, pickups);
    const plan = world.plan && world.plan.items.length > 0 ? world.plan : null;
    return {
      kind: 'ready', title, lines,
      confirmLabel: saveLabel(result.verdict),
      resolved: {
        mode: plan ? 'update' : 'create', planId: plan?.id ?? null, planDate: payload.planDate,
        items: result.lines.map((l, i) => ({ recipeId: l.recipeId, batchCount: l.batches, sortOrder: i, notes: plan?.items.find((x) => x.recipeId === l.recipeId)?.notes ?? null })),
        short: result.needs.filter((n) => n.status === 'short').map((n) => `${amountText(n.shortage, n.unit)} di ${n.name.toLowerCase()}`),
        ...(pickups ? { pickups: simulationPickupLines(pickups, (iso) => formatDate(iso, ctx.today)) } : {}),
      },
      // L'impronta dei dati letti: se cambia (saldo, ricette, bozza del giorno, arrivi) la conferma non applica.
      state: { world: fingerprint },
      sim: view(result, ctx.today),
    };
  },
  async apply(resolved, ctx) {
    const plan = resolved.mode === 'create'
      ? await production.createPlan({ planDate: resolved.planDate, notes: '', items: resolved.items, requestKey: ctx.requestKey })
      : await production.updatePlan(resolved.planId!, { items: resolved.items });
    // Esito verificato sul piano riletto dal gestionale.
    const missing = resolved.items.filter((w) => !plan.items.some((i) => i.recipeId === w.recipeId && i.batchCount === w.batchCount));
    if (missing.length > 0) throw new BusinessRuleError('Il piano salvato non corrisponde alla simulazione: controllalo dal sito.');
    const day = formatDate(plan.planDate, ctx.today);
    const link = siteLink(`/production/${plan.id}`);
    const label = /^domani,/u.test(day) ? 'Apri il piano di domani' : /^oggi,/u.test(day) ? 'Apri il piano di oggi' : 'Apri il piano';
    return {
      lines: [
        `Piano di ${day} salvato in bozza:`,
        // Dosi e ciò che ne esce, con pezzi e porzioni distinti: «• Crostata · 3 dosi → 3 crostate (24 porzioni)».
        ...plan.items.map((i) => `• ${i.recipeName} · ${doseOutputText({ recipeName: i.recipeName, batches: i.batchCount, piecesPerBatch: i.piecesPerBatch ?? null, portionsPerBatch: i.basePortions ?? null })}`),
        // L'effetto, detto: il piano è in bozza, magazzino e ordini non cambiano; l'ordine è un passo a parte.
        ...(resolved.short.length > 0
          ? [`Mancano ancora ${resolved.short.join(' e ')}.`]
          : []),
        // Il piano salvato non rende pronte le prenotazioni: lo stato si segna al banco.
        ...(resolved.pickups && resolved.pickups.length > 0
          ? [...resolved.pickups, 'Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.']
          : []),
        link ? `${label}: ${link}` : `${label}: lo trovi in Oggi e in Produzione.`,
      ],
      ...(resolved.short.length > 0 ? { next: { actionId: PLAN_ORDER, payload: planOrderFor(resolved.planDate) } } : {}),
    };
  },
};

const readSchema = checkSchema.extend({
  scenario: z.enum(['simulate', 'cost', 'unit']).optional(), wording: z.string().max(180).optional(),
});

async function scenarioCosts(payload: z.infer<typeof readSchema>): Promise<string[]> {
  const lines: string[] = [];
  let total = 0;
  let complete = true;
  const costs = await Promise.all(payload.items.map(i => reporting.getRecipeCost(i.recipeId)));
  for (const [index, item] of payload.items.entries()) {
    const cost = costs[index];
    if (!cost?.isActive || cost.batchCost === null || cost.costPerPortion === null || !cost.ingredientCount || cost.pricedIngredientCount !== cost.ingredientCount) {
      complete = false;
      lines.push(item.recipeName + ' — costo incompleto. Verifica prezzi e unità nella scheda della ricetta.');
      continue;
    }
    const amount = cost.batchCost * item.batchCount;
    total += amount;
    const slots = { quantita: doses(item.batchCount), ricetta: cost.name, costo: '€' + formatCurrency(amount) };
    lines.push(naturalAnswer(payload.wording, slots) ?? 'Per ' + slots.quantita + ' di ' + slots.ricetta + ' spenderesti ' + slots.costo + ' di ingredienti.');
    if (item.requestedPieces !== null && item.piecesPerBatch) lines.push(item.requestedPieces + ' pezzi richiesti, ' + item.batchCount * item.piecesPerBatch + ' previsti con dosi intere.');
  }
  if (complete && costs.length > 1 && payload.scenario !== 'unit') lines.push('Totale ingredienti €' + formatCurrency(total) + '.');
  lines.push('Prezzi registrati, IVA esclusa. Sono esclusi lavoro, energia e confezioni.');
  return lines;
}

export const simulateRead: ReadAction<z.infer<typeof readSchema>> = {
  id: SIMULATE, kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: simula il piano di un giorno (fabbisogno congiunto, saldi registrati, merce in arrivo, limiti) senza salvarlo.',
  service: 'production.loadSimulationWorld + simulate + reporting.getRecipeCost',
  schema: readSchema,
  async answer(payload, ctx) {
    if (payload.scenario === 'cost' || payload.scenario === 'unit') {
      return ['Simulazione per ' + formatDate(payload.planDate, ctx.today), ...await scenarioCosts(payload)];
    }
    // Sola lettura: con una bozza già presente le quantità si sommano, e lo si dice.
    const prepared = await prepare(payload, ctx, 'add');
    if (prepared.kind === 'blocked') return [prepared.message];
    if (prepared.kind === 'mode') return [prepared.question];
    const { title, lines } = answerLines(prepared.result, ctx.today, simulationPickups(prepared.world, prepared.result));
    const merged = prepared.world.plan && prepared.world.plan.items.length > 0 && payload.existing !== 'replace'
      ? ['Per quel giorno c\'è già una bozza: ho sommato le quantità che mi hai detto alle sue.'] : [];
    if (payload.scenario === 'simulate') {
      const first = payload.items[0];
      const intro = payload.items.length === 1 && naturalAnswer(payload.wording, {
        giorno: formatDate(payload.planDate, ctx.today), ricetta: first.recipeName, quantita: doses(first.batchCount),
      });
      const prices = await scenarioCosts(payload);
      return [intro || 'Simulazione per ' + formatDate(payload.planDate, ctx.today), title + '.', ...merged, ...lines, 'Costo delle sole quantità richieste', ...prices, 'È una simulazione. Piano e magazzino restano invariati.'];
    }
    return [`${title}.`, ...merged, ...lines, 'Il tuo profilo è in sola lettura: posso simulare, il piano lo salva il titolare o chi produce.'];
  },
};
