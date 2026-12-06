import { describe, expect, it } from 'vitest';
import { recipeCoverage, sharedStock, type CoverageRecipe } from '../coverage';

const farina = { id: 'farina', name: 'Farina 00', unit: 'kg' as const };
const burro = { id: 'burro', name: 'Burro', unit: 'kg' as const };
const uova = { id: 'uova', name: 'Uova', unit: 'pz' as const };
const latte = { id: 'latte', name: 'Latte', unit: 'l' as const };

const crostata: CoverageRecipe = {
  id: 'crostata', name: 'Crostata',
  ingredients: [
    { quantity: 500, unit: 'g', product: farina },
    { quantity: 250, unit: 'g', product: burro },
    { quantity: 3, unit: 'pz', product: uova },
  ],
};
const stock = (rows: Record<string, number>) => new Map(Object.entries(rows));
const line = (c: ReturnType<typeof recipeCoverage>, id: string) => c.lines.find((l) => l.ingredientProductId === id)!;

describe('recipeCoverage', () => {
  it('coperta: una dose intera, con il numero di dosi che il saldo regge', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 2, burro: 0.6, uova: 12 }));
    expect(c.status).toBe('covered');
    expect(c.maxBatches).toBe(2); // burro: 0,6 / 0,25
    expect(line(c, 'farina')).toMatchObject({ status: 'covered', required: 0.5, stock: 2, missing: 0, unit: 'kg' });
  });

  it('il saldo esattamente uguale al fabbisogno copre la dose', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 0.5, burro: 0.25, uova: 3 }));
    expect(c.status).toBe('covered');
    expect(c.maxBatches).toBe(1);
  });

  it('quantità insufficiente: dice quanto manca, nell\'unità di magazzino', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 2, burro: 0.1, uova: 12 }));
    expect(c.status).toBe('short');
    expect(line(c, 'burro')).toMatchObject({ status: 'short', required: 0.25, stock: 0.1, missing: 0.15 });
    expect(c.lines[0].ingredientProductId).toBe('burro'); // le mancanze in testa
    expect(c.maxBatches).toBe(0);
  });

  it('le dosi richieste moltiplicano il fabbisogno', () => {
    const c = recipeCoverage(crostata, 3, stock({ farina: 2, burro: 0.6, uova: 12 }));
    expect(c.status).toBe('short');
    expect(line(c, 'burro')).toMatchObject({ required: 0.75, missing: 0.15 });
    expect(line(c, 'farina')).toMatchObject({ status: 'covered', required: 1.5 });
    expect(c.maxBatches).toBe(2);
  });

  it('saldo zero registrato: manca tutto il fabbisogno', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 2, burro: 0, uova: 12 }));
    expect(line(c, 'burro')).toMatchObject({ status: 'short', stock: 0, missing: 0.25 });
  });

  it('saldo negativo: indisponibile, manca l\'intero fabbisogno e non il fabbisogno più il debito', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 2, burro: -4, uova: 12 }));
    expect(c.status).toBe('short');
    expect(line(c, 'burro')).toMatchObject({ status: 'negative', stock: -4, required: 0.25, missing: 0.25 });
    expect(c.maxBatches).toBe(0);
  });

  it('saldo mai registrato: sconosciuto, non «manca» e non «coperto»', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 2, burro: 0.6 }));
    expect(c.status).toBe('undetermined');
    expect(line(c, 'uova')).toMatchObject({ status: 'unknown_balance', stock: null, missing: null, required: 3 });
    expect(c.maxBatches).toBeNull();
  });

  it('una mancanza certa prevale su un saldo sconosciuto', () => {
    const c = recipeCoverage(crostata, 1, stock({ farina: 2, burro: 0.1 }));
    expect(c.status).toBe('short');
    expect(c.lines.map((l) => l.status)).toEqual(['short', 'unknown_balance', 'covered']);
  });

  it('unità incompatibile: nessun totale, la ricetta non risulta coperta', () => {
    const odd: CoverageRecipe = { id: 'r', name: 'Crema', ingredients: [{ quantity: 2, unit: 'pz', product: latte }, { quantity: 100, unit: 'g', product: farina }] };
    const c = recipeCoverage(odd, 1, stock({ latte: 50, farina: 9 }));
    expect(c.status).toBe('undetermined');
    expect(line(c, 'latte')).toMatchObject({ status: 'unit_incompatible', required: null, missing: null, recipeUnit: 'pz', stock: 50 });
    expect(c.maxBatches).toBeNull();
  });

  it('due righe sullo stesso ingrediente si sommano PRIMA del confronto', () => {
    const twice: CoverageRecipe = {
      id: 'r', name: 'Frolla',
      ingredients: [{ quantity: 300, unit: 'g', product: burro }, { quantity: 0.3, unit: 'kg', product: burro }],
    };
    // 0,5 kg coprono ciascuna riga da sola (0,3) ma non la somma (0,6).
    const c = recipeCoverage(twice, 1, stock({ burro: 0.5 }));
    expect(c.lines).toHaveLength(1);
    expect(c.lines[0]).toMatchObject({ status: 'short', required: 0.6, missing: 0.1 });
    expect(c.status).toBe('short');
  });

  it('una riga convertibile e una no sullo stesso ingrediente: non si dà un totale parziale', () => {
    const mixed: CoverageRecipe = {
      id: 'r', name: 'Frolla',
      ingredients: [{ quantity: 300, unit: 'g', product: burro }, { quantity: 1, unit: 'pz', product: burro }],
    };
    const c = recipeCoverage(mixed, 1, stock({ burro: 5 }));
    expect(c.lines[0]).toMatchObject({ status: 'unit_incompatible', required: null });
    expect(c.status).toBe('undetermined');
  });

  it('ricetta incompleta: senza righe, con una riga illeggibile o con una dose non positiva', () => {
    expect(recipeCoverage({ id: 'r', name: 'Vuota', ingredients: [] }, 1, stock({}))).toMatchObject({ status: 'incomplete', incompleteReason: 'no_ingredients', lines: [], maxBatches: null });
    expect(recipeCoverage({ id: 'r', name: 'Rotta', ingredients: [{ quantity: 1, unit: 'kg', product: farina }, { quantity: 1, unit: 'kg', product: null }] }, 1, stock({ farina: 9 })))
      .toMatchObject({ status: 'incomplete', incompleteReason: 'unreadable_line' });
    expect(recipeCoverage({ id: 'r', name: 'Zero', ingredients: [{ quantity: 0, unit: 'kg', product: farina }] }, 1, stock({ farina: 9 })))
      .toMatchObject({ status: 'incomplete', incompleteReason: 'invalid_quantity' });
    expect(recipeCoverage(crostata, 0, stock({ farina: 9, burro: 9, uova: 9 })).status).toBe('incomplete');
  });
});

