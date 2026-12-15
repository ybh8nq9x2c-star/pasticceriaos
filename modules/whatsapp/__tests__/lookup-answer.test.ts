// Le risposte delle consultazioni trasversali (handlers/lookup.ts): che cosa dicono e che cosa NON dicono.
// Finti sono solo i servizi di dominio; il formato, i limiti e le avvertenze sono quelli veri.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { catalog, inventory, reporting } = vi.hoisted(() => ({
  catalog: { listRecipes: vi.fn(), getRecipe: vi.fn(), getIngredient: vi.fn(), getPriceOrigins: vi.fn(), getPriceTimeline: vi.fn() },
  inventory: { listMovements: vi.fn() },
  reporting: { getRecipeCost: vi.fn(), getRecipeCosts: vi.fn(), getRecipeCostBreakdown: vi.fn() },
}));
vi.mock('@/modules/catalog/service', () => catalog);
vi.mock('@/modules/inventory/service', () => inventory);
vi.mock('@/modules/reporting/service', () => reporting);

import { NotFoundError } from '@/lib/errors';
import { ingredientInfo, movements, recipeMargin, recipeView } from '../handlers/lookup';
import { recipeCostChange } from '../handlers/insights';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

const ctx: ActionContext = { today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog: CATALOG, source: null, requestKey: '00000000-0000-4000-8000-000000000000' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const text = (lines: string[]) => lines.join('\n');
const notFound = () => new NotFoundError('non trovato');

beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_APP_URL', ''); });
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe('recipes.view — la scheda o l\'elenco delle ricette', () => {
  const crostata = {
    id: id(1), name: 'Crostata', basePortions: 8, isActive: true,
    ingredients: [
      { ingredientName: 'Zucchero', quantity: 0.2, unit: 'kg', sortOrder: 2 },
      { ingredientName: 'Farina 00', quantity: 0.4, unit: 'kg', sortOrder: 1 },
    ],
  };

  it('la scheda: porzioni e ingredienti per una dose, nell\'ordine della ricetta; il procedimento non c\'è e lo dice', async () => {
    catalog.getRecipe.mockResolvedValue(crostata);
    const out = text(await recipeView.answer({ recipeId: id(1) }, ctx));
    expect(out).toMatch(/^Crostata: 8 porzioni per dose\./u);
    expect(out.indexOf('Farina 00: 0,4 kg')).toBeLessThan(out.indexOf('Zucchero: 0,2 kg'));
    expect(out).toContain('Il procedimento non è un dato di BakeryOS');
    expect(out).toContain('Ricette › Crostata › Modifica');
  });

  it('con l\'indirizzo pubblico configurato il rimando diventa un link', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.test');
    catalog.getRecipe.mockResolvedValue(crostata);
    expect(text(await recipeView.answer({ recipeId: id(1) }, ctx))).toContain(`https://app.example.test/recipes/${id(1)}/edit`);
  });

  it('ricetta non attiva o senza ingredienti: lo dice', async () => {
    catalog.getRecipe.mockResolvedValue({ ...crostata, isActive: false, ingredients: [] });
    const out = text(await recipeView.answer({ recipeId: id(1) }, ctx));
    expect(out).toContain('Crostata (non attiva)');
    expect(out).toContain('Non ha ingredienti registrati');
  });

  it('una ricetta che la sessione non legge (altra pasticceria): «non trovata», non un guasto; un guasto resta un guasto', async () => {
    catalog.getRecipe.mockRejectedValueOnce(notFound());
    expect(await recipeView.answer({ recipeId: id(9) }, ctx)).toEqual(['Non trovo questa ricetta nella tua pasticceria.']);
    catalog.getRecipe.mockRejectedValueOnce(new Error('connessione persa'));
    await expect(recipeView.answer({ recipeId: id(9) }, ctx)).rejects.toThrow('connessione persa');
  });

  it('l\'elenco: solo le attive, limitato, e dice dove trovare il resto', async () => {
    catalog.listRecipes.mockResolvedValue(Array.from({ length: 45 }, (_, i) => ({ id: id(i), name: `Ricetta ${i}`, basePortions: 10, isActive: true })));
    const out = await recipeView.answer({}, ctx);
    expect(catalog.listRecipes).toHaveBeenCalledWith(true);
    expect(out[0]).toBe('Ricette attive (45):');
    expect(out.filter((l) => l.startsWith('• '))).toHaveLength(40);
    expect(out.at(-1)).toContain('altre 5');
  });

  it('nessuna ricetta attiva', async () => {
    catalog.listRecipes.mockResolvedValue([]);
    expect(text(await recipeView.answer({}, ctx))).toContain('Non ci sono ricette attive');
  });
});

