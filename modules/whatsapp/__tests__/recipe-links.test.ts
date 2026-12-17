import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../contract';
import type { Catalog, IngredientRef, RecipeDraft, RecipeRef } from '../frames';
import { importRecipe } from '../handlers/recipes';
import { exactRecipeProductId, resolveRecipeLines } from '../recipe-links';

const services = vi.hoisted(() => ({ listRecipes: vi.fn(), listIngredients: vi.fn(), importRecipes: vi.fn() }));
vi.mock('@/modules/catalog/service', () => services);
vi.mock('@/modules/recipe-import/service', () => services);

const flour: IngredientRef = {
  id: '00000000-0000-4000-8000-000000000001', name: 'Farina 00', unit: 'kg', supplierId: null, unitPrice: 1.2,
};
const paste = { ...flour, name: 'Base al limone', id: '00000000-0000-4000-8000-000000000002', unitPrice: null };
const cream: RecipeRef = {
  id: '00000000-0000-4000-8000-000000000003', name: 'Crema al limone', basePortions: 1,
  piecesPerBatch: null, preparation: { productId: paste.id, unit: paste.unit },
};
const catalog: Catalog = { ingredients: [flour, paste], recipes: [cream], suppliers: [] };

type Line = RecipeDraft['ingredients'][number];
const row = (name: string, changes: Partial<Line> = {}): Line =>
  ({ name, quantity: 75, unit: 'g', productId: null, rawText: name, ...changes });
const recipe = (...ingredients: Line[]): RecipeDraft => ({ name: 'Torta', basePortions: 6, notes: null, ingredients });

describe('Ingredienti e semilavorati nella ricetta', () => {
  it('associa solo un nome intero e lascia intatto il testo originale', () => {
    const draft = recipe(row('  farina  00 ', { productId: paste.id }));
    expect(resolveRecipeLines(draft, catalog)).toMatchObject({
      type: 'ready', recipe: { ingredients: [{ productId: flour.id, quantity: 75, unit: 'g' }] },
    });
    expect(draft.ingredients[0].productId).toBe(paste.id);
  });

  it.each(['Farina', 'Farina 0', 'Farina 00 senza glutine', 'Farina 00 Molino'])('non eredita un ID suggerito per «%s»', name => {
    const result = resolveRecipeLines(recipe(row(name, { productId: flour.id })), catalog);
    expect(result).toMatchObject({
      type: 'ask', index: 0, recipe: { ingredients: [{ productId: null }] },
      options: [{ value: flour.id }, { value: 'new' }],
    });
  });

  it('propone al massimo tre pulsanti distinguibili anche con nomi commerciali lunghi', () => {
    const products = ['A', 'B', 'C', 'D'].map(id => ({ ...flour, id, name: 'Farina per panificazione di tipo ' + id }));
    const result = resolveRecipeLines(recipe(row('Farina')), { ...catalog, ingredients: products });
    if (result.type !== 'ask') throw new Error('Scelta mancante');
    expect(result.options.length).toBeLessThanOrEqual(3);
    expect(new Set(result.options.map(o => o.label.slice(0, 20))).size).toBe(result.options.length);
    expect(result.question).toContain(products[1].name);
    expect(exactRecipeProductId(products[3].name, { ...catalog, ingredients: products })).toBe('D');
  });

  it('associa il prodotto della base e rifiuta la doppia dose dichiarata con i due nomi', () => {
    for (const name of [cream.name, paste.name]) {
      expect(exactRecipeProductId(name, catalog)).toBe(paste.id);
      expect(resolveRecipeLines(recipe(row(name)), catalog)).toMatchObject({
        type: 'ready', recipe: { ingredients: [{ productId: paste.id }] },
      });
    }
    expect(resolveRecipeLines(recipe(row(cream.name), row(paste.name)), catalog)).toMatchObject({ type: 'blocked' });
  });

  it('distingue il prodotto comprato dalla preparazione omonima senza usare l’ID della ricetta', () => {
    const both = { ...catalog, ingredients: [{ ...flour, name: cream.name }, paste] };
    expect(exactRecipeProductId(cream.name, both)).toBeNull();
    expect(resolveRecipeLines(recipe(row(cream.name)), both)).toMatchObject({
      type: 'ask', options: [{ value: flour.id }, { value: paste.id }],
    });
    expect(resolveRecipeLines(recipe(row(cream.name, { linkChoice: paste.id })), both)).toMatchObject({
      type: 'ready', recipe: { ingredients: [{ productId: paste.id }] },
    });
    expect(resolveRecipeLines(recipe(row(cream.name, { linkChoice: cream.id })), both)).toMatchObject({ type: 'ask' });
  });

  it('non crea un prodotto per una ricetta priva di base, anche se la scelta è superata', () => {
    const noBase = { ...catalog, recipes: [{ ...cream, preparation: undefined }] };
    for (const linkChoice of [undefined, 'new']) {
      const result = resolveRecipeLines(recipe(row(cream.name, { linkChoice })), noBase);
      if (result.type !== 'ask') throw new Error('Scelta mancante');
      expect(result.options.map(o => o.value)).not.toContain('new');
    }
  });

  it('chiede la creazione, controlla il nome una seconda volta e rifiuta i duplicati', () => {
    const fresh = row('Caffè', { linkChoice: 'new' });
    expect(resolveRecipeLines(recipe(row('Caffè')), catalog)).toMatchObject({ type: 'ask', options: [{ value: 'new' }] });
    expect(resolveRecipeLines(recipe(fresh), catalog)).toMatchObject({ type: 'ready', recipe: { ingredients: [{ productId: null }] } });
    expect(resolveRecipeLines(recipe(fresh, { ...fresh, name: 'CAFFE' }), catalog)).toMatchObject({ type: 'blocked' });
    expect(resolveRecipeLines(recipe(fresh), { ...catalog, ingredients: [{ ...flour, name: 'CAFFE' }] })).toMatchObject({
      type: 'ask', options: [{ value: flour.id }], question: expect.stringMatching(/cambiato/iu),
    });
  });

  it('non inventa dosi, porzioni, resa o procedimento', () => {
    const input = { ...recipe(row(flour.name, { quantity: null, unit: null })), basePortions: null };
    expect(resolveRecipeLines(input, catalog)).toMatchObject({
      type: 'ready', recipe: { basePortions: null, notes: null, ingredients: [{ quantity: null, unit: null }] },
    });
  });

  it.each([{ quantity: 0.00001 }, { quantity: 1000000 }, { unit: 'ml' as const }, { unit: 'pz' as const, linkChoice: paste.id }])(
    'impedisce una dose non registrabile %o', changes => {
      expect(resolveRecipeLines(recipe(row(flour.name, changes)), catalog)).toMatchObject({ type: 'blocked' });
    });
});

