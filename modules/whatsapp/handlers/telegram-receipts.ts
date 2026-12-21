import { z } from 'zod';
import { businessDayOf } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';
import { getReceiptFacts, productStats, type ReceiptFact, type ReceiptFacts } from '@/modules/sales/receipt-facts';
import { READERS, type ReadAction } from '../contract';
import { periodSchema } from '../query-model';
import { span } from './telegram-report';

const range = { from: z.string().date(), to: z.string().date() };
const recipes = z.array(z.string().uuid()).max(8);
const request = z.discriminatedUnion('view', [
  z.object({ ...range, view: z.literal('payments') }).strict(),
  z.object({ ...range, view: z.literal('hours') }).strict(),
  z.object({ ...range, view: z.literal('threshold'), operator: z.enum(['gt', 'gte', 'lt', 'lte']),
    cents: z.number().int().min(0).max(9999999999) }).strict(),
  z.object({ ...range, view: z.literal('products'), recipeIds: recipes.min(1) }).strict(),
  z.object({ ...range, view: z.literal('together'), recipeIds: recipes.min(2) }).strict(),
  z.object({ ...range, view: z.literal('debut'), recipeIds: recipes.length(1) }).strict(),
]).refine(q => periodSchema.safeParse({ from: q.from, to: q.to }).success &&
  (!('recipeIds' in q) || new Set(q.recipeIds).size === q.recipeIds.length));
type Request = z.infer<typeof request>;
type AmountFilter = Extract<Request, { view: 'threshold' }>;
const missing = 'non calcolabile';
const ticketCount = (n: number) => n + (n === 1 ? ' scontrino' : ' scontrini');
const euro = (n: number | null) => n == null ? missing : formatCurrency(n / 100) + ' €';
const share = (n: number | null, base: number | null) => n == null || !base ? missing :
  (n * 100 / base).toLocaleString('it-IT', { maximumFractionDigits: 2 }) + '%';
const gross = (rows: ReceiptFact[]) => rows.some(r => r.totalAmount == null) ? null :
  rows.reduce((n, r) => n + Math.round(r.totalAmount! * 100), 0);
const missingAmount = 'Mancano alcuni importi. Non posso confrontare tutti i valori.';

function payments(rows: ReceiptFact[]) {
  const total = gross(rows);
  const groups = [...new Set(rows.map(r => r.method))].map(method => {
    const group = rows.filter(r => r.method === method);
    const cents = gross(group);
    return { method, count: group.length, cents, mean: cents == null ? null : cents / group.length };
  });
  const result = ['Metodo indicato nelle note di vendita. Queste annotazioni non dimostrano gli accrediti bancari.'];
  if (!groups.some(g => g.method)) return [...result, 'Nessun metodo identificabile sulle vendite registrate.'];
  const sorted = groups.sort((a, b) => (b.mean ?? -1) - (a.mean ?? -1));
  for (const { method, count, cents, mean } of sorted)
    result.push((method ?? 'Metodo assente o ambiguo') + ' · media ' + euro(mean) +
      ' · ' + ticketCount(count) + ' (' + share(count, rows.length) + ') · ' + euro(cents) + ' (' + share(cents, total) + ' del valore)');
  result.push('Le percentuali si riferiscono a tutti gli scontrini validi del periodo.');
  if (total == null) result.push(missingAmount);
  return result;
}

function amountFilter(rows: ReceiptFact[], q: AmountFilter) {
  const total = gross(rows);
  if (total == null) return [missingAmount, 'Non posso applicare la soglia all’intero periodo.'];
  const filtered = rows.filter(r => {
    const value = Math.round(r.totalAmount! * 100);
    return { gt: value > q.cents, gte: value >= q.cents, lt: value < q.cents, lte: value <= q.cents }[q.operator];
  });
  const op = { gt: 'oltre', gte: 'da almeno', lt: 'sotto', lte: 'fino a' }[q.operator];
  const value = gross(filtered);
  return ['Scontrini ' + op + ' ' + euro(q.cents) + ' · ' + filtered.length + ' su ' + rows.length +
    ' · ' + euro(value) + ' · quota sul lordo di ' + euro(total) + ' · ' + share(value, total)];
}

const hour = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' });
function peakHours(rows: ReceiptFact[]) {
  const grouped = new Map<string, ReceiptFact[]>();
  for (const row of rows) {
    const key = hour.format(new Date(row.soldAt));
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  const hours = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([h, group]) => ({ h, n: group.length, cents: gross(group) }));
  const leaders = (metric: 'n' | 'cents') => {
    const max = Math.max(...hours.map(h => h[metric] ?? -1));
    return hours.filter(h => h[metric] === max)
      .map(h => h.h + ':00 · ' + h.n + ' scontrini · ' + euro(h.cents)).join(' / ');
  };
  return ['Ore intere, ora italiana.', 'Massimo per numero · ' + leaders('n'),
    gross(rows) === null ? missingAmount : 'Massimo per valore · ' + leaders('cents')];
}

