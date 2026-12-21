import { z } from 'zod';
import { addDays, romeLocalInstant } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { getProductsByRecipeIds, getSalesDaily } from './analytics';
import { summarizePeriod } from './coverage';
import { readTicketLines, readTickets } from './receipt-repository';

export type PaymentMethod = 'carta' | 'contanti' | 'buono' | 'bonifico' | 'assegno';
export interface ReceiptFact {
  id: string;
  soldAt: string;
  totalAmount: number | null;
  method: PaymentMethod | null;
  lines: {
    recipeId: string;
    quantity: number;
    unit: string;
    unitPrice: number | null;
    lineAmount: number | null;
  }[];
}
export interface ReceiptFacts {
  tickets: ReceiptFact[];
  caveats: string[];
  monthlyGross?: Record<string, number | null>;
}

const viewSchema = z.enum(['payments', 'hours', 'threshold', 'products', 'together', 'debut']);
const request = z.object({
  from: z.string().date(), to: z.string().date(), view: viewSchema,
  recipeIds: z.array(z.string().uuid()).max(8).optional(),
}).strict().refine(({ from, to, view, recipeIds }) => {
  const count = recipeIds?.length ?? 0;
  if (to < from || to > addDays(from, 365) || new Set(recipeIds).size !== count) return false;
  return view === 'debut' ? count === 1 : view === 'together' ? count >= 2 : view === 'products' ? count > 0 : !count;
});

// Solo un'etichetta intera o un campo esplicito. Non esporre note, clienti o riferimenti POS.
export function paymentMethod(note: string | null): PaymentMethod | null {
  if (!note) return null;
  // Un codice di importazione seguito da un solo campo separato dal punto medio.
  // Non cercare nomi di metodi dentro testo libero.
  const fields = note.toLowerCase().replace(/^[a-z]{2,12}-\d{1,12}\s*·\s*/u,'').split(/[;|\n]/u).map(x => x.trim());
  const tag = /^(?:metodo(?: di)? pagamento|modalit[àa] di pagamento|pagamento|metodo|payment(?:_method)?)\s*[:=]\s*/u;
  const labeled = fields.filter(x => tag.test(x));
  if (labeled.length > 1 || (fields.length > 1 && !labeled.length)) return null;
  const value = (labeled[0] ?? fields[0]).replace(tag, '').trim();
  if (fields.some(x => !tag.test(x) && x !== value && /\b(?:cart[ae]|bancomat|contant[ie]|buon[oi]|bonific[oi]|assegn[oi]|mist[oa]|cash|card|voucher)\b/u.test(x)))
    return null;
  if (/^(?:carta(?: di (?:credito|debito))?|bancomat|card)$/u.test(value)) return 'carta';
  if (/^(?:contanti|contante|cash)$/u.test(value)) return 'contanti';
  if (/^(?:buon[oi](?: pasto)?|voucher)$/u.test(value)) return 'buono';
  if (value === 'bonifico' || value === 'assegno') return value;
  return null;
}

type ProductStat = { unit: string; receipts: number; quantity: number; grossCents: number | null };

export function productStats(tickets: readonly ReceiptFact[], id: string): ProductStat[] {
  const groups = new Map<string, ProductStat>();
  for (const ticket of tickets) {
    const seen = new Set<string>();
    for (const row of ticket.lines) {
      if (row.recipeId !== id) continue;
      const unit = row.unit;
      const group = groups.get(unit) ?? { unit, receipts: 0, quantity: 0, grossCents: 0 };
      if (!seen.has(unit)) group.receipts++;
      seen.add(unit);
      group.quantity += Math.round(row.quantity * 1000);
      // 107: il prezzo può riferirsi all'unità POS anche se la quantità è in porzioni.
      if (row.lineAmount == null) group.grossCents = null;
      else if (group.grossCents !== null) group.grossCents += Math.round(row.lineAmount * 100);
      groups.set(unit, group);
    }
  }
  return [...groups.values()].map(g => ({ ...g, quantity: g.quantity / 1000 }));
}

const inconsistent = () => new BusinessRuleError('Il dettaglio non coincide con il riepilogo delle vendite. Ripeti la domanda.');

export async function getReceiptFacts(from: string, to: string, view: z.infer<typeof viewSchema>, recipeIds?: string[]): Promise<ReceiptFacts> {
  const { organizationId: orgId } = await requireSession();
  request.parse({ from, to, view, recipeIds });
  const start = romeLocalInstant(from + 'T00:00');
  const end = romeLocalInstant(addDays(to, 1) + 'T00:00');
  if (!start || !end) throw new BusinessRuleError('Verifica gli estremi del periodo.');
  const days = await getSalesDaily(from, to);
  if (!days.length || days.at(-1)?.day !== to || days.some((d, i) => d.day !== addDays(from, i))) throw inconsistent();
  const summary = summarizePeriod(days);
  const caveats = [...summary.caveats];
  const window = { orgId, start, end };
  if (!recipeIds?.length) {
    const rows = await readTickets(window, view === 'payments');
    const tickets: ReceiptFact[] = rows.map(x => ({
      id: x.id, soldAt: x.sold_at, totalAmount: x.total_amount, lines: [],
      method: 'notes' in x && typeof x.notes === 'string' ? paymentMethod(x.notes) : null,
    }));
    if (new Set(tickets.map(t => t.id)).size !== tickets.length || tickets.length !== summary.receipts - summary.reversedReceipts
      || tickets.filter(t => t.totalAmount === null).length !== summary.amountMissing
      || tickets.reduce((n, t) => n + Math.round((t.totalAmount ?? 0) * 100), 0) !== Math.round(summary.netAmount * 100))
      throw inconsistent();
    return { tickets, caveats };
  }

  const [lines, products] = await Promise.all([
    readTicketLines(window, recipeIds), getProductsByRecipeIds(from, to, recipeIds),
  ]);
  if (new Set(lines.map(l => l.id)).size !== lines.length) throw inconsistent();
  const grouped = new Map<string, ReceiptFact>();
  for (const l of lines) {
    if (!l.sales || !l.recipe_id || !recipeIds.includes(l.recipe_id)) throw inconsistent();
    let ticket = grouped.get(l.sale_id);
    if (!ticket) {
      ticket = { id: l.sale_id, soldAt: l.sales.sold_at, totalAmount: l.sales.total_amount, method: null, lines: [] };
      grouped.set(l.sale_id, ticket);
    }
    ticket.lines.push({ recipeId: l.recipe_id, unit: l.analytics_unit ?? 'unità da verificare',
      quantity: l.quantity, unitPrice: l.unit_price, lineAmount: l.line_amount });
  }
  const tickets = [...grouped.values()];
  const check = recipeIds.flatMap(id => productStats(tickets, id).map(row => ({ ...row, id })));
  if (products.length !== check.length || check.some(row => !products.some(p => p.recipeId === row.id &&
      p.unit === row.unit && p.receipts === row.receipts && p.quantity === row.quantity))) throw inconsistent();
  if (days.some(d => d.unitsUnlinked > 0)) caveats.push('Alcune righe non sono collegate a una ricetta e restano escluse');
  const monthlyGross: Record<string, number | null> = {};
  for (const d of days) {
    const key = d.day.slice(0, 7);
    if (d.amountMissing || monthlyGross[key] === null) monthlyGross[key] = null;
    else monthlyGross[key] = (monthlyGross[key] ?? 0) + Math.round(d.netAmount * 100);
  }
  return { tickets, caveats, monthlyGross };
}
