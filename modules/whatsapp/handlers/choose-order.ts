// =============================================================================
// modules/whatsapp/handlers/choose-order.ts — «quale ordine?» senza ambiguità.
// Due ordini allo stesso fornitore nello stesso giorno avrebbero la stessa
// etichetta: la domanda elenca il contenuto di ciascuno, i pulsanti lo numerano.
// =============================================================================
import * as ordering from '@/modules/ordering/service';
import { formatDate, formatQty } from '../language';
import type { ChooseOption } from '../contract';

interface OrderRef { id: string; supplierId: string | null; supplierName: string; orderDate: string }

export async function chooseOrder(
  pool: readonly OrderRef[], question: string, today: string,
  payloadOf: (order: OrderRef) => Record<string, unknown>,
): Promise<{ kind: 'choose'; question: string; options: ChooseOption[] }> {
  const shown = pool.slice(0, 3);
  const lines = await Promise.all(shown.map(async (o, i) => {
    const order = await ordering.getOrder(o.id);
    const [first, ...rest] = order.lineItems;
    const content = first ? `${first.ingredientName} ${formatQty(first.quantity)} ${first.unitSnapshot}${rest.length > 0 ? ` e altre ${rest.length}` : ''}` : 'senza righe';
    return `${i + 1}. ${o.supplierName} · ${formatDate(o.orderDate, today)} · ${content}`;
  }));
  return {
    kind: 'choose',
    question: [question, ...lines, ...(pool.length > shown.length ? [`Ce ne sono altri ${pool.length - shown.length}: per quelli usa il sito.`] : [])].join('\n'),
    options: shown.map((o, i) => ({ label: `Ordine ${i + 1}`, payload: payloadOf(o) })),
  };
}