function productLines(rows: ReceiptFact[], ids: string[], name: (id: string) => string) {
  const ranked: { name: string; unit: string; quantity: number; cents: number; price: number }[] = [];
  const result = ['Valori effettivi delle righe, compresi eventuali sconti. Prezzo medio ponderato per quantità.'];
  for (const id of ids) {
    const stats = productStats(rows, id);
    if (!stats.length) result.push(name(id) + ' · nessuna vendita collegata negli scontrini ricevuti.');
    for (const { unit, quantity, grossCents } of stats) {
      const price = quantity && grossCents != null && unit !== 'unità da verificare' ? grossCents / quantity : null;
      result.push(name(id) + ' · ' + formatQuantityFull(quantity) + ' ' + unit + ' · ' + euro(grossCents) + ' · media ' + euro(price));
      if (stats.length === 1 && price != null && grossCents != null)
        ranked.push({ name: name(id), unit, quantity, cents: grossCents, price });
    }
  }
  if (ids.length > 1) {
    if (ranked.length !== ids.length || new Set(ranked.map(r => r.unit)).size !== 1)
      result.push('Per la classifica servono importi completi e una stessa unità verificata per tutti i prodotti.');
    else {
      const best = (key: 'quantity' | 'cents' | 'price') => {
        const max = Math.max(...ranked.map(r => r[key]));
        return ranked.filter(r => r[key] === max).map(r => r.name).join(', ');
      };
      result.push('Primi per quantità · ' + best('quantity') + '. Per valore · ' + best('cents') + '. Per prezzo medio · ' + best('price') + '.');
    }
  }
  return result;
}

function productPair(rows: ReceiptFact[], ids: string[], name: (id: string) => string) {
  const base = rows.filter(t => t.lines.some(l => l.recipeId === ids[0]));
  const count = base.filter(t => ids.every(id => t.lines.some(l => l.recipeId === id))).length;
  return base.length ? ['Scontrini con ' + name(ids[0]) + ' e anche ' + ids.slice(1).map(name).join(', ') +
    ' · ' + count + ' su ' + base.length + ' con ' + name(ids[0]) + ' · ' + share(count, base.length)] :
    ['Non trovo scontrini con ' + name(ids[0]) + '. Percentuale non calcolabile.'];
}

function firstMonth(facts: ReceiptFacts, id: string, name: string) {
  const matching = facts.tickets.filter(t => t.lines.some(l => l.recipeId === id));
  if (!matching.length) return ['Nessuna vendita collegata a ' + name + ' nel periodo.'];
  const date = businessDayOf(matching.reduce((a, b) => Date.parse(a.soldAt) < Date.parse(b.soldAt) ? a : b).soldAt);
  const month = date.slice(0, 7);
  const items = facts.tickets.filter(t => businessDayOf(t.soldAt).startsWith(month));
  const stats = productStats(items, id);
  const base = facts.monthlyGross ? facts.monthlyGross[month] : gross(items);
  const subtotal = stats.some(s => s.grossCents == null) ? null : stats.reduce((sum, s) => sum + s.grossCents!, 0);
  return [name + ' · prima vendita nel periodo il ' + date.split('-').reverse().join('/'),
    month + ' nei giorni richiesti · ' + stats.map(s => formatQuantityFull(s.quantity) + ' ' + s.unit).join(', ') +
    ' · ' + euro(subtotal) + ' · quota sul lordo di ' + euro(base) + ' · ' + share(subtotal, base)];
}

const receiptRead: ReadAction<Request> = {
  id: 'analytics.telegram_receipts', kind: 'read', domain: 'banco', roles: READERS, schema: request,
  service: 'sales.getReceiptFacts',
  effects: 'Analizza gli scontrini validi e le righe per ricetta. Le note di pagamento restano fuori dalla risposta.',
  async answer(q, ctx) {
    const ids = 'recipeIds' in q ? q.recipeIds : undefined;
    const product = (id: string) => ctx.catalog.recipes.find(r => r.id === id && !r.preparation);
    if (q.to > ctx.today || ids?.some(id => !product(id)))
      throw new BusinessRuleError('Verifica il periodo e i prodotti finiti della pasticceria.');
    const name = (id: string) => product(id)!.name;
    const facts = await getReceiptFacts(q.from, q.to, q.view, ids);
    const rows = facts.tickets;
    function lines(): string[] {
      if (!rows.length && !ids) return ['Nessuno scontrino valido registrato.'];
      switch (q.view) {
        case 'payments': return payments(rows);
        case 'hours': return peakHours(rows);
        case 'threshold': return amountFilter(rows, q);
        case 'products': return productLines(rows, q.recipeIds, name);
        case 'together': return productPair(rows, q.recipeIds, name);
        case 'debut': return firstMonth(facts, q.recipeIds[0], name(q.recipeIds[0]));
      }
    }
    return ['Scontrini registrati, annulli esclusi · ' + span(q), ...lines(), ...facts.caveats];
  },
};

export const receiptReads = [receiptRead];
