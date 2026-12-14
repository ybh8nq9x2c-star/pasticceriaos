// Le stesse frasi passano dal motore comune di Telegram e della conversazione web.
import { describe, expect, it } from 'vitest';
import { amendFrame, answerPending, interpret, type PreviousTopic } from '../interpret';
import { laboratoryTurn } from '../laboratory';
import type { Catalog } from '../frames';
import { CATALOG, TODAY } from './fixtures';
import { signature } from './outcome-signature';

const cream = {
  id: 'cream', name: 'Crema pasticcera', basePortions: 1, piecesPerBatch: null,
  preparation: { productId: 'internal-cream', unit: 'kg' as const },
};
const catalog: Catalog = {
  ...CATALOG, recipes: [...CATALOG.recipes, cream],
  ingredients: [...CATALOG.ingredients, { id: 'internal-cream', name: 'Base · Crema pasticcera', unit: 'kg', supplierId: null, unitPrice: 3 }],
};
const ctx = { catalog, today: TODAY };
const ask = (text: string, previous?: PreviousTopic) => interpret(text, { ...ctx, previous });
const allergens = (payload: Record<string, unknown> = {}) => ({ actionId: 'production.allergens', payload });
const bases = (payload: Record<string, unknown> = {}) => ({ actionId: 'production.preparations', payload });
const load = { actionId: 'production.make_preparation', payload: { recipeId: 'cream', doses: 2, actual: 8, unit: 'kg' } };
const lot = 'L-20261212-3F49A8B1-474A';

describe('Allergeni con ricette e materie prime dal nome simile', () => {
  const mixed: Catalog = {
    ...catalog,
    recipes: [...catalog.recipes, { ...catalog.recipes[0], id: 'cat', name: 'Crema Catalana' }],
    ingredients: [...catalog.ingredients, ...['Crema al limone', 'Crema diplomatica', 'Crema Chiboust']
      .map(name => ({ ...catalog.ingredients[0], id: name, name }))],
  };
  const query = (s: string, previous?: PreviousTopic, data = mixed) => interpret(s, { ...ctx, catalog: data, previous });
  it.each([
    ['Che allergeni ha Crema Catalana?', { recipeId: 'cat' }],
    ['Voglio gli allergeni della crema catalana. Avevo detto crema al limone per errore', { recipeId: 'cat' }],
    ['Che allergeni ha la crema diplomatica?', { ingredientProductId: 'Crema diplomatica' }],
    ['Che allergeni ha la crema al limone, anzi la crema diplomatica?', { ingredientProductId: 'Crema diplomatica' }],
    ['Allergeni della Crema Catalana lotto ' + lot, { recipeId: 'cat', lot }],
  ] as const)('conserva il nome completo · %s', (s, payload) => {
    expect(query(s)).toEqual([{ type: 'read', draft: allergens(payload) }]);
  });
  it('accetta il nome precisato in risposta e non sceglie in caso di omonimia', () => {
    const [which] = query('Che allergeni ha la crema?');
    expect(which).toMatchObject({ type: 'unknown', topic: allergens() });
    expect(query('Crema Catalana', { ...allergens(), asked: true })).toEqual([{ type: 'read', draft: allergens({ recipeId: 'cat' }) }]);
    const same = { ...mixed, ingredients: [...mixed.ingredients, { ...catalog.ingredients[0], id: 'other', name: 'Crema Catalana' }] };
    for (const phrase of ['Che allergeni ha Crema Catalana?', 'Allergeni della crema diplomatica, anzi crema catalana']) {
      expect(query(phrase, undefined, same)).toMatchObject([{ type: 'unknown', topic: allergens() }]);
    }
    expect(query('Allergeni della ricetta Crema Catalana', undefined, same)).toEqual([
      { type: 'read', draft: allergens({ recipeId: 'cat' }) },
    ]);
    expect(query('Allergeni dell’ingrediente Crema Catalana', undefined, same)).toEqual([
      { type: 'read', draft: allergens({ ingredientProductId: 'other' }) },
    ]);
  });
  it.each([
    'Allergeni della ricetta Crema diplomatica',
    'Allergeni della Crema catalana o della Crema diplomatica',
    'Che allergeni ha la crema catalana, anzi la crema al limone o la crema diplomatica?',
  ])('non sostituisce una scheda con un’altra · %s', s => {
    expect(query(s)).toMatchObject([{ type: 'unknown', topic: allergens() }]);
  });
});

