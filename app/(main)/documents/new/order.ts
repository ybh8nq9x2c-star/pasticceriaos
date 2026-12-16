'use server';

import { z } from 'zod';
import { requireSession } from '@/modules/identity/service';
import { getOrder } from '@/modules/ordering/service';

// Sia il collegamento diretto sia il selettore leggono le righe solo per l'ordine scelto.
export async function readDocumentOrder(id: string) {
  if (!z.string().uuid().safeParse(id).success || (await requireSession()).role === 'viewer') return null;
  const order = await getOrder(id).catch(() => null);
  if (!order || order.status === 'draft' || order.status === 'cancelled') return null;
  return {
    id: order.id,
    supplierId: order.supplierId,
    supplierName: order.supplierName,
    orderDate: order.orderDate,
    lineItemsCount: order.lineItems.length,
    lines: order.lineItems.map(line => ({
      orderLineItemId: line.id,
      ingredientProductId: line.ingredientProductId,
      description: line.ingredientName,
      quantity: String(line.quantity),
      unit: line.unitSnapshot,
      unitPrice: line.unitPriceSnapshot === null ? '' : String(line.unitPriceSnapshot),
    })),
  };
}
