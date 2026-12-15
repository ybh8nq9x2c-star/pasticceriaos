import type { UnitOfMeasure } from '@/lib/database.types';
import { toProductUnitPrice } from './price-origin';
import { ingredientPriceField } from './schemas';
import type { IngredientProduct } from './types';

// Mantieni tutte le cifre della colonna anche sotto 0,000001, senza esponenti.
const inputFormat = new Intl.NumberFormat('it-IT', { useGrouping: false, maximumFractionDigits: 8 });

export function ingredientPricePreview(original: IngredientProduct, unit: UnitOfMeasure): string {
  if (original.unitPrice === null) return '';
  const converted = toProductUnitPrice(original.unitPrice, original.unit, unit);
  return converted === null ? '' : inputFormat.format(converted);
}

export function hasPriceEdit(preview: string, value: string): boolean {
  if (value === preview) return false;
  const parsed = ingredientPriceField.safeParse(value);
  return !parsed.success || parsed.data !== (preview === '' ? null : Number(preview.replace(',', '.')));
}

/** La versione e i valori iniziali appartengono alla stessa lettura della scheda.
 * La conversione mostrata è un'anteprima. La RPC usa l'evento originale del registro. */
export function ingredientEditFields(original: IngredientProduct, data: FormData): FormData {
  const changes = new FormData();
  changes.set('updatedAt', original.updatedAt);
  for (const key of ['name', 'sku', 'unit', 'supplierId', 'vatRate', 'notes'] as const) {
    const value = data.get(key);
    if (value !== null && value !== String(original[key] ?? '')) changes.set(key, value);
  }
  const unit = (data.get('unit') ?? original.unit) as UnitOfMeasure;
  const price = data.get('unitPrice');
  if (typeof price === 'string' && hasPriceEdit(ingredientPricePreview(original, unit), price)) {
    changes.set('unitPrice', price);
  }
  return changes;
}