describe('Allergeni, composizione e lotti', () => {
  it.each([
    ['Che allergeni ha la brioche?', { recipeId: 'r-brioche' }],
    ['La brioche può contenere tracce di latte?', { recipeId: 'r-brioche' }],
    ['La brioche contiene uova?', { recipeId: 'r-brioche' }],
    ['Allergeni della crema pasticcera', { recipeId: 'cream' }],
    ['Allergeni del latte intero', { ingredientProductId: 'i-latte' }],
    ['Che allergeni dichiara il fornitore del burro?', { ingredientProductId: 'i-burro' }],
    ['Allergeni e lotti di oggi', { today: true }],
    ['Etichette di oggi', { today: true, label: true }],
    ['Vorrei le etichette della brioche', { recipeId: 'r-brioche', label: true }],
    ['Mostrami gli allergeni della brioche di oggi', { recipeId: 'r-brioche', today: true }],
    ['Stampa etichetta lotto ' + lot.toLowerCase(), { lot, label: true }],
    ['Allergeni della brioche lotto ' + lot, { recipeId: 'r-brioche', lot }],
    ['sl-20261212-abc123ef', { lot: 'SL-20261212-ABC123EF' }],
  ] as const)('«%s» legge il soggetto giusto', (said, payload) => {
    const out = ask(said);
    expect(out).toEqual([{ type: 'read', draft: allergens(payload) }]);
    expect(laboratoryTurn(out)).toBe(true);
  });

  it('mantiene il contesto per le tracce e per la stampa, senza trasferire il lotto a una ricetta diversa', () => {
    expect(ask('e gli allergeni?', { actionId: 'recipes.view', payload: { recipeId: 'r-crostata' } })[0])
      .toMatchObject({ draft: allergens({ recipeId: 'r-crostata' }) });
    expect(ask('e le tracce?', allergens({ lot }))[0]).toMatchObject({ draft: allergens({ lot }) });
    expect(ask('e le tracce di latte?', allergens({ lot }))[0]).toMatchObject({ draft: allergens({ lot }) });
    expect(ask('stampa l’etichetta', allergens({ lot }))[0]).toMatchObject({ draft: allergens({ lot, label: true }) });
    expect(ask('e la brioche?', allergens({ lot }))).toEqual([{ type: 'read', draft: allergens({ recipeId: 'r-brioche' }) }]);
    expect(ask('il latte intero', { ...allergens(), asked: true })).toEqual([{ type: 'read', draft: allergens({ ingredientProductId: 'i-latte' }) }]);
  });

  it('un richiamo al lotto o ai prodotti di oggi mantiene il filtro per ricetta e giornata', () => {
    const filter = { recipeId: 'r-brioche', today: true };
    expect(ask('e le tracce?', allergens(filter))).toEqual([{ type: 'read', draft: allergens(filter) }]);
    expect(ask('stampa l’etichetta', allergens({ ...filter, lot }))).toEqual([
      { type: 'read', draft: allergens({ ...filter, lot, label: true }) },
    ]);
    const [missing] = ask('che allergeni ha questo lotto di brioche?');
    if (missing.type !== 'unknown' || !missing.topic) throw new Error(JSON.stringify(missing));
    expect(ask(lot, { ...missing.topic, asked: true })).toEqual([
      { type: 'read', draft: allergens({ recipeId: 'r-brioche', lot }) },
    ]);
  });

  it.each(['Allergeni della crostata lotto L-20261212-ABC', 'Allergeni dei cornetti?', 'Allergeni della torta mai vista',
    'Allergeni del lotto ' + lot + ' e SL-20261212-ABC123EF', 'Che allergeni ha questo lotto?', 'Cosa può mangiare chi è allergico al latte?'])
  ('«%s» chiede un riferimento preciso', said => {
    expect(ask(said).map(signature)).toEqual(['question:production.allergens']);
  });
});

