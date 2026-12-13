// Le ipotesi sono letture anche quando il modello non risponde. La scelta e la resa
// conservano il quadro originale, senza ricostruire un comando dal testo della chat.
import { z } from 'zod';
import { buildFrame, type Catalog, type Frame, type RecipeRef } from './frames';
import type { Outcome } from './interpret';
import { buildVocabulary, findDates, findQuantities, fold, formatDate, tokenize } from './language';
import { findMentions } from './resolve';

export type Scenario = Extract<Frame, { kind: 'check' }> & { simulationOnly: true };
export function scenarioFrame(frame?: Frame | null): frame is Scenario {
  return frame?.kind === 'check' && frame.simulationOnly === true;
}

const saved = z.object({
  userId: z.string().uuid(), organizationId: z.string().uuid(), date: z.string().date(),
  items: z.array(z.object({ recipeId: z.string().uuid(), amount: z.number().positive().max(1e6).multipleOf(0.0001),
    unit: z.enum(['pieces', 'batches', 'portions']) }).refine(i => i.unit === 'batches' || Number.isInteger(i.amount))).min(1).max(5),
  yields: z.record(z.string().uuid(), z.number().int().positive().max(100000)).optional(),
});
export function restoreScenario(raw: unknown, user: string, org: string, catalog: Catalog, today: string): Scenario | null {
  const parsed = saved.safeParse(raw);
  if (!parsed.success) return null;
  const { userId, organizationId, date, items, yields } = parsed.data;
  if (userId !== user || organizationId !== org || date < today ||
      !items.every(i => catalog.recipes.some(r => r.id === i.recipeId))) return null;
  return { kind: 'check', simulationOnly: true, date, items, yields };
}
export function describeScenario(frame: Scenario, catalog: Catalog, today: string) {
  const items = frame.items.map(i => {
    const name = catalog.recipes.find(r => r.id === i.recipeId)?.name;
    return name && name.length <= 120 ? name + ' (' + i.amount + ' ' + (i.unit === 'batches' ? 'dosi' : i.unit === 'portions' ? 'porzioni' : 'pezzi') + ')' : '';
  });
  return 'Simulazione per ' + formatDate(frame.date, today) + ' — ' + items.filter(Boolean).join(', ');
}

// Si toglie la numerazione solo da una domanda ipotetica, mai da un comando citato.
const plain = (s: string) => fold(s).replace(/^(?:\d{1,2}[.)]\s*)?[«“"]?\s*/u, '').replace(/[»”"]$/u, '');
export const addition = (s: string) => /^(?:(?:e |ma )?se (?:ne )?(?:aggiung\w*|facess\w*|faccio|facciamo|producess\w*|produco|preparassi|preparassimo)|simula(?:mi)?)\b/u.test(plain(s));
export const costFollowUp = (s: string) => /^(?:e )?(?:quanto (?:mi |ci )?cost\w*(?: (?:farl[aeoi]|produr[rl][aeoi]|in tutto|in totale|di ingredienti))?|(?:il )?costo(?: totale)?|quanto (?:mi |ci )?verrebbe a costare)[?!. ]*$/u.test(plain(s));

