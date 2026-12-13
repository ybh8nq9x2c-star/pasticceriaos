import { expect, it, vi } from 'vitest';
import { updateIngredientAction, updateSupplierAction } from '../actions';
import * as service from '../service';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({}));
vi.mock('@/lib/supabase/server', () => ({}));
vi.mock('@/lib/supplier-token', () => ({}));
vi.mock('../service', () => ({ updateSupplier: vi.fn(), updateIngredient: vi.fn() }));

it.each([null, 'false', 'true'])('la modifica della scheda non cambia lo stato (campo %s)', async active => {
  const data = new FormData();
  data.set('name', 'Nome aggiornato');
  if (active !== null) data.set('isActive', active);
  await updateIngredientAction('i', { status: 'idle' }, data);
  await updateSupplierAction('s', { status: 'idle' }, data);
  for (const fn of [service.updateIngredient, service.updateSupplier]) {
    const input = vi.mocked(fn).mock.calls.at(-1)?.[1];
    expect(input).toMatchObject({ name: 'Nome aggiornato' });
    expect(input).not.toHaveProperty('isActive');
  }
});
