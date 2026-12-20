import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency, formatDate } from '@/lib/utils';
import { getPurchaseHistory, purchasePeriod, type PurchasePeriod, type PurchaseTotal } from '@/modules/documents/purchase-history';
import type { ReadAction } from '../contract';

const euro = (cents: number) => formatCurrency(cents / 100) + ' €';

function amount(data: PurchaseTotal): string {
  if (!data.count) return 'nessun documento con quella data nel periodo';
  if (data.missing === data.count) return 'imponibile non disponibile';
  if (data.missing) return `imponibile parziale ${euro(data.cents)} (${data.missing} senza imponibile)`;
  return `imponibile ${euro(data.cents)}`;
}

export const purchaseHistory: ReadAction<PurchasePeriod> = {
  id: 'purchases.history', kind: 'read', domain: 'riepiloghi', roles: ['owner'],
  effects: 'Consulta i DDT per data di consegna e le fatture per data del documento.',
  service: 'documents.getPurchaseHistory', schema: purchasePeriod,
  async answer(input, ctx) {
    if (input.to > ctx.today) throw new BusinessRuleError('Indica un periodo che termini al più tardi oggi.');
    const supplier = input.supplierId && ctx.catalog.suppliers.find(s => s.id === input.supplierId);
    if (input.supplierId && !supplier) throw new BusinessRuleError('Verifica il fornitore e ripeti la domanda.');
    const { delivery, invoice } = await getPurchaseHistory(input);
    const lines = [
      `Acquisti${supplier ? ' · ' + supplier.name : ''} dal ${formatDate(input.from)} al ${formatDate(input.to)}`,
    ];
    if (delivery) {
      lines.push(`${delivery.count} DDT per data di consegna · ${amount(delivery)}.`);
      if (delivery.undated) lines.push(`DDT emessi nel periodo senza data di consegna, esclusi dal calcolo · ${delivery.undated}.`);
    }
    if (invoice) lines.push(`${invoice.count} ${invoice.count === 1 ? 'fattura' : 'fatture'} per data del documento · ${amount(invoice)}.`);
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
