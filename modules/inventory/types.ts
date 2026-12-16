// =============================================================================
// modules/inventory/types.ts
// Tipi dominio: movimenti e livelli di inventario.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';

export type MovementType =
  | 'purchase_receipt'
  | 'production_usage'
  | 'preparation_output'
  | 'waste'
  | 'manual_adjustment'
  | 'initial_stock'
  | 'return_to_supplier';

export interface InventoryLevel {
  id: string;
  organizationId: string;
  ingredientProductId: string;
  ingredientName: string;   // join da ingredient_products
  unit: UnitOfMeasure;
  currentQuantity: number;
  minThreshold: number;
  updatedAt: string;
}

export interface InventoryMovement {
  id: string;
  organizationId: string;
  ingredientProductId: string;
  ingredientName: string;   // join
  movementType: MovementType;
  quantityDelta: number;
  unit: UnitOfMeasure;
  referenceType: string | null;
  referenceId: string | null;
  receiptLineId?: string | null;
  notes: string | null;
  createdAt: string;
  createdBy: string | null;
}

export type AlertLevel = 'out_of_stock' | 'critical' | 'low';

export type TodayCountRow = {
  id: string;
  itemId: string;
  name: string;
  at: string;
} & (
  | { kind: 'rettifica'; delta: number; unit: string; note: string | null }
  | { kind: 'chiusura'; counted: number; wasted: number; kept: number; difference: number }
);

export interface LowStockAlert {
  ingredientProductId: string;
  ingredientName: string;
  supplierName: string | null;
  currentQuantity: number;
  minThreshold: number;
  unit: UnitOfMeasure;
  alertLevel: AlertLevel;
}

// ── Lotti e scadenze (HACCP-lite, migration 028) ─────────────────────────────

export interface IngredientBatch {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  purchaseOrderId: string | null;
  lotNumber: string | null;
  expiryDate: string;
  quantityReceived: number;
  quantityRemaining: number;
  unit: UnitOfMeasure;
  receivedAt: string;
  notes: string | null;
}

export interface ExpiringBatch {
  batchId: string;
  ingredientProductId: string;
  ingredientName: string;
  lotNumber: string | null;
  expiryDate: string;
  quantityRemaining: number;
  unit: UnitOfMeasure;
  daysToExpiry: number;
  supplierName: string | null;
  suggestedRecipes: string[];
}

// ---------------------------------------------------------------------------
// V3 — «Quanto ho adesso?»
// ---------------------------------------------------------------------------

import type { StockAnswer, PlannedUse, FinishedFuture, LastMovementInfo } from './answer';
import type { ExpectedStock } from '@/lib/fact-state';
import type { LedgerRow } from './repository';
import type { WithSource } from './provenance';

/** Una riga della ricerca, già con la risposta (stato onesto + fonte). */
export interface StockSearchRow {
  kind: 'materia' | 'finito';
  id: string;
  name: string;
  /** Unità breve del saldo («kg», «pz»). */
  unit: UnitOfMeasure | 'pz';
  isActive: boolean;
  answer: StockAnswer;
  lastMovement: LastMovementInfo | null;
}

export interface StockSearchResult {
  q: string;
  rows: StockSearchRow[];
  lots: Array<{
    batchId: string; ingredientProductId: string; ingredientName: string;
    lotNumber: string; expiryDate: string; quantityRemaining: number; unit: UnitOfMeasure;
  }>;
  /** Una delle letture di ricerca è fallita: i risultati possono essere incompleti. */
  partial: boolean;
}

export interface AnswerBatch {
  id: string; lotNumber: string | null; expiryDate: string; quantityRemaining: number; unit: UnitOfMeasure;
}

export interface IngredientAnswer {
  kind: 'materia';
  id: string;
  name: string;
  unit: UnitOfMeasure;
  isActive: boolean;
  answer: StockAnswer;
  lastMovement: WithSource<LedgerRow> | null;
  /** null = lettura fallita (la UI dice «non disponibile», mai 0). */
  batches: { valid: AnswerBatch[]; expired: AnswerBatch[] } | null;
  /** Il lotto cercato può essere esaurito. Assente se la scheda è stata aperta per prodotto. */
  selectedLot?: AnswerBatch | null;
  incoming: ExpectedStock | null;
  plannedUse: PlannedUse | null;
}

export interface FinishedAnswer {
  kind: 'finito';
  id: string;
  name: string;
  emoji: string | null;
  answer: StockAnswer;
  recent: WithSource<LedgerRow>[];
  /** Riga di oggi della vista 063 (riporto + movimenti di oggi); null se assente o non leggibile. */
  today: { openingQty: number; producedQty: number; soldQty: number; wastedQty: number; remaining: number } | null;
  todayReadFailed: boolean;
  future: FinishedFuture | null;
}
