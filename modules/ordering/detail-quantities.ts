import type { UnitOfMeasure } from '@/lib/database.types';
import { unitConversionFactor } from '@/lib/units';
import type { IngredientBatch } from '@/modules/inventory/types';
import type { OrderLineItem } from './types';

const EPSILON = 1e-9;

export function orderRemainder(lines: readonly OrderLineItem[]) {
  const openLines = lines.flatMap((line) => {
    const missing = line.quantity - line.quantityReceived;
    return missing > EPSILON ? [{ line, missing }] : [];
  });
  const amounts = new Map<UnitOfMeasure, number>();
  for (const { line, missing } of openLines) {
    amounts.set(line.unitSnapshot, (amounts.get(line.unitSnapshot) ?? 0) + missing);
  }
  return { openLines, amounts };
}

export function orderBatchRemainder(
  lines: readonly OrderLineItem[],
  batches: readonly IngredientBatch[],
  status: 'received' | 'partial',
) {
  const registered = new Map<string, Map<UnitOfMeasure, number>>();
  for (const batch of batches) {
    const units = registered.get(batch.ingredientProductId) ?? new Map<UnitOfMeasure, number>();
    units.set(batch.unit, (units.get(batch.unit) ?? 0) + batch.quantityReceived);
    registered.set(batch.ingredientProductId, units);
  }

  let receivedLineCount = 0;
  const pending = lines.flatMap((line) => {
    // Gli ordini ricevuti prima del conteggio per riga hanno solo la quantità ordinata.
    const received = status === 'received' && line.quantityReceived === 0 ? line.quantity : line.quantityReceived;
    if (received <= EPSILON) return [];
    receivedLineCount += 1;
    // Il ricevimento registra il lotto nell'unità del magazzino. Una riga
    // d'ordine può esprimere la stessa quantità in un'altra unità compatibile.
    let missing = received;
    const units = registered.get(line.ingredientProductId);
    if (units) {
      for (const [unit, available] of units) {
        if (missing <= EPSILON) break;
        const factor = unitConversionFactor(unit, line.unitSnapshot);
        if (factor === null) continue;
        const applied = Math.min(missing, available * factor);
        units.set(unit, Math.max(0, available - applied / factor));
        missing -= applied;
      }
    }
    return missing > EPSILON ? [{ line, missing }] : [];
  });

  return { receivedLineCount, pending };
}
