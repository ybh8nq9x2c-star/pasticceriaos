import { beforeEach, expect, it, vi } from 'vitest';
import { updateIngredientAction } from '../actions';
import { ingredientEditFields, ingredientPricePreview } from '../ingredient-edit';
import { createIngredientSchema, updateIngredientSchema } from '../schemas';
import type { IngredientProduct } from '../types';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: async () => 'org' }));
vi.mock('@/modules/marketplace/service', () => ({}));
vi.mock('@/lib/supplier-token', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }));

const ingredient: IngredientProduct = {
  id: '00aa1234-0000-4000-8000-000000000001', organizationId: 'org',
  name: 'Farina', unit: 'kg', unitPrice: 2, vatRate: 4, sku: 'FAR',
  supplierId: '00aa1234-0000-4000-8000-000000000002', supplierName: 'Molino',
  notes: null, isActive: true, createdAt: '', updatedAt: '2026-12-15T10:01:00.123456+00:00',
};

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: ingredient.id, error: null });
});

async function submit(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return updateIngredientAction(ingredient.id, { status: 'idle' }, ingredientEditFields(ingredient, data));
}

function expectEdit(patch: Record<string, unknown>) {
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('edit_ingredient', {
    p_ingredient_product_id: ingredient.id,
    p_expected_updated_at: ingredient.updatedAt,
    p_patch: patch,
  });
}

it('converte solo l’anteprima e lascia il prezzo al registro', async () => {
  const unitPrice = ingredientPricePreview(ingredient, 'g');
  expect(unitPrice).toBe('0,002');
  expect(ingredientPricePreview({ ...ingredient, unit: 'l', unitPrice: 0.45 }, 'ml')).toBe('0,00045');
  expect(ingredientPricePreview({ ...ingredient, unitPrice: 0.00001 }, 'g')).toBe('0,00000001');
  expect(ingredientPricePreview(ingredient, 'pz')).toBe('');
  expect((await submit({ unit: 'g', unitPrice })).status).toBe('success');
  expectEdit({ unit: 'g' });
});

it('salvando la nota non ripete il prezzo né tocca un fornitore assente nelle opzioni', async () => {
  await submit({ name: 'Farina', sku: 'FAR', unit: 'kg', unitPrice: '2,00', vatRate: '4', notes: 'Nuova nota' });
  expectEdit({ notes: 'Nuova nota' });
});

it('registra prezzo manuale, nuova unità e rimozione esplicita del fornitore insieme', async () => {
  await submit({ unit: 'g', unitPrice: '0,003', supplierId: '' });
  expectEdit({ unit: 'g', unit_price: 0.003, supplier_id: null });
});

it('un conflitto manda al ricaricamento senza ritentare o sovrascrivere', async () => {
  rpc.mockResolvedValueOnce({ error: { code: 'P0290', message: 'Scheda superata.' } });
  expect(await submit({ unitPrice: '2', notes: 'Modifica' })).toMatchObject({
    status: 'error', code: 'ingredient_changed',
  });
  expectEdit({ notes: 'Modifica' });
});

it('non scrive neppure la nota se il prezzo viene cancellato', async () => {
  expect((await submit({ notes: 'Test', unitPrice: '' })).status).toBe('error');
  expect(rpc).not.toHaveBeenCalled();
});

it.each(['1.234,56', '1,2,5', '12abc', '1e3', '-1', 'Infinity', '0,000000001', '10000000000'])(
  'rifiuta il prezzo %s prima di creare o modificare la scheda',
  async (unitPrice) => {
    expect(createIngredientSchema.safeParse({ name: 'Farina', unit: 'kg', unitPrice }).success).toBe(false);
    expect((await submit({ notes: 'Test', unitPrice })).status).toBe('error');
    expect(rpc).not.toHaveBeenCalled();
  },
);

it('distingue importi validi, zero e prezzo assente e conserva i piccoli importi del ricettario', () => {
  for (const [value, expected] of [['1,25', 1.25], ['0.00000001', 1e-8], ['0', 0], ['', null]] as const) {
    expect(createIngredientSchema.parse({ name: 'Farina', unit: 'kg', unitPrice: value }).unitPrice).toBe(expected);
  }
  expect(updateIngredientSchema.parse({ unitPrice: String(1e-8) }).unitPrice).toBe(1e-8);
});
