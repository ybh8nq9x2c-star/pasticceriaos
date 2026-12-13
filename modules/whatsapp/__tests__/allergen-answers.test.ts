import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allergenSummary, type LotLabel } from '@/modules/production/allergens';
import { allergens } from '../handlers/allergens';
import type { ActionContext } from '../contract';

const services = vi.hoisted(() => ({
  getDeclaration: vi.fn(), getRecipeAllergens: vi.fn(), recentLotLabels: vi.fn(), searchLotLabels: vi.fn(),
}));
vi.mock('@/modules/production/allergen-service', () => services);

const recipeId = '711ff4dc-9042-4581-8b84-e9cbbf66c715';
const ingredientProductId = 'a54dc648-695a-434e-959d-41493f450d20';
const today = '2026-12-13';
const ctx: ActionContext = {
  today, now: new Date(today), source: null, requestKey: 'key', userId: 'user', organizationId: 'org',
  catalog: {
    recipes: [{ id: recipeId, name: 'Cornetto', piecesPerBatch: 10, basePortions: 10 }],
    ingredients: [{ id: ingredientProductId, name: 'Burro', unit: 'kg', supplierId: null, unitPrice: 5 }],
    suppliers: [],
  },
};
const sheet = {
  contains: ['milk'], traces: ['hazelnut'], source: 'Caseificio, revisione 1', composition: 'Panna di latte',
  reviewedAt: today, revision: ingredientProductId, stale: false,
};
const code = 'L-20261213-0ACCC128-CFA4';
const baseCode = 'SL-20261213-BBBB4321';
const lot: LotLabel = {
  id: 'lot', recipeId, lot: code, name: 'Cornetto', kind: 'finished', producedOn: today, expiresOn: today,
  contains: ['Latte'], traces: ['Nocciole'], issues: [],
  ingredients: [{ name: 'Burro', composition: sheet.composition, contains: ['Latte'], traces: ['Nocciole'] }],
};

async function answer(query: unknown) {
  const result = await allergens.answer(allergens.schema.parse(query), ctx);
  return (Array.isArray(result) ? result : result.lines).join('\n');
}

beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.test/'); });
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

