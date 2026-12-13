import type { PurchaseOrder } from './types';
import type { IngredientProduct } from '@/modules/catalog/types';

export function repeatRows(
  order: Pick<PurchaseOrder, 'status' | 'marketplaceOrderId' | 'dispatchOutcome' | 'lineItems' | 'supplierId'>,
  ingredients: Pick<IngredientProduct, 'id' | 'unit' | 'unitPrice' | 'supplierId' | 'isActive'>[],
) {
  if (order.marketplaceOrderId || !['sent', 'confirmed', 'partial', 'received'].includes(order.status)
      || ['pending', 'failed'].includes(order.dispatchOutcome ?? '') || !order.lineItems.length) return null;
  const catalog = new Map(ingredients.map(i => [i.id, i]));
  const rows = [];
  for (const line of order.lineItems) {
    const item = catalog.get(line.ingredientProductId);
    if (!item?.isActive || item.unit !== line.unitSnapshot || (item.supplierId && item.supplierId !== order.supplierId)) return null;
    rows.push({
      ingredientProductId: item.id,
      quantity: String(line.quantity),
      unitSnapshot: item.unit,
      unitPriceSnapshot: item.unitPrice == null ? '' : String(Math.round(item.unitPrice * 10000) / 10000),
    });
  }
  return rows;
}