export function scenarioRequest(body: string, catalog: Catalog, today: string, day: string | null, previous: Scenario | null): Outcome {
  const tokens = tokenize(plain(body), buildVocabulary(catalog.recipes.map(r => r.name)));
  const dates = findDates(tokens, today);
  const skip = new Set<number>();
  const mark = (s: { start: number; end: number }) => { for (let i = s.start; i < s.end; i++) skip.add(i); };
  dates.forEach(mark);
  const { mentions, ambiguous } = findMentions(tokens, catalog.recipes, skip);
  [...mentions, ...ambiguous].forEach(mark);
  const quantities = findQuantities(tokens, skip);
  const ask = (said: string): Outcome => ({ type: 'unknown', explained: true, said });
  const date = dates[0]?.iso ?? previous?.date ?? day ?? today;
  if (dates.length > 1 || date < today) return ask('Per quale giorno vuoi simulare la produzione? Indica giorno, quantità e ricetta.');
  if (mentions.some(m => m.qualifier) || ambiguous.length > 1 || (ambiguous.length && mentions.length) ||
      quantities.length !== Math.max(1, mentions.length) || quantities.length > 5 || /\b(?:tranne|senza|oppure|anzi|non)\b/u.test(plain(body))) {
    return ask('Per la simulazione indicami una quantità per ogni ricetta, ad esempio «simula domani 20 brioche».');
  }
  const items = quantities.map(q => ({
    amount: q.amount, unit: q.unit?.kind === 'batch' ? 'batches' as const : q.unit?.kind === 'portion' ? 'portions' as const : 'pieces' as const,
  }));
  if (quantities.some(q => q.unitHole || (q.unit?.kind === 'batch' ? q.amount !== Number(q.amount.toFixed(4)) : !Number.isInteger(q.amount)) || q.amount <= 0 || q.amount > 1e6 ||
      (q.unit && !['batch','portion'].includes(q.unit.kind) && q.unit.unit !== 'pz'))) return ask('Indica le dosi o il numero intero di pezzi o porzioni per la simulazione.');
  const make = (refs: RecipeRef[]): Scenario => ({ kind: 'check', simulationOnly: true, date,
    items: refs.map((r,i) => ({ recipeId: r.id, ...items[i] })) });
  if (ambiguous.length) {
    if (ambiguous[0].candidates.length > 3) return ask('Ci sono diverse ricette. Scrivi il nome completo nella simulazione.');
    return { type: 'choice', question: 'Per ' + formatDate(date, today) + ', quale ricetta intendi?', notes: [],
      options: ambiguous[0].candidates.map(r => ({ label: r.name, frame: make([r]) })) };
  }
  if (!mentions.length && previous?.items.length === 1 && /\bne\b/u.test(plain(body))) {
    const original = previous.items[0];
    const next = items[0];
    const unit = quantities[0].unit ? next.unit : original.unit;
    const delta = /\b(?:aggiung\w*|in piu)\b/u.test(plain(body));
    if (delta && unit !== original.unit) return ask('Per sommarle, dimmi la nuova quantità totale e la sua unità.');
    const amount = next.amount + (delta ? original.amount ?? 0 : 0);
    return buildFrame({ ...previous, date, items: [{ recipeId: original.recipeId, amount, unit }] }, catalog, []);
  }
  if (!mentions.length) return ask('Quale ricetta vuoi simulare? Scrivi anche la quantità e il giorno.');
  if (new Set(mentions.map(m => m.ref.id)).size !== mentions.length || mentions.some((m,i) =>
    i > 0 && Math.max(mentions[i-1].end, quantities[i-1].end) > Math.min(m.start, quantities[i].start))) {
    return ask('Indica una sola quantità accanto a ogni ricetta.');
  }
  return buildFrame(make(mentions.map(m => m.ref)), catalog, []);
}

// La frase del modello è un formato, mai una fonte di dati. La grammatica esclude
// importi, istruzioni, negazioni, markup e promesse di esecuzione.
export function naturalAnswer(pattern: string | undefined, slots: Record<string, string>): string | null {
  if (!pattern || pattern.length > 180) return null;
  const cost = /^(?:Per|Con) \{quantita\} di \{ricetta\}(?:,)? (?:spenderesti|il costo (?:sarebbe|è) di) \{costo\} (?:di|per gli) ingredienti\.$/u;
  const simulation = /^(?:Per \{giorno\} ho simulato|Ho simulato per \{giorno\}) \{quantita\} di \{ricetta\}\.$/u;
  const data = /^(?:(?:Ecco (?:cosa risulta|i dati richiesti|cosa ho trovato)|Ho controllato)\.\s)?\{dati\}$/u;
  if (![cost, simulation, data].some(re => re.test(pattern))) return null;
  if (Array.from(pattern.matchAll(/\{(\w+)\}/gu)).some(m => !slots[m[1]])) return null;
  return pattern.replace(/\{(\w+)\}/gu, (_, name: string) => slots[name]);
}
