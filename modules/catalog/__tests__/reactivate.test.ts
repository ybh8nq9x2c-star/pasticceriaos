import { beforeEach, expect, it, vi } from 'vitest';
import { reactivateIngredientAction } from '../reactivate-actions';

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getAccountType: vi.fn(),
  getIngredientById: vi.fn(),
  patchIngredient: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/modules/identity/service', () => ({ requireSession: mocks.requireSession }));
vi.mock('@/modules/identity/workspace', () => ({ getAccountType: mocks.getAccountType }));
vi.mock('../repository', () => ({
  getIngredientById: mocks.getIngredientById, patchIngredient: mocks.patchIngredient,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

const ingredient = {
  id: 'c001fe5a-d58f-4d97-aed2-a1807aa35d07', organizationId: 'org', name: 'Farina', isActive: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireSession.mockResolvedValue({ organizationId: 'org', role: 'baker' });
  mocks.getAccountType.mockResolvedValue('customer');
  mocks.getIngredientById.mockResolvedValue(ingredient);
  mocks.patchIngredient.mockResolvedValue({ ...ingredient, isActive: true });
});

it.each(['owner', 'baker'])('riattiva la scheda originale senza cambiare gli altri campi (%s)', async (role) => {
  mocks.requireSession.mockResolvedValue({ organizationId: 'org', role });
  expect(await reactivateIngredientAction(ingredient.id)).toMatchObject({ status: 'success' });
  expect(mocks.patchIngredient).toHaveBeenCalledTimes(1);
  expect(mocks.patchIngredient).toHaveBeenCalledWith(ingredient.id, { isActive: true });
  for (const path of ['/ingredients', '/ingredients/new', `/ingredients/${ingredient.id}`]) {
    expect(mocks.revalidatePath).toHaveBeenCalledWith(path);
  }
});

it('non tocca la versione di una scheda già riattivata', async () => {
  mocks.getIngredientById.mockResolvedValue({ ...ingredient, isActive: true });
  expect(await reactivateIngredientAction(ingredient.id)).toMatchObject({ status: 'success' });
  expect(mocks.patchIngredient).not.toHaveBeenCalled();
});

it.each([['viewer', 'customer'], ['owner', 'supplier'], ['owner', null]])(
  'nega la riattivazione con ruolo %s e spazio %s',
  async (role, accountType) => {
    mocks.requireSession.mockResolvedValue({ organizationId: 'org', role });
    mocks.getAccountType.mockResolvedValue(accountType);
    expect(await reactivateIngredientAction(ingredient.id)).toMatchObject({ status: 'error' });
    expect(mocks.getIngredientById).not.toHaveBeenCalled();
    expect(mocks.patchIngredient).not.toHaveBeenCalled();
  },
);

it('non scrive su ingredienti esterni o con identificativo non valido', async () => {
  expect(await reactivateIngredientAction('errato')).toMatchObject({ status: 'error' });
  expect(mocks.getIngredientById).not.toHaveBeenCalled();
  mocks.getIngredientById.mockResolvedValue({ ...ingredient, organizationId: 'altra' });
  expect(await reactivateIngredientAction(ingredient.id)).toMatchObject({ status: 'error' });
  expect(mocks.patchIngredient).not.toHaveBeenCalled();
});

it('riporta un errore senza confermare la riattivazione', async () => {
  mocks.patchIngredient.mockRejectedValue(new Error('Salvataggio non riuscito.'));
  expect(await reactivateIngredientAction(ingredient.id)).toEqual({ status: 'error', error: 'Salvataggio non riuscito.' });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