describe('catalog.ingredient_info — fornitore e prezzo registrato', () => {
  it('fornitore, prezzo nell\'unità del prodotto e origine del prezzo', async () => {
    catalog.getIngredient.mockResolvedValue({ id: id(1), name: 'Burro', isActive: true, supplierName: 'Bianchi Latticini', unit: 'kg', unitPrice: 8.5 });
    catalog.getPriceOrigins.mockResolvedValue(new Map([[id(1), { label: 'dalla fattura FT-12 del 2 dicembre' }]]));
    const out = text(await ingredientInfo.answer({ ingredientProductIds: [id(1)] }, ctx));
    expect(out).toContain('Burro · fornitore Bianchi Latticini · prezzo registrato €8,50/kg · dalla fattura FT-12 del 2 dicembre.');
  });

  it('senza fornitore o senza prezzo: lo dice, con dove si assegna', async () => {
    catalog.getIngredient.mockResolvedValue({ id: id(2), name: 'Mandorle', isActive: true, supplierName: null, unit: 'kg', unitPrice: null });
    catalog.getPriceOrigins.mockResolvedValue(new Map());
    const out = text(await ingredientInfo.answer({ ingredientProductIds: [id(2)] }, ctx));
    expect(out).toContain('nessun fornitore assegnato (si assegna dal sito, in Ingredienti)');
    expect(out).toContain('nessun prezzo registrato');
  });

  it('l\'origine del prezzo che non si legge non toglie il prezzo; un ingrediente non leggibile è «non trovato»', async () => {
    catalog.getPriceOrigins.mockRejectedValue(new Error('lettura origine fallita'));
    catalog.getIngredient.mockImplementation(async (x: string) => {
      if (x === id(3)) throw notFound();
      return { id: x, name: 'Farina 00', isActive: true, supplierName: 'Molino Verdi', unit: 'kg', unitPrice: 0.9 };
    });
    const out = await ingredientInfo.answer({ ingredientProductIds: [id(1), id(3), id(1)] }, ctx);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('prezzo registrato €0,90/kg.');
    expect(out[1]).toBe('Non trovo questo ingrediente nella tua pasticceria.');
  });
});

describe('inventory.movements — i movimenti registrati di un periodo', () => {
  const week = { from: '2026-11-30', to: '2026-12-02', label: 'questa settimana (da lunedì a oggi)' };
  const mv = (n: number, ingredient: string, name: string, type: string, delta: number, unit = 'kg', day = '2026-12-01') =>
    ({ id: id(n), ingredientProductId: ingredient, ingredientName: name, movementType: type, quantityDelta: delta, unit, createdAt: `${day}T09:00:00Z` });

  it('consumi: somma per ingrediente nell\'unità di magazzino, con il servizio chiamato sul tipo e sul periodo', async () => {
    inventory.listMovements.mockResolvedValue([
      mv(1, 'f', 'Farina 00', 'production_usage', -1.5), mv(2, 'f', 'Farina 00', 'production_usage', -0.25), mv(3, 'b', 'Burro', 'production_usage', -0.5),
    ]);
    const out = await movements.answer({ ...week, kind: 'usage' }, ctx);
    expect(inventory.listMovements).toHaveBeenCalledWith({ ingredientProductId: undefined, movementType: 'production_usage', from: week.from, to: week.to }, 501);
    expect(out[0]).toBe('Consumi di produzione, questa settimana (da lunedì a oggi):');
    expect(out).toContain('• Burro: 0,5 kg (1 movimento)');
    expect(out).toContain('• Farina 00: 1,75 kg (2 movimenti)');
    expect(out.at(-1)).toMatch(/^Fonte: movimenti registrati/u);
  });

  it('scarti: dice che gli scarti del banco sono un altro registro', async () => {
    inventory.listMovements.mockResolvedValue([]);
    const out = text(await movements.answer({ ...week, kind: 'waste' }, ctx));
    expect(out).toContain('Scarti di materie prime, questa settimana (da lunedì a oggi): nessun movimento registrato.');
    expect(out).toContain('altro registro');
  });

  it('tutti i movimenti di un ingrediente: totali per tipo e gli ultimi movimenti', async () => {
    inventory.listMovements.mockResolvedValue([
      mv(1, 'b', 'Burro', 'purchase_receipt', 10, 'kg', '2026-12-02'), mv(2, 'b', 'Burro', 'production_usage', -0.5, 'kg', '2026-12-01'),
    ]);
    const out = await movements.answer({ ...week, kind: 'all', ingredientProductIds: ['00000000-0000-4000-8000-0000000000bb'] }, ctx);
    expect(out).toContain('• Burro · ricevimento: +10 kg (1 movimento)');
    expect(out).toContain('• Burro · produzione: -0,5 kg (1 movimento)');
    expect(out).toContain('Ultimi movimenti:');
  });

  it('mostra gli ultimi autori senza inventare nomi né esporre identificativi', async () => {
    inventory.listMovements.mockResolvedValue([
      { ...mv(1, id(1), 'Burro', 'purchase_receipt', 10), createdBy: 'altro-utente' },
      mv(2, id(1), 'Burro', 'production_usage', -0.5),
    ]);
    const out = text(await movements.answer({ to: TODAY, kind: 'all', ingredientProductIds: [id(1)], label: 'ultimi movimenti' }, ctx));
    expect(out).toContain('alle 10:00');
    expect(out).toContain("da un altro utente dell'organizzazione");
    expect(out).not.toContain('altro-utente');
    expect(out).toContain('autore non registrato');
    expect(inventory.listMovements).toHaveBeenCalledWith(expect.objectContaining({ from: undefined }), 5);
  });

  it('oltre il limite di lettura: i totali sono dichiarati PARZIALI', async () => {
    inventory.listMovements.mockResolvedValue(Array.from({ length: 501 }, (_, i) => mv(i, 'f', 'Farina 00', 'production_usage', -0.1)));
    const out = text(await movements.answer({ ...week, kind: 'usage' }, ctx));
    expect(out).toContain('PARZIALI');
    expect(out).toContain('500 moviment');
  });

  it('lo schema rifiuta un periodo rovesciato e un tipo sconosciuto', () => {
    expect(movements.schema.safeParse({ from: '2026-12-02', to: '2026-11-30', label: 'x', kind: 'usage' }).success).toBe(false);
    expect(movements.schema.safeParse({ ...week, kind: 'sale' }).success).toBe(false);
  });
});

