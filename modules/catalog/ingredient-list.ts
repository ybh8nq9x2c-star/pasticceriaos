import { IN_CHUNK, normalizeSearch } from '@/lib/supabase/paging';
import type { IngredientListItem } from './types';

export type IngredientFilters = {
  query: string;
  inactive: boolean;
  supplier: string; // '' = tutti, 'missing' = senza fornitore, 'internal' = semilavorati, altrimenti UUID
  noPrice: boolean;
};

export const initialFilters: IngredientFilters = { query: '', inactive: false, supplier: '', noPrice: false };

export function ingredientPage(items: IngredientListItem[], filters: IngredientFilters, page: number) {
  const needle = normalizeSearch(filters.query);
  const scope = items.filter(i => i.isActive !== filters.inactive &&
    (!needle || normalizeSearch(i.name).includes(needle) || normalizeSearch(i.sku ?? '').includes(needle)));
  const bySupplier = scope.filter(i => {
    switch (filters.supplier) {
      case '': return true;
      case 'missing': return !i.isPreparation && !i.supplierId;
      case 'internal': return i.isPreparation;
      default: return i.supplierId === filters.supplier;
    }
  });
  const result = filters.noPrice ? bySupplier.filter(i => i.unitPrice === null) : bySupplier;
  // La selezione riguarda una singola pagina. Il filtro PostgREST in.(...) resta entro il limite del gateway.
  const pages = Math.max(1, Math.ceil(result.length / IN_CHUNK));
  const index = Math.min(page, pages - 1);
  const rows = result.slice(index * IN_CHUNK, (index + 1) * IN_CHUNK);
  return {
    rows, index, pages, total: result.length,
    selectable: rows.filter(i => i.isActive && !i.isPreparation),
    missingSupplier: scope.filter(i => !i.isPreparation && !i.supplierId && (!filters.noPrice || i.unitPrice === null)).length,
    missingPrice: bySupplier.filter(i => i.unitPrice === null).length,
  };
}
