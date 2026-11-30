import { formatQuantity } from '@/components/ui/QuantityFact';
import { FACT_LABELS } from '@/lib/fact-state';
import { UNIT_SHORT } from '@/lib/utils';
import type { InventoryStockFull, StockStatus } from '@/modules/reporting/types';

export type StockRowState = 'to_verify' | 'to_do' | 'recorded';

export interface StockRowStateResult {
  state: StockRowState;
  label: string;
  reason: string;
  action: 'verify' | 'order' | 'open';
}

type StockBalance = Pick<InventoryStockFull, 'currentQuantity' | 'minThreshold' | 'stockStatus' | 'unit'>;

export function stockRowState({ currentQuantity, minThreshold, stockStatus, unit }: StockBalance): StockRowStateResult {
  if (currentQuantity < 0) {
    return { state: 'to_verify', label: FACT_LABELS.to_verify, reason: 'sotto zero', action: 'verify' };
  }
  if (minThreshold > 0 && stockStatus !== 'ok') {
    const threshold = `${formatQuantity(minThreshold)} ${UNIT_SHORT[unit]}`;
    const reason = currentQuantity === 0 ? `esaurito (soglia ${threshold})` : `sotto soglia ${threshold}`;
    return { state: 'to_do', label: 'Da fare', reason, action: 'order' };
  }
  return {
    state: 'recorded',
    label: FACT_LABELS.recorded,
    reason: currentQuantity === 0 && minThreshold <= 0 ? 'zero registrato' : 'sopra soglia',
    action: 'open',
  };
}

const ORDER_URGENCY: Record<StockStatus, number> = { out_of_stock: 0, critical: 1, low: 2, ok: 3 };

function rowPriority(stock: InventoryStockFull, state: StockRowState) {
  if (state === 'to_verify') return 0;
  if (state === 'to_do') return 1 + ORDER_URGENCY[stock.stockStatus];
  return stock.isActive ? 4 : 5;
}

export function sortStockRows(stocks: readonly InventoryStockFull[]) {
  return stocks.map((stock) => ({ stock, status: stockRowState(stock) })).sort((a, b) => (
    rowPriority(a.stock, a.status.state) - rowPriority(b.stock, b.status.state)
      || a.stock.ingredientName.localeCompare(b.stock.ingredientName, 'it')
  ));
}
