// Consultazioni trasversali: i PARAMETRI che l'interprete passa alle letture (periodo, tipo di movimento,
// ingredienti, ricetta) e il filo delle domande consecutive. Nessun esito qui apre una proposta.
import { describe, expect, it } from 'vitest';
import { interpret, type Outcome, type PreviousTopic } from '../interpret';
import { CATALOG, TODAY } from './fixtures';

const run = (text: string, previous: PreviousTopic | null = null) => interpret(text, { today: TODAY, catalog: CATALOG, previous });
const read = (actionId: string, payload: Record<string, unknown>): Outcome => ({ type: 'read', draft: { actionId, payload } });
const WEEK = { from: '2026-11-30', to: '2026-12-02', label: 'questa settimana (da lunedì a oggi)' };
const LAST7 = { from: '2026-11-26', to: '2026-12-02', label: 'ultimi 7 giorni' };

describe('movimenti del periodo', () => {
  it.each([
    ['quanta farina ho usato questa settimana?', { ...WEEK, kind: 'usage', ingredientProductIds: ['i-farina'] }],
    ['quanto burro abbiamo consumato ieri?', { from: '2026-12-01', to: '2026-12-01', label: 'ieri', kind: 'usage', ingredientProductIds: ['i-burro'] }],
    ['cosa ho buttato?', { ...LAST7, kind: 'waste' }],
    ['quanto scarto abbiamo fatto oggi?', { from: TODAY, to: TODAY, label: 'oggi', kind: 'waste' }],
    ['ultimi movimenti del burro', { ...LAST7, kind: 'all', ingredientProductIds: ['i-burro'] }],
    ['quanto zucchero abbiamo usato negli ultimi 30 giorni?', { from: '2026-11-03', to: TODAY, label: 'ultimi 30 giorni', kind: 'usage', ingredientProductIds: ['i-zucchero'] }],
  ])('«%s»', (text, payload) => {
    expect(run(text)).toEqual([read('inventory.movements', payload)]);
  });

  it('una registrazione con la quantità resta una registrazione: «ho buttato 2 kg di burro»', () => {
    expect(run('ho buttato 2 kg di burro').map((o) => o.type)).toEqual(['write']);
  });

  it('«ho usato 2 kg di burro» non diventa un conteggio né un arrivo: si spiega come si registra', () => {
    const [out] = run('ho usato 2 kg di burro');
    expect(out).toMatchObject({ type: 'unknown', explained: true });
    expect(out.type === 'unknown' && out.said).toMatch(/conteggio/u);
  });

  it('domanda consecutiva: stesso periodo e stesso tipo, altro ingrediente', () => {
    const before: PreviousTopic = { actionId: 'inventory.movements', payload: { ...WEEK, kind: 'usage', ingredientProductIds: ['i-farina'] } };
    expect(run('e il burro?', before)).toEqual([read('inventory.movements', { ...WEEK, kind: 'usage', ingredientProductIds: ['i-burro'] })]);
    const stock: PreviousTopic = { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-farina'] } };
    expect(run('e quanta ne ho usata questa settimana?', stock)).toEqual([read('inventory.movements', { ...WEEK, kind: 'usage', ingredientProductIds: ['i-farina'] })]);
  });
});

describe('fornitore e prezzo di un ingrediente', () => {
  it.each([
    ['chi mi fornisce il burro?', ['i-burro']],
    ['da chi compro la farina?', ['i-farina']],
    ['quanto pago il burro e la farina?', ['i-burro', 'i-farina']],
    ['quanto costa il burro al kg?', ['i-burro']],
    ['qual è il prezzo dello zucchero?', ['i-zucchero']],
  ])('«%s»', (text, ids) => {
    expect(run(text)).toEqual([read('catalog.ingredient_info', { ingredientProductIds: ids })]);
  });

  it('il pronome riprende l\'ingrediente della domanda prima, solo se è ancora a catalogo', () => {
    const stock: PreviousTopic = { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-farina'] } };
    expect(run('e chi me la fornisce?', stock)).toEqual([read('catalog.ingredient_info', { ingredientProductIds: ['i-farina'] })]);
    const gone: PreviousTopic = { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-sparito'] } };
    expect(run('e chi me la fornisce?', gone).some((o) => o.type === 'read')).toBe(false);
    // Senza un ingrediente da riprendere chiede quale; la risposta breve completa la domanda.
    expect(run('e chi me la fornisce?')).toMatchObject([{ type: 'unknown', explained: true, topic: { actionId: 'catalog.ingredient_info', payload: {} } }]);
    expect(run('la farina', { actionId: 'catalog.ingredient_info', payload: {}, asked: true })).toEqual([read('catalog.ingredient_info', { ingredientProductIds: ['i-farina'] })]);
  });

  it('un prezzo da applicare da una fattura non è una consultazione del prezzo', () => {
    expect(run('aggiorna il prezzo del burro dalla fattura FT-12').some((o) => o.type === 'read' && o.draft.actionId === 'catalog.ingredient_info')).toBe(false);
    expect(run('applica i prezzi della fattura FT-12')).toMatchObject([{ type: 'write', draft: { actionId: 'documents.apply_prices' } }]);
  });
});

describe('ricette: scheda, elenco, margine', () => {
  it.each([
    ['cosa c\'è nella crostata?', 'recipes.view', { recipeId: 'r-crostata' }],
    ['quante porzioni fa una crostata?', 'recipes.view', { recipeId: 'r-crostata' }],
    ['che ricette abbiamo?', 'recipes.view', {}],
    ['che margine ho sulla brioche?', 'costs.recipe_margin', { recipeId: 'r-brioche' }],
    ['quanto mi rende la brioche?', 'costs.recipe_margin', { recipeId: 'r-brioche' }],
    ['quali ricette costano di più?', 'costs.recipe_margin', {}],
  ])('«%s»', (text, actionId, payload) => {
    expect(run(text)).toEqual([read(actionId, payload)]);
  });

  it('la domanda successiva sulla stessa ricetta: «e il margine?», «e cosa c\'è dentro?», «e quanto costa?»', () => {
    const card: PreviousTopic = { actionId: 'recipes.view', payload: { recipeId: 'r-crostata' } };
    expect(run('e il margine?', card)).toEqual([read('costs.recipe_margin', { recipeId: 'r-crostata' })]);
    expect(run('e quanto costa?', card)).toEqual([read('costs.recipe_change', { recipeId: 'r-crostata' })]);
    const margin: PreviousTopic = { actionId: 'costs.recipe_margin', payload: { recipeId: 'r-crostata' } };
    expect(run('e cosa c\'è dentro?', margin)).toEqual([read('recipes.view', { recipeId: 'r-crostata' })]);
    expect(run('e la brioche?', margin)).toEqual([read('costs.recipe_margin', { recipeId: 'r-brioche' })]);
  });

  it('nome ambiguo: chiede quale ricetta, a testo; la risposta breve completa la domanda', () => {
    const [ask] = run('che margine ho sui cornetti?');
    expect(ask).toMatchObject({ type: 'unknown', explained: true, topic: { actionId: 'costs.recipe_margin', payload: {} } });
    expect(ask.type === 'unknown' && ask.said).toMatch(/Cornetti vuoti.*Cornetti alla crema/u);
    expect(run('cornetti alla crema', { actionId: 'costs.recipe_margin', payload: {}, asked: true })).toEqual([read('costs.recipe_margin', { recipeId: 'r-cornetti-crema' })]);
  });

  it('fuori dal turno Analisi legge le vendite e rimanda al conto riservato al titolare', () => {
    const out = run('quanto abbiamo guadagnato oggi?');
    expect(out[0]).toEqual(read('sales.summary', { from: TODAY, to: TODAY, label: 'oggi' }));
    expect(out[1]).toMatchObject({ type: 'unknown', explained: true });
    expect(out[1].type === 'unknown' && out[1].said).toMatch(/titolare può consultare il risultato del periodo/u);
  });
});

describe('richieste che il registro serviva già e l\'interprete non raggiungeva', () => {
  it.each([
    ['cosa devo produrre oggi?', 'production.plan_view', { date: TODAY }],
    ['quante brioche devo fare domani?', 'production.plan_view', { date: '2026-12-03' }],
    ['il piano di domani è coperto dal magazzino?', 'production.requirements', { date: '2026-12-03' }],
    ['cosa devo ordinare per il piano di domani?', 'production.requirements', { date: '2026-12-03' }],
    ['chi ritira oggi?', 'bookings.query', { date: TODAY }],
    ['quali ingredienti sono finiti?', 'inventory.low_stock', {}],
    ['com\'è messo il magazzino?', 'inventory.low_stock', {}],
    ['cosa abbiamo sfornato oggi?', 'counter.remaining', {}],
    ['cosa ho ordinato a Molino?', 'orders.status', { supplierId: 's-molino' }],
    ['com\'è andata la settimana?', 'sales.summary', WEEK],
  ])('«%s»', (text, actionId, payload) => {
    expect(run(text)).toEqual([read(actionId, payload)]);
  });

  it('il banco è quello di oggi: una domanda su un altro periodo non riceve il banco di oggi', () => {
    for (const text of ['quante brioche abbiamo prodotto la settimana scorsa?', 'quante brioche la settimana scorsa?', 'cosa abbiamo sfornato ieri?']) {
      expect(run(text).some((o) => o.type === 'read' && o.draft.actionId === 'counter.remaining'), text).toBe(false);
    }
  });
});
