// «Riesco a consegnare le brioche per le 7:30?» — forno e tempi a ritroso dal ritiro (punto 5 del turno).
//
// UNA consultazione (`production.oven_check`), una ricetta e un forno: i dati espliciti del laboratorio
// (production.loadOvenWorld, migration 099), il calcolo puro (modules/production/oven-schedule.ts) e, su una
// riga a parte, la copertura degli ingredienti della simulazione (simulation.ts). Nessuna scrittura: il forno
// non si prenota, al cliente non si promette nulla, le occupazioni restano quelle che erano.
// Un dato mancante si chiede con una domanda aperta (`oven_value`): la risposta vale SOLO per questa
// simulazione. Salvarlo per i lavori futuri è un'altra azione (`production.oven_profile_save`), con anteprima e
// conferma sue, per il titolare e chi produce.
import { doses } from '@/modules/production/doses';
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import * as production from '@/modules/production/service';
import { answerOf, pieceName, resolveLines, simulate } from '@/modules/production/simulation';
import {
  OVEN_FIELDS, givenText, minutesText, missingOvenFields, ovenAnswerLines, ovenQuestionText, romeInstant, scheduleOven,
  type OvenField, type OvenProcess, type OvenResource,
} from '@/modules/production/oven-schedule';
import { formatDate, ofDate } from '../language';
import { READERS, WRITERS, blocked, type ActionContext, type ReadAction, type ReadAnswer, type WriteAction } from '../contract';

export const OVEN_CHECK = 'production.oven_check';
export const OVEN_SAVE = 'production.oven_profile_save';

const ovenValues = z.object({
  piecesPerLoad: z.number().int().min(1).max(100_000),
  prepMinutes: z.number().int().min(0).max(2880),
  restMinutes: z.number().int().min(0).max(4320),
  bakeMinutes: z.number().int().min(1).max(1440),
  capacityLoads: z.number().int().min(1).max(50),
}).partial().strict();
export type OvenGiven = z.infer<typeof ovenValues>;

export const ovenCheckSchema = z.object({
  /** null = la sola ricetta del piano di quel giorno. */
  recipeId: z.string().uuid().nullable(),
  /** null = oggi se l'ora non è ancora passata, altrimenti domani (ora di Roma). */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  pieces: z.number().int().positive().max(100_000).nullable(),
  batches: doses.max(999).nullable().optional(),
  /** Solo se è già aperta la domanda sul nome si prosegue nel medesimo chiarimento. */
  fromClarification: z.literal(true).optional(),
  /** Dati detti in chat SOLO per questa simulazione: il profilo della ricetta non cambia. */
  given: ovenValues.optional(),
  startNow: z.boolean().optional(),
}).strict();
export type OvenCheckPayload = z.infer<typeof ovenCheckSchema>;