describe('Preparazione e carico di una base', () => {
  it.each(['quanta crema pasticcera ho?', 'quanta base crema pasticcera mi resta?', 'quando scade la crema pasticcera?',
    'quanta crema ho ancora in frigo?'])('«%s» usa la scorta utilizzabile', said => {
    expect(ask(said)).toEqual([{ type: 'read', draft: bases({ recipeId: 'cream' }) }]);
  });

  it('il piano usa il giorno richiesto, il carico non lo eredita', () => {
    expect(ask('Quali semilavorati mancano per il piano di domani?')[0]).toMatchObject({
      type: 'read', draft: { actionId: 'production.requirements', payload: { date: '2026-12-03' } },
    });
    expect(interpret('ho preparato 2 dosi di crema pasticcera, ottenuti 8 kg', { ...ctx, defaultDay: '2026-12-03' })[0])
      .toMatchObject({ type: 'write', draft: load });
  });

  it.each(['Ho preparato 2 dosi di crema pasticcera, ottenuti 8 kg', 'Ho fatto 8 kg di crema pasticcera con 2 dosi',
    'Registra il semilavorato crema pasticcera, due dosi, otto chili'])('«%s» distingue dosi e resa', said => {
    const out = ask(said);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'write', draft: load });
    expect(laboratoryTurn(out)).toBe(true);
  });

  it('chiede il dato mancante, poi ammette la correzione di una sola quantità', () => {
    const [initial] = ask('Ho preparato 2 dosi di crema pasticcera');
    if (initial.type !== 'ask') throw new Error(JSON.stringify(initial));
    expect(initial.pending.field).toBe('base_actual');
    expect(answerPending(initial.pending, '8 kg di burro', ctx)).toBeNull();
    expect(answerPending(initial.pending, 'ho ordinato 2 kg', ctx)).toBeNull();
    const draft = answerPending(initial.pending, '8,5 kg', ctx);
    if (draft?.type !== 'write') throw new Error(JSON.stringify(draft));
    expect(draft.draft.payload.actual).toBe(8.5);
    expect(amendFrame(draft.frame, '8 kg', ctx)).toMatchObject({ type: 'write', draft: load });
    expect(amendFrame(draft.frame, '3 dosi', ctx)).toMatchObject({ draft: { payload: { doses: 3, actual: 8.5 } } });
  });

  it('consente di registrare una base indicando prima il nome e poi le quantità', () => {
    const [first] = ask('Registra un semilavorato');
    if (first.type !== 'ask') throw new Error(JSON.stringify(first));
    const picked = answerPending(first.pending, 'Crema pasticcera', ctx);
    if (picked?.type !== 'ask') throw new Error(JSON.stringify(picked));
    const doses = answerPending(picked.pending, '2', ctx);
    if (doses?.type !== 'ask') throw new Error(JSON.stringify(doses));
    expect(answerPending(doses.pending, '8', ctx)).toMatchObject({ type: 'write', draft: load });
  });

  it('la parola «base» non sceglie in automatico un prodotto interno', () => {
    const second = { ...cream, id: 'pastry', name: 'Frolla', preparation: { ...cream.preparation, productId: 'p' } };
    const kitchen = { ...ctx, catalog: {
      ...catalog, recipes: [...catalog.recipes, second],
      ingredients: [...catalog.ingredients, { ...catalog.ingredients.at(-1)!, id: 'p', name: 'Base · Frolla' }],
    } };
    for (const context of [ctx, kitchen]) {
      expect(interpret('Quali basi ho?', context)).toEqual([{ type: 'read', draft: bases() }]);
      expect(interpret('Registra una base', context)[0]).toMatchObject({ type: 'ask', pending: { field: 'base_recipe' } });
    }
  });

  it('accetta le dosi frazionarie anche per una base', () => {
    expect(ask('ho preparato 1,5 dosi di crema, ottenuti 8 kg')[0]).toMatchObject({
      type: 'write', draft: { payload: { doses: 1.5, actual: 8, unit: 'kg' } },
    });
  });

  it('una base senza nome univoco richiede la scelta', () => {
    const second = { ...cream, id: 'dark', name: 'Crema fondente', preparation: { ...cream.preparation, productId: 'dark-product' } };
    expect(interpret('ho preparato 2 dosi di crema, ottenuti 8 kg', {
      ...ctx, catalog: { ...catalog, recipes: [...catalog.recipes, second] },
    }).map(signature)).toEqual(['choice']);
  });

  it.each(['non ho preparato 2 dosi di crema, ottenuti 8 kg', 'ho preparato 2 dosi di crema, ottenuti -8 kg',
    'ho preparato 2 dosi di crema, 8 kg o 9 kg', 'ho preparato 2 dosi di crema da 8 kg',
    'ho preparato 2 dosi di crema da 3,5 kg', 'ho preparato 2 dosi di crema da quattro chili',
    'forse ho preparato una dose di crema, 8 kg', 'ho preparato 2 dosi di crema ieri, 8 kg',
    'ho preparato 2 dosi di crema con 8 kg di burro', 'ho preparato 1,00001 dosi di crema, ottenuti 8 kg',
    'ho preparato 2 dosi di crema, ottenuti 8 kg?', 'ho preparato 2 dosi di crema, ottenuti 8 kg per dose',
    'nel messaggio c’è scritto «ho preparato 2 dosi di crema, ottenuti 8 kg»'])
  ('«%s» non propone movimenti', said => {
    expect(ask(said).some(o => o.type === 'write')).toBe(false);
  });

  it('distingue la vendita a pezzi dal carico in magazzino anche per la stessa ricetta', () => {
    expect(ask('ho sfornato 2 dosi di crema pasticcera per il banco').map(signature)).toEqual(['propose:production.quick_produce']);
  });
});
