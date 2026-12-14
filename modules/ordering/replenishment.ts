import type { OpenOrderLine } from '@/lib/fact-state';
import { orderQuantityFor } from '@/lib/units';
import { unitConversionFactor } from '@/modules/goods-receipts/units';
import type { InventoryStockFull } from '@/modules/reporting/types';

export type SupplyLine = OpenOrderLine & {
  ingredientProductId: string;
  expectedDate: string | null;
  supplierName: string | null;
};

export function indexSupply(lines: SupplyLine[]) {
  const result = new Map<string, SupplyLine[]>();
  for (const line of lines) {
    const group = result.get(line.ingredientProductId) ?? [];
    group.push(line);
    result.set(line.ingredientProductId, group);
  }
  return result;
}

// Le consegne riducono soltanto la proposta. Saldo e atteso restano fatti distinti.
// Una data passata non garantisce che l'ordine sia ancora in viaggio.
export function replenishment(stock: InventoryStockFull, lines: SupplyLine[], today: string, need: string) {
  const { currentQuantity: balance, minThreshold, unit } = stock;
  const target = Math.round(minThreshold * 20000) / 10000;
  let due = 0;
  let later = 0;
  let reason = '';
  let reviewId: string | null = null;
  if (balance < 0) reason = 'Prima conta la giacenza';
  else if (!stock.isActive) reason = 'Ingrediente disattivato';
  else if (minThreshold <= 0 || balance >= minThreshold) reason = 'Nessun riordino necessario';

  if (!reason) {
    const draft = lines.find(l => l.orderStatus === 'draft');
    if (draft) {
      reason = 'Bozza già aperta';
      reviewId = draft.orderId;
    }
  }
  if (!reason) for (const line of lines) {
    const residual = line.quantityOrdered - (line.quantityReceived ?? 0);
    if (residual <= 0) continue;
    const factor = unitConversionFactor(line.unit, unit);
    if (line.orderStatus !== 'confirmed' && line.orderStatus !== 'partial') reason = 'Ordine da confermare';
    else if (!line.expectedDate) reason = 'Data di consegna da verificare';
    else if (line.expectedDate < today) reason = 'Consegna in ritardo';
    else if (factor === null) reason = 'Unità da verificare';
    else {
      if (line.expectedDate <= need) due += residual * factor;
      else later += residual * factor;
      continue;
    }
    reviewId = line.orderId;
    break;
  }
  due = Math.round(due * 1e7) / 1e7;
  later = Math.round(later * 1e7) / 1e7;
  const quantity = reason ? 0 : orderQuantityFor(Math.round((target - balance - due) * 1e7) / 1e7);
  if (!reason && !quantity) reason = 'Coperto dagli arrivi';
  if (!reason && !stock.supplierId) reason = 'Assegna un fornitore';
  return { target, due, later, quantity, reason, reviewId };
}

export function previewRows(stocks: InventoryStockFull[], lines: SupplyLine[], today: string, need: string) {
  const index = indexSupply(lines);
  return stocks.map(stock => {
    const supply = index.get(stock.ingredientProductId) ?? [];
    const plan = replenishment(stock, supply, today, need);
    return { stock, plan, supply };
  }).sort((a, b) => (a.stock.supplierName ?? '').localeCompare(b.stock.supplierName ?? '', 'it')
    || a.stock.ingredientProductId.localeCompare(b.stock.ingredientProductId));
}

// Il client restituisce solo un confronto. Le righe da scrivere si ricostruiscono sul server.
export function previewKey(rows: ReturnType<typeof previewRows>) {
  return JSON.stringify(rows.filter(r => !r.plan.reason).map(({ stock: s, plan: p }) =>
    [s.ingredientProductId, s.supplierId, s.unit, s.currentQuantity, s.minThreshold, s.unitPrice, p.due, p.later, p.quantity]));
}