const DAY_MS = 86_400_000;
const nextDay = (iso: string) => new Date(Date.parse(`${iso}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

export const ovenAvailability: ReadAction<{ date: string }> = {
  id: 'production.oven_availability', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Legge le occupazioni dichiarate per ogni forno del laboratorio.',
  service: 'production.ovenOccupations',
  schema: z.object({ date: z.string().date() }).strict(),
  async answer({ date }, ctx) {
    const from = romeInstant(date, '00:00');
    const until = romeInstant(nextDay(date), '00:00');
    const ovens = await production.ovenOccupations({ from: from.toISOString(), until: until.toISOString() });
    const day = formatDate(date, ctx.today);
    if (!ovens.length) return ['Non ci sono forni registrati. Disponibilità per ' + day + ' non dichiarata.'];
    const clock = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
    return ['Occupazioni dei forni per ' + day, ...ovens.flatMap(oven => {
      if (!oven.occupations.length) return [oven.name + ' · disponibilità non dichiarata.'];
      return [oven.name, ...oven.occupations.map(slot => {
        const start = new Date(slot.start);
        const end = new Date(slot.end);
        return '• ' + (start <= from ? '00:00' : clock.format(start)) + '–' + (end >= until ? '24:00' : clock.format(end))
          + (slot.label ? ' · ' + slot.label : '');
      })];
    }), 'Gli orari senza occupazioni registrate restano da verificare.'];
  },
};
/**
 * Occupazioni lette: la settimana prima del ritiro (riposi lunghi compresi) e quella dopo, perché la prima
 * alternativa («iniziando adesso») si piazza in avanti e può andare oltre l'ora chiesta.
 */
const WINDOW_MS = 7 * DAY_MS;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** La riga degli ingredienti: la simulazione del giorno con questa ricetta alla quantità chiesta. Il forno non c'entra. */
async function ingredientsLine(date: string, recipeId: string, recipeName: string, pieces: number, ctx: ActionContext, batches?: number | null): Promise<string> {
  const { world } = await production.loadSimulationWorld({ planDate: date, recipeIds: [recipeId] });
  const resolution = resolveLines(world, [batches && !Number.isInteger(batches)
    ? { recipeId, pieces: null, batches }
    : { recipeId, pieces, batches: null }], 'replace');
  switch (resolution.kind) {
    case 'lines': {
      const { headline, first } = answerOf(simulate(world, resolution.lines), (iso) => formatDate(iso, ctx.today));
      return [`${lowerFirst(headline)}.`, ...first].join(' ');
    }
    case 'plan_locked': return 'il piano di quel giorno è già in lavorazione: la copertura la trovi nel piano.';
    case 'missing_yield': return `non so quante ${pieceName(recipeName, 2)} escono da una dose: per questo conto chiedimelo in dosi.`;
    default: return 'non riesco a fare il conto con i dati di adesso.';
  }
}

export const ovenCheckRead: ReadAction<OvenCheckPayload> = {
  id: OVEN_CHECK, kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: a ritroso dal ritiro calcola infornate, orario limite di avvio, sovrapposizioni con le occupazioni del forno e prima alternativa; la copertura degli ingredienti su una riga a parte. Non prenota il forno e non promette la consegna. Un dato del forno mancante si chiede e vale solo per questa simulazione.',
  service: 'production.loadOvenWorld + scheduleOven; production.loadSimulationWorld + simulate',
  schema: ovenCheckSchema,
  async answer(payload, ctx): Promise<string[] | ReadAnswer> {
    const clock = payload.time.replace(/^0(?=\d)/u, '');
    const date = payload.date ?? (romeInstant(ctx.today, payload.time).getTime() > ctx.now.getTime() ? ctx.today : nextDay(ctx.today));
    const target = romeInstant(date, payload.time);
    if (target.getTime() <= ctx.now.getTime()) {
      return [`Le ${clock} ${ofDate(date, ctx.today)} sono già passate: chiedimi per un altro giorno, ad esempio «Riesco a consegnare le brioche di domani per le ${clock}?».`];
    }

    // La ricetta: detta, oppure la sola del piano di quel giorno (una famiglia alla volta).
    const plan = await production.getPlanForDate(date);
    const planItems = (plan?.items ?? []).filter((i) => i.recipeId && plan?.status !== 'cancelled');
    let recipeId = payload.recipeId;
    if (!recipeId) {
      const ids = [...new Set(planItems.map((i) => i.recipeId as string))];
      if (ids.length !== 1) {
        return [`Per quale prodotto? Scrivimi ad esempio «Riesco a consegnare le brioche per le ${clock}?»${ids.length > 1 ? ': nel piano ci sono più ricette e il forno lo calcolo per una alla volta' : ''}.`];
      }
      recipeId = ids[0];
    }
    const recipe = ctx.catalog.recipes.find((r) => r.id === recipeId);
    if (!recipe) return ['Questa ricetta non è fra quelle della tua pasticceria: riscrivimi la domanda.'];

    // Quanti pezzi: detti (in pezzi o in dosi), altrimenti il piano del giorno. La risposta dice la fonte.
    const planned = planItems.filter((i) => i.recipeId === recipeId).reduce((n, i) => n + i.batchCount, 0);
    const perBatch = recipe.piecesPerBatch;
    let pieces = payload.pieces;
    let source: { kind: 'asked' } | { kind: 'plan'; batches: number } = { kind: 'asked' };
    if (pieces === null && payload.batches && perBatch) pieces = payload.batches * perBatch;
    if (pieces === null && !payload.batches && planned > 0 && perBatch) { pieces = planned * perBatch; source = { kind: 'plan', batches: planned }; }
    if (pieces === null || !Number.isInteger(pieces)) {
      const question = (pieces === null ? '' : 'La resa prevista comprende una frazione di pezzo. ')
        + recipe.name + ' per ' + formatDate(date, ctx.today) + ' alle ' + clock + '. Quanti pezzi devono essere pronti?';
      if (!payload.fromClarification) return [question, 'Indica il numero nella domanda, ad esempio «Riesco a consegnare 60 '
        + pieceName(recipe.name, 60) + ' per le ' + clock + '?».'];
      return {
        lines: [question],
        offers: [],
        ask: { field: 'workshop_oven', frame: { kind: 'oven', asking: 'pieces', recipeId, date, time: payload.time } },
      };
    }

    // I dati del laboratorio, con sopra quelli detti ora (solo per questa simulazione).
    const given: OvenGiven = payload.given ?? {};
    const world = await production.loadOvenWorld({
      recipeId, from: new Date(Math.min(target.getTime() - WINDOW_MS, ctx.now.getTime())).toISOString(), until: new Date(target.getTime() + WINDOW_MS).toISOString(),
    });
    const process: OvenProcess = {
      piecesPerLoad: given.piecesPerLoad ?? world.process.piecesPerLoad,
      prepMinutes: given.prepMinutes ?? world.process.prepMinutes,
      restMinutes: given.restMinutes ?? world.process.restMinutes,
      bakeMinutes: given.bakeMinutes ?? world.process.bakeMinutes,
    };
    const oven: OvenResource | null = given.capacityLoads !== undefined
      ? { name: world.oven?.name ?? 'Forno', capacityLoads: given.capacityLoads } : world.oven;
    const missing = missingOvenFields(process, oven);
    if (missing.length > 0) {
      return {
        lines: [ovenQuestionText(missing[0], recipe.name)],
        offers: [],
        ask: {
          field: 'oven_value',
          frame: { kind: 'oven', recipeId, date, time: payload.time, pieces: payload.pieces, batches: payload.batches ?? null, given, asking: missing[0] },
        },
      };
    }

    const schedule = scheduleOven({ target, pieces, process, oven, occupations: world.occupations, now: ctx.now, startNow: payload.startNow });
    if (schedule.kind !== 'schedule') return ['Mi manca ancora un dato del forno: riscrivimi la domanda.'];
    const ingredients = await ingredientsLine(date, recipeId, recipe.name, pieces, ctx, source.kind === 'plan' ? planned : payload.batches);
    const lines = ovenAnswerLines({
      recipeName: recipe.name, pieces, source, target, schedule,
      process: { prepMinutes: process.prepMinutes!, restMinutes: process.restMinutes!, bakeMinutes: process.bakeMinutes! },
      ingredients, given, ofDay: (iso) => ofDate(iso, ctx.today),
    });
    if (!OVEN_FIELDS.some((f) => given[f] !== undefined)) return lines;
    // Il salvataggio per i lavori futuri è un gesto a parte, con la sua anteprima: qui solo il pulsante.
    return { lines, offers: [{ label: 'Salva per il futuro', actionId: OVEN_SAVE, payload: { recipeId, values: given } }] };
  },
};

// ── Salvare per i lavori futuri ──────────────────────────────────────────────

export const ovenSaveSchema = z.object({
  recipeId: z.string().uuid(),
  values: ovenValues.refine((v) => Object.keys(v).length > 0, 'Nessun dato del forno da salvare.'),
}).strict();
export type OvenSavePayload = z.infer<typeof ovenSaveSchema>;
interface OvenSaveResolved { recipeId: string; recipeName: string; values: OvenGiven }

const currentText = (field: OvenField, value: number | null) => (value === null ? 'non dichiarato' : field === 'capacityLoads'
  ? `${value} insieme` : field === 'piecesPerLoad' ? `${value} pezzi` : minutesText(value));

export const ovenSave: WriteAction<OvenSavePayload, OvenSaveResolved> = {
  id: OVEN_SAVE, kind: 'write', domain: 'produzione', roles: WRITERS,
  // Stessi valori, stesso stato (save_oven_profile scrive solo le chiavi presenti): ripetere non cambia nulla.
  idempotent: true,
  effects: 'Salva per i lavori futuri i dati del forno detti in chat per una ricetta (pezzi per infornata, infornate insieme, minuti di preparazione, riposo, cottura). Non prenota il forno, non cambia piani né prenotazioni.',
  service: 'production.saveOvenProfile (save_oven_profile)',
  schema: ovenSaveSchema,
  async preview(payload, ctx) {
    const recipe = ctx.catalog.recipes.find((r) => r.id === payload.recipeId);
    if (!recipe) return blocked('Questa ricetta non è più fra quelle della tua pasticceria.');
    const now = ctx.now.toISOString();
    const world = await production.loadOvenWorld({ recipeId: payload.recipeId, from: now, until: now });
    const before: Record<OvenField, number | null> = { ...world.process, capacityLoads: world.oven?.capacityLoads ?? null };
    const fields = OVEN_FIELDS.filter((f) => payload.values[f] !== undefined);
    return {
      kind: 'ready',
      title: `Salvo per ${recipe.name}, per i prossimi lavori`,
      lines: [
        ...fields.map((f) => `• ${givenText(f, payload.values[f]!)} (finora: ${currentText(f, before[f])})`),
        'Vale per le prossime domande sul forno. Non prenoto il forno e non cambio piani né prenotazioni.',
      ],
      confirmLabel: 'Salva',
      resolved: { recipeId: payload.recipeId, recipeName: recipe.name, values: payload.values },
      // Se nel frattempo qualcuno cambia i dati del forno, la conferma non applica.
      state: { oven: world.fingerprint },
    };
  },
  async apply(resolved) {
    const saved = await production.saveOvenProfile({ recipeId: resolved.recipeId, values: resolved.values });
    const fields = OVEN_FIELDS.filter((f) => resolved.values[f] !== undefined);
    // Esito verificato sui valori riletti dal gestionale.
    if (fields.some((f) => saved[f] !== resolved.values[f])) throw new BusinessRuleError('Il salvataggio non corrisponde ai dati detti: controlla i dati del forno.');
    return {
      lines: [
        `Salvato per ${resolved.recipeName}: ${fields.map((f) => givenText(f, resolved.values[f]!)).join(', ')}.`,
        'Dalla prossima domanda sul forno lo uso senza chiedertelo.',
      ],
    };
  },
};