describe('sharedStock', () => {
  const brioche: CoverageRecipe = { id: 'brioche', name: 'Brioche', ingredients: [{ quantity: 400, unit: 'g', product: burro }, { quantity: 1, unit: 'l', product: latte }] };
  const biscotti: CoverageRecipe = { id: 'biscotti', name: 'Biscotti', ingredients: [{ quantity: 2, unit: 'pz', product: uova }] };

  it('due ricette coperte una per una che insieme superano il saldo', () => {
    const s = stock({ farina: 2, burro: 0.5, uova: 12, latte: 3 });
    const shared = sharedStock([recipeCoverage(crostata, 1, s), recipeCoverage(brioche, 1, s), recipeCoverage(biscotti, 1, s)]);
    expect(shared.map((x) => x.ingredientName)).toEqual(['Burro', 'Uova']);
    expect(shared[0]).toMatchObject({ recipeNames: ['Crostata', 'Brioche'], exceeds: true }); // 0,25 + 0,4 > 0,5
    expect(shared[1]).toMatchObject({ recipeNames: ['Crostata', 'Biscotti'], exceeds: false });
  });

  it('nessuna scorta in comune, oppure ricette non coperte: nessun avviso', () => {
    const s = stock({ burro: 5, latte: 5, uova: 12 });
    expect(sharedStock([recipeCoverage(brioche, 1, s), recipeCoverage(biscotti, 1, s)])).toEqual([]);
    // La crostata non è coperta (farina sconosciuta): il suo burro non conta fra le scorte contese.
    expect(sharedStock([recipeCoverage(crostata, 1, s), recipeCoverage(brioche, 1, s)])).toEqual([]);
  });
});
