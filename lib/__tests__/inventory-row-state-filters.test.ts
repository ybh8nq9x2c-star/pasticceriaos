// I filtri DB di /inventory (lib/inventory-row-filters.ts) dicono gli stessi stati di stockRowState
// (PERFORMANCE_REVIEW.md, B4): ogni riga mostrata cade in un solo gruppo, quello giusto.
import { describe, expect, it } from 'vitest';
import { stockRowState } from '../inventory-row-state';
import { stockBucket } from '../inventory-row-filters';
import type { StockStatus } from '@/modules/reporting/types';

// stock_status come lo calcola v_inventory_stock_full.
const viewStatus = (q: number, t: number): StockStatus => (q <= 0 ? 'out_of_stock' : q < t * 0.5 ? 'critical' : q < t ? 'low' : 'ok');

describe('stockBucket ↔ stockRowState', () => {
  const quantities = [-5, -0.001, 0, 0.001, 1, 4, 5, 9.99, 10, 25];
  const thresholds = [-1, 0, 0.001, 1, 10, 20];
  for (const isActive of [true, false]) {
    for (const q of quantities) {
      for (const t of thresholds) {
        it(`q=${q} soglia=${t} attivo=${isActive}`, () => {
          const stockStatus = viewStatus(q, t);
          const row = { currentQuantity: q, minThreshold: t, stockStatus, isActive, unit: 'kg' as const };
          const bucket = stockBucket(row);
          const shown = isActive || q !== 0;
          if (!shown) return expect(bucket).toBe('hidden');
          const { state } = stockRowState(row);
          if (state === 'recorded') expect(bucket).toBe(isActive ? 'recorded_active' : 'recorded_inactive');
          else expect(bucket).toBe('exception');
        });
      }
    }
  }
});