describe('production.allergens', () => {
  it('è una lettura per tutti i ruoli e rifiuta input dubbi o estranei', () => {
    expect(allergens.kind).toBe('read');
    expect(allergens.roles).toEqual(['owner', 'baker', 'viewer']);
    for (const q of [{}, { ingredientProductId, recipeId }, { ingredientProductId, lot: code },
      { lot: 'L-?...' }, { lot: code, organizationId: 'altra' }, { recipeId, print: true }]) {
      expect(allergens.schema.safeParse(q).success).toBe(false);
    }
  });

  it('legge dalla ricetta i semilavorati e distingue le tracce. Per il vassoio chiede il codice', async () => {
    services.getRecipeAllergens.mockResolvedValue(allergenSummary([
      { kind: 'recipe', id: recipeId, name: 'Cornetto', revision: recipeId, traces: [] },
      { kind: 'recipe', id: ingredientProductId, name: 'Crema', revision: recipeId, traces: ['milk', 'almond'] },
      { kind: 'ingredient', id: ingredientProductId, name: 'Burro', ...sheet },
    ]));
    const text = await answer({ recipeId });
    expect(text).toContain('Ricetta attuale');
    expect(text).toContain('Contiene Latte');
    expect(text).toContain('Può contenere tracce di Mandorle, Nocciole');
    expect(text).toContain('Burro · contiene Latte · possibili tracce di Nocciole');
    expect(text).toContain('codice completo');
    expect(text).toContain(`/recipes/${recipeId}#titolo-allergeni`);
    expect(services.recentLotLabels).not.toHaveBeenCalled();
  });

  it('riconosce una base anche dal suo prodotto di magazzino e indica le verifiche mancanti', async () => {
    const base = { ...ctx.catalog.recipes[0], preparation: { productId: ingredientProductId, unit: 'kg' as const } };
    services.getRecipeAllergens.mockResolvedValue({
      contains: ['Latte'], traces: [], issues: ['Mandorle · scheda da aggiornare'], ingredients: lot.ingredients,
    });
    const text = JSON.stringify(await allergens.answer({ ingredientProductId }, {
      ...ctx, catalog: { ...ctx.catalog, recipes: [base] },
    }));
    expect(text).toContain('Dati incompleti');
    expect(text).toContain('Mandorle · scheda da aggiornare');
    expect(text).toContain('Contiene Latte');
    expect(services.getDeclaration).not.toHaveBeenCalled();
    expect(services.getRecipeAllergens).toHaveBeenCalledWith(recipeId);
  });

  it('rende leggibili le voci e la fonte della materia prima', async () => {
    services.getDeclaration.mockResolvedValue(sheet);
    const text = await answer({ ingredientProductId });
    expect(text).toContain('Burro');
    expect(text).toContain('Contiene Latte');
    expect(text).toContain('Può contenere tracce di Nocciole');
    expect(text).toContain(sheet.composition);
    expect(text).toContain(sheet.source);
  });

  it('sospende la lettura di una scheda da aggiornare, assente o con codici ignoti', async () => {
    for (const data of [null, { ...sheet, stale: true }, { ...sheet, reviewedAt: null }, { ...sheet, traces: ['ignoto'] }]) {
      services.getDeclaration.mockResolvedValue(data);
      const text = await answer({ ingredientProductId });
      expect(text).toContain('Verifica gli allergeni con il laboratorio');
      expect(text).not.toContain('Nocciole');
      expect(text).not.toContain(sheet.composition);
    }
  });

  it('non deduce l’assenza di allergeni da una dichiarazione senza voci', async () => {
    services.getDeclaration.mockResolvedValue({ ...sheet, contains: [], traces: [] });
    expect(await answer({ ingredientProductId })).toContain('non certifica l’assenza di allergeni');
  });

  it.each([code, baseCode])('legge la scheda storica %s e rimanda alla stampa del solo lotto richiesto', async lotCode => {
    services.searchLotLabels.mockResolvedValue([{ ...lot, lot: lotCode, kind: lotCode === baseCode ? 'base' : 'finished' }]);
    const text = await answer({ lot: lotCode.toLowerCase(), label: true });
    expect(services.searchLotLabels).toHaveBeenCalledWith(lotCode);
    expect(text).toContain(lotCode === baseCode ? 'Semilavorato' : 'Prodotto finito');
    expect(text).toContain('Scadenza 13/12/2026');
    expect(text).toContain('Contiene Latte');
    expect(text).toContain('tracce di Nocciole');
    expect(text).toContain('Burro · Panna di latte');
    expect(text).toContain(`https://app.example.test/production?lotto=${lotCode}#etichette`);
    expect(services.getRecipeAllergens).not.toHaveBeenCalled();
    expect(services.getDeclaration).not.toHaveBeenCalled();
  });

  it('non avvia la stampa in caso di lotto scaduto, incompleto o senza data', async () => {
    for (const problem of [{ expiresOn: '2026-12-12' }, { issues: ['Crema · lotto mancante'] }, { expiresOn: null }]) {
      services.searchLotLabels.mockResolvedValue([{ ...lot, ...problem }]);
      const text = await answer({ lot: code, label: true });
      expect(text).toContain('Stampa bloccata');
      expect(text).toMatch(/Lotto scaduto|Dati incompleti|Scadenza da verificare/);
      expect(text).not.toContain('Stampa etichetta');
      expect(text).not.toContain('?lotto=');
    }
  });

  it('non ripiega sulla ricetta né su un altro lotto quando manca una corrispondenza', async () => {
    for (const result of [[], [{ ...lot, recipeId: ingredientProductId }], [{ ...lot, producedOn: '2026-12-12' }]]) {
      services.searchLotLabels.mockResolvedValue(result);
      const text = await answer({ lot: code, recipeId, today: true });
      expect(text).toContain('Non trovo un lotto');
      expect(text).not.toContain('Nocciole');
    }
    expect(services.getRecipeAllergens).not.toHaveBeenCalled();
    expect(services.recentLotLabels).not.toHaveBeenCalled();
  });

  it('distingue i lotti di oggi e mantiene la dichiarazione di ciascuno', async () => {
    services.recentLotLabels.mockResolvedValue([lot, { ...lot, lot: baseCode, kind: 'base', name: 'Crema', traces: ['Mandorle'] }]);
    const text = await answer({ today: true });
    expect(services.recentLotLabels).toHaveBeenCalledWith({ producedOn: today });
    expect(text).toContain('Lotti prodotti oggi');
    expect(text.indexOf(code)).toBeLessThan(text.indexOf('Nocciole'));
    expect(text.indexOf('Nocciole')).toBeLessThan(text.indexOf(baseCode));
    expect(text.indexOf(baseCode)).toBeLessThan(text.indexOf('Mandorle'));
  });

  it('chiede le etichette specifiche di una ricetta e segnala quando l’elenco è parziale', async () => {
    services.recentLotLabels.mockResolvedValue(Array.from({ length: 10 }, (_, n) => ({ ...lot, lot: 'L-' + n })));
    const text = await answer({ recipeId, label: true });
    expect(services.recentLotLabels).toHaveBeenCalledWith({ recipeId });
    expect(text).toContain('Elenco parziale');
    expect(text).toContain('L-0');
    expect(text).not.toContain('L-9');
    expect(text.length).toBeLessThan(4000);
  });

  it('distingue il registro vuoto dal guasto e non costruisce indirizzi senza una base pubblica', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    services.recentLotLabels.mockResolvedValue([]);
    const text = await answer({ label: true });
    expect(text).toContain('Nessun lotto registrato');
    expect(text).not.toContain('http');
    services.recentLotLabels.mockRejectedValue(new Error('guasto'));
    await expect(answer({ label: true })).rejects.toThrow('guasto');
  });
});