describe('costs.recipe_margin — costo ingredienti, prezzo e margine', () => {
  it('il costo può variare per dose anche sotto il mezzo centesimo a porzione', async () => {
    catalog.getRecipe.mockResolvedValueOnce({ id: id(1), name: 'Pan Brioche', basePortions: 20 });
    reporting.getRecipeCostBreakdown.mockResolvedValueOnce([
      { ingredientProductId: id(2), ingredientName: 'Burro', lineCost: 2.9006, unitPrice: 2.9006, priceUnit: 'kg' },
    ]);
    catalog.getPriceTimeline.mockResolvedValueOnce([
      { ingredientProductId: id(2), unit: 'kg', recordedAt: '2026-09-10T09:00:00Z', unitPrice: 2.8673 },
      { ingredientProductId: id(2), unit: 'kg', recordedAt: '2026-12-01T09:00:00Z', unitPrice: 2.9006 },
    ]);
    catalog.getPriceOrigins.mockResolvedValueOnce(new Map());
    const out = text(await recipeCostChange.answer({ recipeId: id(1) }, ctx));
    expect(out).toContain('per dose da €2,8673 a €2,9006');
    expect(out).toContain('Burro');
    expect(out).not.toContain('invariato');
  });

  const base = { recipeId: id(1), name: 'Crostata', isActive: true, ingredientCount: 3, pricedIngredientCount: 3, costPerPortion: 0.62, sellPricePerPortion: 3.5, marginPct: 82.28 };

  it('una ricetta: costo per porzione, prezzo di vendita, margine; e che cosa il costo non conta', async () => {
    reporting.getRecipeCost.mockResolvedValue(base);
    const out = text(await recipeMargin.answer({ recipeId: id(1) }, ctx));
    expect(out).toContain('Crostata: costo ingredienti €0,62 a porzione, prezzo di vendita €3,50 → margine 82,3%.');
    expect(out).toContain('non conta lavoro, energia e confezioni');
  });

  it('costo incompleto o prezzo di vendita mancante: nessun margine inventato', async () => {
    reporting.getRecipeCost.mockResolvedValueOnce({ ...base, pricedIngredientCount: 2, costPerPortion: null, marginPct: null });
    expect(text(await recipeMargin.answer({ recipeId: id(1) }, ctx))).toContain('il costo non è completo (2 ingredienti con prezzo su 3)');
    reporting.getRecipeCost.mockResolvedValueOnce({ ...base, sellPricePerPortion: null, marginPct: null });
    const out = text(await recipeMargin.answer({ recipeId: id(1) }, ctx));
    expect(out).toContain('Il prezzo di vendita a porzione non è impostato');
    expect(out).not.toMatch(/margine \d/u);
  });

  it('ricetta non trovata', async () => {
    reporting.getRecipeCost.mockResolvedValue(null);
    expect(await recipeMargin.answer({ recipeId: id(1) }, ctx)).toEqual(['Non trovo questa ricetta nella tua pasticceria.']);
  });

  it('la classifica: solo attive e con costo completo, dal costo per porzione più alto; le incomplete sono contate a parte', async () => {
    reporting.getRecipeCosts.mockResolvedValue([
      { ...base, name: 'Brioche', costPerPortion: 0.3, marginPct: 70 },
      { ...base, name: 'Crostata' },
      { ...base, name: 'Torta vecchia', isActive: false, costPerPortion: 9 },
      { ...base, name: 'Cornetti', costPerPortion: null, marginPct: null },
    ]);
    const out = await recipeMargin.answer({}, ctx);
    expect(out[0]).toBe('Costo ingredienti per porzione, dal più alto (2 di 2):');
    expect(out[1]).toMatch(/^• Crostata: €0,62/u);
    expect(out[2]).toMatch(/^• Brioche: €0,30 · margine 70%/u);
    expect(text(out)).not.toContain('Torta vecchia');
    expect(text(out)).toContain('1 ricetta ha il costo incompleto');
  });
});
