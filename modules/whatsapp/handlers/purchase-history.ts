import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency, formatDate } from '@/lib/utils';
import { getPurchaseHistory, purchasePeriod, type PurchasePeriod, type PurchaseTotal, type SupplierTotal } from '@/modules/documents/purchase-history';
import type { ActionContext, ReadAction } from '../contract';

const euro = (cents: number) => formatCurrency(cents / 100) + ' €';

function amount(data: PurchaseTotal): string {
  if (!data.count) return 'nessun documento con quella data nel periodo';
  if (data.missing === data.count) return 'imponibile non disponibile';
  if (data.missing) return `imponibile parziale ${euro(data.cents)} (${data.missing} senza imponibile)`;
  return `imponibile ${euro(data.cents)}`;
}

function ranking(input: PurchasePeriod, ctx: ActionContext, rows?: SupplierTotal[], total?: PurchaseTotal): string[] {
  if (!input.rank || !total?.count) return [];
  const byValue = input.rank === 'amount';
  if (!rows?.length || rows.reduce((n, r) => n + r.count, 0) !== total.count ||
      rows.reduce((n, r) => n + r.cents, 0) !== total.cents || rows.reduce((n, r) => n + r.missing, 0) !== total.missing)
    return ['Classifica non disponibile. Il dettaglio per fornitore è incompleto.'];
  if (byValue && total.missing) return ['Mancano imponibili. Non posso classificare i fornitori per valore.'];
  const names = new Map(ctx.catalog.suppliers.map(s => [s.id, s.name]));
  if (rows.some(r => !r.supplierId || !names.has(r.supplierId)))
    return ['Ci sono documenti senza un fornitore identificabile nel catalogo. Non posso stabilire la classifica completa.'];
  const ranked = rows.map(r => ({ ...r, name: names.get(r.supplierId!)!, score: byValue ? r.cents : r.count }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'it') || a.supplierId!.localeCompare(b.supplierId!));
  const top = ranked.slice(0, input.maxRows ?? 1);
  const tie = ranked.filter(r => r.score === top.at(-1)!.score).length;
  const ddt = input.basis === 'delivery';
  const lines = [byValue ? 'Fornitori per imponibile' : 'Fornitori per numero di ' + (ddt ? 'DDT distinti' : 'fatture distinte')];
  for (const row of top) {
    const average = row.missing || !row.count ? 'non calcolabile' : euro(row.cents / row.count);
    lines.push(row.name + ' · ' + row.count + (ddt ? ' DDT' : row.count === 1 ? ' fattura' : ' fatture') +
      ' · ' + amount(row) + ' · media per ' + (ddt ? 'consegna' : 'fattura') + ' ' + average);
  }
  if (tie > 1) lines.push('Alla posizione finale ci sono ' + tie + ' fornitori a pari merito. A parità vale l’ordine alfabetico.');
  const grouped = top.reduce((n, row) => n + row.cents, 0);
  if (!total.missing && total.cents > 0) lines.push('Quota dei fornitori elencati sull’imponibile totale · ' +
    (100 * grouped / total.cents).toLocaleString('it-IT', { maximumFractionDigits: 2 }) + '%');
  else lines.push('Quota sull’imponibile totale non calcolabile.');
  return lines;
}

export const purchaseHistory: ReadAction<PurchasePeriod> = {
  id: 'purchases.history', kind: 'read', domain: 'riepiloghi', roles: ['owner'],
  effects: 'Consulta i DDT per data di consegna e le fatture per data del documento.',
  service: 'documents.getPurchaseHistory', schema: purchasePeriod,
  async answer(input, ctx) {
    if (input.to > ctx.today) throw new BusinessRuleError('Indica un periodo che termini al più tardi oggi.');
    const supplier = input.supplierId && ctx.catalog.suppliers.find(s => s.id === input.supplierId);
    if (input.supplierId && !supplier) throw new BusinessRuleError('Verifica il fornitore e ripeti la domanda.');
    const { delivery, invoice, suppliers } = await getPurchaseHistory(input);
    const lines = [
      `Acquisti${supplier ? ' · ' + supplier.name : ''} dal ${formatDate(input.from)} al ${formatDate(input.to)}`,
    ];
    if (delivery) {
      lines.push(`${delivery.count} DDT per data di consegna · ${amount(delivery)}.`);
      if (delivery.undated) lines.push(`DDT emessi nel periodo senza data di consegna, esclusi dal calcolo · ${delivery.undated}.`);
    }
    if (invoice) lines.push(`${invoice.count} ${invoice.count === 1 ? 'fattura' : 'fatture'} per data del documento · ${amount(invoice)}.`);
    if (input.rank) lines.push(...ranking(input, ctx, suppliers, delivery ?? invoice));
    if (delivery && invoice) {
      if (delivery.count && invoice.count && !delivery.missing && !invoice.missing && !delivery.undated) {
        lines.push(`Differenza fra consegne e fatture · ${euro(delivery.cents - invoice.cents)}.`);
      }
      lines.push('Tieni separati i totali. Se una fattura riguarda merce già conteggiata nei DDT, sommandoli la conteresti due volte.');
    }
    lines.push('Importi al netto dell’IVA, escluse le note di credito. Il costo di competenza e i pagamenti seguono criteri distinti.');
    return lines;
  },
};
