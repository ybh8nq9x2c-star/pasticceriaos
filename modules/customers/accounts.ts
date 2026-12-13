import type { CustomerOrder } from './types';
import type { OrderAccount, CustomerPayment, CustomerQuote } from './quote-types';
import { cents } from './quote-schemas';

// Il prezzo concordato riguarda la vendita intera. Il residuo cambia soltanto per movimenti effettivi.
export function orderAccount(order: CustomerOrder, payments: CustomerPayment[], quote: CustomerQuote | null, saleId: string | null, reversedSaleIds: string[] = []): OrderAccount {
  const paid = payments.reduce((sum, p) => sum + (p.kind === 'refund' ? -1 : 1) * cents(p.amount), cents(order.depositPaid ?? 0));
  const price = order.status === 'cancelled' ? 0 : order.totalAmount == null ? null : cents(order.totalAmount);
  return {
    order, payments, quote, saleId, reversedSaleIds,
    paid: paid / 100,
    due: price == null ? null : Math.max(0, price - paid) / 100,
    refundable: price == null ? 0 : Math.max(0, paid - price) / 100,
  };
}
