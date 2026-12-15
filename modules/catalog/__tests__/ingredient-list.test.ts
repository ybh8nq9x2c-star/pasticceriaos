import { describe, expect, it, vi } from 'vitest';
import { IN_CHUNK } from '@/lib/supabase/paging';
import { ingredientPage, initialFilters } from '../ingredient-list';
import type { IngredientListItem } from '../types';
import { assignSupplierBulk } from '../service';
import * as repo from '../repository';

vi.mock('@/modules/identity/service', () => ({ requireSession: async () => ({ organizationId: 'org', role: 'owner' }) }));
vi.mock('@/modules/marketplace/service', () => ({}));
vi.mock('@/lib/supabase/server', () => ({}));
vi.mock('../repository', () => ({
  getSupplierById: async () => ({ organizationId: 'org', isActive: true }),
  listSupplierTargets: vi.fn(),
  assignSupplierToIngredients: vi.fn(),
}));

const flour: IngredientListItem = {
  id: '00aa1234-0000-4000-8000-000000000001', organizationId: 'org', name: 'Farina 00',
  unit: 'kg', unitPrice: 2, vatRate: null, sku: 'FAR-00', supplierId: null, supplierName: null,
  notes: null, isActive: true, isPreparation: false, createdAt: '', updatedAt: '',
};
const supplierId = '00aa1234-0000-4000-8000-000000000002';
const butter = { ...flour, id: 'butter', sku: 'B', name: 'Burro', supplierId, unitPrice: null };
const base = { ...flour, id: 'base', sku: null, name: 'Crema al caffè', isPreparation: true };
const retired = { ...flour, id: 'inactive', name: 'Vaniglia', isActive: false };
const items = [flour, butter, base, retired];

describe('elenco ingredienti', () => {
  it('non confonde un semilavorato con una materia prima da assegnare', () => {
    const view = ingredientPage(items, initialFilters, 0);
    expect(view.rows).toEqual([flour, butter, base]);
    expect(view.selectable).toEqual([flour, butter]);
    expect(view.missingSupplier).toBe(1);
    expect(ingredientPage(items, { ...initialFilters, supplier: 'missing' }, 0).rows).toEqual([flour]);
    expect(ingredientPage(items, { ...initialFilters, supplier: 'internal' }, 0).selectable).toEqual([]);
  });

  it('cerca per nome e codice senza accenti o maiuscole e combina i filtri', () => {
    expect(ingredientPage(items, { ...initialFilters, query: ' cAFfe ' }, 0).rows).toEqual([base]);
    expect(ingredientPage(items, { ...initialFilters, query: 'far-' }, 0).rows).toEqual([flour]);
    const filters = { ...initialFilters, noPrice: true, supplier: supplierId };
    expect(ingredientPage(items, filters, 0).rows).toEqual([butter]);
    expect(ingredientPage(items, { ...filters, query: 'farina' }, 0).total).toBe(0);
    expect(ingredientPage([{ ...butter, unitPrice: 0 }], filters, 0).total).toBe(0);
  });

  it('mostra gli inattivi solo su richiesta e li esclude dalle assegnazioni', () => {
    const view = ingredientPage(items, { ...initialFilters, inactive: true }, 0);
    expect(view.rows).toEqual([retired]);
    expect(view.selectable).toEqual([]);
  });

  it('limita la selezione ai risultati della pagina e ricalcola l’ultima pagina', () => {
    const many = Array.from({ length: IN_CHUNK + 1 }, (_, n) => ({ ...flour, id: String(n) }));
    expect(ingredientPage(many, initialFilters, 1).selectable).toEqual(many.slice(-1));
    expect(ingredientPage(items, initialFilters, 1).index).toBe(0);
  });

  it('rifiuta sul server la selezione incompleta o con basi senza effettuare scritture', async () => {
    const input = { supplierId, ingredientIds: [flour.id] };
    for (const targets of [[], [{ id: flour.id, isPreparation: true }]]) {
      vi.mocked(repo.listSupplierTargets).mockResolvedValueOnce(targets);
      await expect(assignSupplierBulk(input)).rejects.toThrow('materie prime attive');
    }
    expect(repo.assignSupplierToIngredients).not.toHaveBeenCalled();
  });
});