const ctx: ActionContext = {
  catalog, today: '2026-12-17', now: new Date('2026-12-17T10:00:00Z'), channel: 'telegram',
  source: null, userId: 'u', organizationId: 'o', requestKey: 'key',
};
const dose = { name: flour.name, quantity: 0.0001, unit: 'g' as const, productId: flour.id };
const input = { name: 'Torta', basePortions: 6, notes: 'Lasciare riposare.', ingredients: [dose] };
const newRow = { ...dose, name: 'Caffè', productId: null, linkChoice: 'new' };
function preview(c: Catalog, payload: Parameters<typeof importRecipe.preview>[0]) {
  services.listIngredients.mockResolvedValue(c.ingredients.map(i => ({
    ...i, isActive: true, isPreparation: c.recipes.some(r => r.preparation?.productId === i.id),
  })));
  return importRecipe.preview(payload, { ...ctx, catalog: c });
}

describe('Anteprima e conferma della ricetta', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    services.listRecipes.mockResolvedValue([]);
    services.listIngredients.mockResolvedValue([]);
  });

  it('accetta solo scelte coerenti e non apre altri campi nello schema', () => {
    for (const line of [{ ...dose, unitPrice: 2 }, { ...dose, linkChoice: paste.id }, { ...dose, linkChoice: 'new' },
      { ...newRow, linkChoice: undefined }, { ...dose, quantity: 0.00001 }]) {
      expect(importRecipe.schema.safeParse({ ...input, ingredients: [line] }).success).toBe(false);
    }
    expect(importRecipe.schema.safeParse({ ...input, ingredients: [dose, newRow] }).success).toBe(true);
  });

  it('mostra quattro decimali e le note, con nome, unità e preparazione nell’impronta', async () => {
    const line = { ...dose, name: 'Crema', linkChoice: paste.id, productId: paste.id };
    const payload = { ...input, ingredients: [line] };
    const first = await preview(catalog, payload);
    if (first.kind !== 'ready') throw new Error('Anteprima mancante');
    expect(first.lines.join('\n')).toMatch(/0,0001 g.*Crema.*Base al limone.*kg.*semilavorato.*Crema al limone/iu);
    expect(first.lines.join('\n')).toContain(input.notes);
    for (const c of [
      { ...catalog, ingredients: [{ ...paste, name: 'Base diversa' }] },
      { ...catalog, ingredients: [{ ...paste, unit: 'g' as const }], recipes: [{ ...cream, preparation: { productId: paste.id, unit: 'g' as const } }] },
      { ...catalog, recipes: [{ ...cream, name: 'Crema nuova' }] },
      { ...catalog, recipes: [] },
    ]) {
      const next = await preview(c, payload);
      if (next.kind !== 'ready') throw new Error('Anteprima mancante');
      expect(next.state).not.toEqual(first.state);
      expect(next.lines).not.toEqual(first.lines);
    }
    expect(services.importRecipes).not.toHaveBeenCalled();
  });

  it('blocca la scelta superata, il collegamento implicito errato e la base disattivata', async () => {
    const pending = { ...input, ingredients: [newRow] };
    await expect(preview({ ...catalog, ingredients: [{ ...flour, name: 'Caffè' }] }, pending)).resolves.toMatchObject({ kind: 'blocked' });
    await expect(preview(catalog, { ...input, ingredients: [{ ...dose, productId: paste.id }] })).resolves.toMatchObject({ kind: 'blocked' });
    services.listIngredients.mockResolvedValue([{ ...flour, isActive: true, isPreparation: true }]);
    await expect(importRecipe.preview(input, ctx)).resolves.toMatchObject({ kind: 'blocked' });
    expect(services.importRecipes).not.toHaveBeenCalled();
  });

  it('controlla anche ingredienti e ricette disattivati', async () => {
    const pending = { ...input, ingredients: [newRow] };
    services.listIngredients.mockResolvedValueOnce([{ name: 'CAFFE', isActive: false }]);
    await expect(importRecipe.preview(pending, ctx)).resolves.toMatchObject({ kind: 'blocked' });
    for (const name of ['CAFFE', 'TORTA']) {
      services.listRecipes.mockResolvedValueOnce([{ name, isActive: false }]);
      await expect(importRecipe.preview(pending, ctx)).resolves.toMatchObject({ kind: 'blocked' });
    }
    expect(services.listRecipes).toHaveBeenCalledWith(false);
    expect(services.listIngredients).toHaveBeenCalledWith(false);
  });

  it('passa solo ID prodotto e creazione esplicita al servizio, senza dedurre il costo dai prezzi assenti', async () => {
    const payload = { ...input, ingredients: [{ ...dose, name: cream.name, productId: paste.id }, newRow] };
    const shown = await preview(catalog, payload);
    if (shown.kind !== 'ready') throw new Error('Anteprima mancante');
    services.importRecipes.mockResolvedValue({ createdRecipes: 1, createdIngredients: 1,
      created: [{ id: 'saved', name: input.name, costPerPortion: null, costLabel: null }] });
    services.listRecipes.mockResolvedValue([{ id: 'saved', name: input.name, basePortions: 6, ingredientsCount: 2, piecesPerBatch: null }]);
    const receipt = await importRecipe.apply(shown.resolved, ctx);
    expect(services.importRecipes).toHaveBeenCalledWith({ recipes: [{ ...input, ingredients: [
      { quantity: 0.0001, unit: 'g', productId: paste.id }, { quantity: 0.0001, unit: 'g', createName: 'Caffè' },
    ] }] });
    expect(receipt.lines.join('\n')).toContain('Costo per porzione non disponibile');
    expect(receipt.lines.join('\n')).not.toContain('€');
  });

  it.each([['telegram', 'Telegram'], ['whatsapp', 'WhatsApp'], ['web', 'BakeryOS']] as const)(
    'mantiene il canale %s in assenza di note e riporta il costo letto dal servizio', async (channel, origin) => {
      const context = { ...ctx, channel };
      const shown = await preview(catalog, { ...input, notes: null });
      if (shown.kind !== 'ready') throw new Error('Anteprima mancante');
      services.importRecipes.mockResolvedValue({ createdRecipes: 1, createdIngredients: 0,
        created: [{ id: 'saved', name: input.name, costPerPortion: 1.24, costLabel: null }] });
      services.listRecipes.mockResolvedValue([{ id: 'saved', name: input.name, basePortions: 6, ingredientsCount: 1, piecesPerBatch: null }]);
      const receipt = await importRecipe.apply(shown.resolved, context);
      expect(services.importRecipes).toHaveBeenCalledWith({ recipes: [{
        ...input, notes: 'Importata da ' + origin, ingredients: [{ quantity: dose.quantity, unit: dose.unit, productId: flour.id }],
      }] });
      expect(receipt.lines.join('\n')).toContain('€1,24');
    });

  it('non invia al servizio un ID incoerente o una creazione non scelta', async () => {
    for (const bad of [{ ...dose, productId: paste.id }, { ...newRow, linkChoice: undefined }]) {
      await expect(importRecipe.apply({ ...input, ingredients: [bad] }, ctx)).rejects.toThrow(/collegament/iu);
    }
    expect(services.importRecipes).not.toHaveBeenCalled();
  });

  it('avvisa se il servizio ha già creato un ingrediente prima del fallimento', async () => {
    services.importRecipes.mockResolvedValue({ createdRecipes: 0, createdIngredients: 1, skipped: [{ name: input.name, reason: 'SQL' }] });
    await expect(importRecipe.apply({ ...input, ingredients: [newRow] }, ctx)).rejects.toThrow(/già creato nuovi ingredienti/iu);
    expect(services.importRecipes).toHaveBeenCalledTimes(1);
  });
});
