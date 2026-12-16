import type { SupplyLine } from './replenishment';

// L'anteprima e la rilettura prima del salvataggio usano la stessa proiezione.
export const SUPPLY_COLUMNS = 'id,ingredient_product_id,quantity_ordered,quantity_received,unit,purchase_order_id,purchase_orders!inner(status,dispatch_outcome,expected_date,suppliers(name))';
export const SUPPLY_STATUSES = ['draft', 'sent', 'confirmed', 'partial'] as const;

type Relation<T> = T | T[] | null;
type SupplyRecord = {
  ingredient_product_id: string;
  purchase_order_id: string;
  quantity_ordered: number;
  quantity_received: number | null;
  unit: SupplyLine['unit'];
  purchase_orders: Relation<{
    status: string;
    dispatch_outcome: string | null;
    expected_date: string | null;
    suppliers: Relation<{ name: string }>;
  }>;
};

export function toSupplyLine(row: SupplyRecord): SupplyLine {
  const order = Array.isArray(row.purchase_orders) ? row.purchase_orders[0] : row.purchase_orders;
  const supplier = Array.isArray(order?.suppliers) ? order.suppliers[0] : order?.suppliers;
  return {
    ingredientProductId: row.ingredient_product_id,
    orderId: row.purchase_order_id,
    orderStatus: order?.status ?? '',
    dispatchOutcome: order?.dispatch_outcome ?? null,
    quantityOrdered: Number(row.quantity_ordered),
    quantityReceived: row.quantity_received === null ? null : Number(row.quantity_received),
    unit: row.unit,
    expectedDate: order?.expected_date ?? null,
    supplierName: supplier?.name ?? null,
  };
}

// A questa lunghezza il sottoinsieme potrebbe essere troncato da PostgREST.
// Quell'ingrediente verrà riletto integralmente con la query paginata.
export const SUPPLY_PREVIEW_LIMIT = 16;
export type SupplyPreview = { lines: SupplyLine[]; missingIds: string[] };

export function supplyPreview(rows: Array<{
  ingredient_product_id: string;
  product?: { order_line_items: SupplyRecord[] } | null;
}>): SupplyPreview {
  const lines: SupplyLine[] = [];
  const missingIds: string[] = [];
  for (const row of rows) {
    const items = row.product?.order_line_items;
    if (!items || items.length >= SUPPLY_PREVIEW_LIMIT) missingIds.push(row.ingredient_product_id);
    else lines.push(...items.map(toSupplyLine));
  }
  return { lines, missingIds };
}
