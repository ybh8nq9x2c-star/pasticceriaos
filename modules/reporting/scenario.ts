// Calcoli puri sul conto gestionale. Importi in centesimi e percentuali in punti base.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { labels } from '@/modules/expenses/model';
import type { PeriodResult } from './economics';

const bp = z.number().int().min(-10_000).max(100_000);
const cents = z.number().int().min(-99_999_999_999).max(99_999_999_999);
const expense = z.enum(['food', 'packaging', 'waste', 'energy', 'utilities']);
const field = expense.or(z.literal('net'));
export type Field = z.infer<typeof field>;
export const fieldName = { ...labels, net: 'Ricavi netti' };

const change = z.object({
  field, amount: z.union([z.object({ bp }).strict(), z.object({ cents }).strict()]),
}).strict();
export type Change = z.infer<typeof change>;
const percentage = z.number().int().nonnegative().max(10_000);

export const economicModel = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('changes'), changes: change.array().min(1).max(6),
    alternatives: z.boolean(), monthlyGoal: cents.optional(),
  }).strict(),
  z.object({mode: z.literal('target'), target: percentage, headroom: expense.optional()}).strict(),
  z.object({mode: z.literal('breakEven'), proportional: expense.array().max(5), gross: z.boolean()}).strict(),
  z.object({mode: z.literal('days')}).strict(),
  z.object({mode: z.literal('duplicateWaste')}).strict(),
]).refine(m => {
  if (m.mode === 'breakEven') return new Set(m.proportional).size === m.proportional.length;
  if (m.mode !== 'changes') return true;
  if (m.alternatives) return m.changes.length === 2 && m.monthlyGoal == null;
  return new Set(m.changes.map(c => c.field)).size === m.changes.length &&
    (m.monthlyGoal === undefined || m.monthlyGoal >= 0);
});
export type EconomicModel = z.infer<typeof economicModel>;

export const productModel = z.object({
  recipeId:z.string().uuid(),
  price:z.union([
    z.object({ addCents:cents }).strict(), z.object({ setCents:cents.positive() }).strict(),
    z.object({ bp }).strict(),
  ]).optional(),
  volumeBp:bp.optional(),
}).strict().refine(m => m.price != null || m.volumeBp != null);
export type ProductModel = z.infer<typeof productModel>;

function checked(n: number) {
  if (!Number.isSafeInteger(n)) throw new BusinessRuleError('L’importo supera la precisione del calcolo.');
  return n;
}

// Moltiplicazione prima della divisione, senza approssimare le soglie intermedie.
export function proportion(a:number, b:number, d:number, rounding:'nearest'|'up' = 'nearest') {
  if (a < 0 || b < 0 || d <= 0) throw new BusinessRuleError('Manca una base positiva per il calcolo.');
  return quotient(BigInt(checked(a)) * BigInt(checked(b)), BigInt(checked(d)), rounding);
}

function quotient(product:bigint, divisor:bigint, rounding:'nearest'|'up') {
  const offset = rounding === 'up' ? divisor - BigInt(1) : divisor / BigInt(2);
  return checked(Number((product + offset) / divisor));
}

export function account(r:PeriodResult) {
  if (r.revenueCents == null || r.resultCents == null)
    throw new BusinessRuleError('Mancano ricavi o costi per ricostruire il risultato.');
  const revenue = checked(r.revenueCents);
  const result = checked(r.resultCents);
  const costs = checked(revenue - result);
  if (revenue < 0 || costs < 0) throw new BusinessRuleError('Controlla i segni dei ricavi e dei costi.');
  const detail = (label:string) => r.expenseDetails.find(row => row.label === label)?.cents;
  const amount = (key:Field) => {
    const n = key === 'net' ? revenue : key === 'food' ? r.foodCents : key === 'energy' ? r.energyCents :
      key === 'waste' ? r.wasteCents : detail(labels[key]);
    if (n == null || n < 0 || (key !== 'net' && n > costs))
      throw new BusinessRuleError('Devo verificare questa voce prima di simulare la variazione. ' + fieldName[key] + '.');
    return checked(n);
  };
  return { revenue, result, costs, amount };
}
type Base = ReturnType<typeof account>;

export function vary(base:Base, changes:Change[]) {
  const effects = changes.map(({field, amount}) => {
    const before = base.amount(field);
    const delta = 'cents' in amount ? amount.cents :
      Math.sign(amount.bp) * proportion(before, Math.abs(amount.bp), 10_000);
    const after = checked(before + delta);
    if (after < 0) throw new BusinessRuleError('La riduzione supera la voce di partenza. ' + fieldName[field] + '.');
    return {field, amount, before, after, delta};
  });
  const revenue = effects.find(e => e.field === 'net')?.after ?? base.revenue;
  const costs = checked(effects.reduce((n, e) => e.field === 'net' ? n : n + e.delta, base.costs));
  if (costs < 0) throw new BusinessRuleError('La riduzione supera i costi del periodo.');
  const result = checked(revenue - costs);
  return {effects, result, revenue, costs, difference: checked(result - base.result)};
}

export function targetMargin(base:Base, targetBp:number) {
  if (!base.revenue) throw new BusinessRuleError('Con ricavi nulli il margine percentuale non è definito.');
  const required = proportion(base.revenue, targetBp, 10_000, 'up');
  const difference = checked(required - base.result);
  return { required, saving: Math.max(0, difference), room: Math.max(0, -difference) };
}

export function breakEven(base:Base, proportional:Field[], grossCents:number|null) {
  const variable = checked(proportional.reduce((n, k) => n + base.amount(k), 0));
  const fixed = checked(base.costs - variable);
  const contribution = base.revenue - variable;
  if (fixed < 0 || contribution <= 0) throw new BusinessRuleError(
    'Per stimare il pareggio servono costi fissi non negativi e ricavi superiori ai costi proporzionali.');
  const revenue = proportion(fixed, base.revenue, contribution, 'up');
  const gross = grossCents == null ? null : proportion(fixed, grossCents, contribution, 'up');
  return {variable, fixed, revenue, gross, difference: revenue - base.revenue};
}

// Il prezzo medio ponderato viene conservato come frazione fino all’ultimo passaggio.
// Il volume è arrotondato all'intero più vicino prima di calcolare il nuovo lordo.
export function varyProduct(gross:number, quantity:number, model:ProductModel) {
  if (quantity <= 0 || gross < 0) throw new BusinessRuleError('Servono vendite in pezzi con importi verificabili.');
  const pieces = proportion(quantity, 10_000 + (model.volumeBp ?? 0), 10_000);
  const p = model.price;
  const current = BigInt(checked(gross));
  const count = BigInt(checked(quantity));
  const scaled = p && 'bp' in p;
  const numerator = !p ? current : 'addCents' in p ? current + BigInt(p.addCents) * count :
    'setCents' in p ? BigInt(p.setCents) * count : current * BigInt(10_000 + p.bp);
  const denominator = count * BigInt(scaled ? 10_000 : 1);
  if (numerator < 0) throw new BusinessRuleError('La riduzione supera il prezzo medio del periodo.');
  const simulated = quotient(numerator * BigInt(pieces), denominator, 'nearest');
  return {
    pieces, simulated, difference: simulated - gross, average: Number(numerator) / Number(denominator),
    minimum: numerator > 0 ? quotient(current * denominator, numerator, 'up') : null,
  };
}
