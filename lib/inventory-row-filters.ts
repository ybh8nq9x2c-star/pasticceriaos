// =============================================================================
// lib/inventory-row-filters.ts
// Stati di lib/inventory-row-state.ts (stockRowState) come filtri PostgREST su v_inventory_stock_full (PERFORMANCE_REVIEW.md, B4):
// /inventory conta e pagina le scorte nel DB. Colonne NOT NULL (current_quantity, min_threshold,
// is_active); stock_status è calcolato dalla vista. `stockBucket` ripete in TS esattamente le
// stesse condizioni: il test (lib/__tests__/inventory-row-state-filters.test.ts) lo lega a
// stockRowState, così un cambio di regola da una parte sola non passa.
// =============================================================================

import type { InventoryStockFull } from '@/modules/reporting/types';

/** Righe che /inventory mostra: attive, oppure disattivate con giacenza diversa da zero. */
export const STOCK_SHOWN_FILTER = 'is_active.is.true,current_quantity.neq.0';
/** Da verificare o da fare, fra le righe mostrate (sotto zero è sempre mostrato). */
export const STOCK_EXCEPTION_FILTER =
  'current_quantity.lt.0,and(current_quantity.gte.0,min_threshold.gt.0,stock_status.neq.ok,or(is_active.is.true,current_quantity.gt.0))';
/** Registrata: non sotto zero e senza soglia o sopra soglia (da combinare con current_quantity ≥ 0). */
export const STOCK_RECORDED_FILTER = 'min_threshold.lte.0,stock_status.eq.ok';

export type StockBucket = 'hidden' | 'exception' | 'recorded_active' | 'recorded_inactive';

/** Gruppo DB di una riga, con le stesse condizioni dei filtri sopra. */
export function stockBucket({ currentQuantity: q, minThreshold: t, stockStatus: st, isActive: active }:
  Pick<InventoryStockFull, 'currentQuantity' | 'minThreshold' | 'stockStatus' | 'isActive'>): StockBucket {
  const shown = active || q !== 0;
  if (!shown) return 'hidden';
  if (q < 0 || (q >= 0 && t > 0 && st !== 'ok' && (active || q > 0))) return 'exception';
  if (q >= 0 && (t <= 0 || st === 'ok')) return active ? 'recorded_active' : 'recorded_inactive';
  return 'hidden';
}
