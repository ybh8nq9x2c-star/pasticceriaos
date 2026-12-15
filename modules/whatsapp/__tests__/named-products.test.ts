import { describe, expect, it, vi } from 'vitest';
import { interpret, preserveOriginal } from '../interpret';
import { CTX } from './fixtures';
import { expiring, stock } from '../handlers/inventory';
import type { ActionContext } from '../contract';

vi.mock('server-only', () => ({}));
const { getExpiringBatches, getIngredientAnswer } = vi.hoisted(() => ({ getExpiringBatches: vi.fn(), getIngredientAnswer: vi.fn() }));
vi.mock('@/modules/inventory/service', () => ({ getExpiringBatches, getIngredientAnswer }));

const ingredient = (id: string, name: string) => ({ ...CTX.catalog.ingredients[0], id, name });
const catalog = {
  ...CTX.catalog,
  recipes: [...CTX.catalog.recipes, { ...CTX.catalog.recipes[0], id: 'r-pan', name: 'Pan Brioche' }],
  ingredients: [
    ...CTX.catalog.ingredients,
    ingredient('i-pan', 'Pan di Spagna'),
    ingredient('i-cacao', 'Pan di Spagna al cacao'),
    ingredient('i-centrifugato', 'Burro centrifugato 82% m.g.'),
  ],
};
const ctx: ActionContext = { ...CTX, catalog, now: new Date(CTX.today + 'T08:00:00Z'), userId: 'u', organizationId: 'o', source: null, requestKey: '00000000-0000-4000-8000-000000000000' };
const run = (text: string) => interpret(text, ctx);
const read = (actionId: string, payload: object) => ({ type: 'read', draft: { actionId, payload } });

describe('Telegram · ingredienti e ricette con la stessa parola iniziale', () => {
  it.each([
    'Quanti pezzi di Pan Brioche posso vendere adesso?',
    'Quanti Pan Brioche ho liberi al banco?',
    'Quanto Pan Brioche mi resta?',
  ])('«%s» legge solo il banco della ricetta', text => {
    const results = run(text);
    expect(results).toEqual([read('counter.remaining', { recipeIds: ['r-pan'] })]);
    expect(preserveOriginal(text, results)).toBe(true);
  });

  it.each([
    ['Quanto Pan di Spagna ho?', ['i-pan']],
    ['Quanto Pan di Spagna al cacao mi resta?', ['i-cacao']],
    ['Quanto Pan ho?', ['i-pan', 'i-cacao']],
    ['Quanto burro ho?', ['i-burro']],
    ['Quanto burro centrifugato ho?', ['i-centrifugato']],
    ['Quanto burro centrifugato 82 abbiamo?', ['i-centrifugato']],
  ] as const)('«%s» distingue il nome completo da un prefisso ambiguo', (text, ids) => {
    expect(run(text)).toEqual([read('inventory.stock', { ingredientProductIds: ids })]);
  });

  it.each([
    'Quanto burro centrifugato 82% m.g. ho in magazzino?',
    'Quanto burro centrifugato 82% m.g. mi resta?',
    'Quanto burro centrifugato 82% M. G. abbiamo?',
    'Quanto burro centrifugato 82% m g ho in magazzino?',
    'Quanto burro centrifugato 82% ho in magazzino?',
  ])('«%s» legge un solo ingrediente, anche con una sigla puntata', text => {
    const results = run(text);
    expect(results).toEqual([read('inventory.stock', { ingredientProductIds: ['i-centrifugato'] })]);
    expect(preserveOriginal(text, results)).toBe(true);
  });

  it('non risponde con il burro generico se la percentuale non corrisponde', () => {
    const text = 'Quanto burro centrifugato 83% m.g. ho in magazzino?';
    const results = run(text);
    expect(results).toMatchObject([{ type: 'unknown', explained: true, said: expect.stringMatching(/percentuale/) }]);
    expect(preserveOriginal(text, results)).toBe(true);
  });

  it('mantiene separate due domande dopo una sigla', () => {
    expect(run('Quanto burro centrifugato 82% m.g.? Quante brioche posso vendere?')).toEqual([
      read('inventory.stock', { ingredientProductIds: ['i-centrifugato'] }),
      read('counter.remaining', { recipeIds: ['r-brioche'] }),
    ]);
  });
});

describe('Telegram · lotti scaduti e scarti registrati', () => {
  it.each([
    'Quanti kg di burro sono già scaduti?',
    'Quanto burro è già scaduto?',
    'Quanto burro posso usare escludendo i lotti scaduti?',
  ])('«%s» legge il saldo e i lotti della voce esatta', text => {
    const results = run(text);
    expect(results).toMatchObject([read('inventory.stock', { ingredientProductIds: ['i-burro'], breakdown: true })]);
    expect(preserveOriginal(text, results)).toBe(true);
  });
  it('separa la storia degli scarti da una proposta di scarto', () => {
    expect(run('Quanto burro scaduto abbiamo già buttato?')).toMatchObject([
      read('inventory.movements', { ingredientProductIds: ['i-burro'], kind: 'waste' }),
    ]);
    expect(run('Ho buttato 2 kg di burro scaduto')).toMatchObject([
      { type: 'write', draft: { actionId: 'inventory.waste', payload: { ingredientProductId: 'i-burro', quantity: 2, reason: 'Scaduto' } } },
    ]);
  });

  const expired = { ingredientProductId: 'i-altro', ingredientName: 'Burro 82% m.g.', lotNumber: 'B1', quantityRemaining: 4.3, unit: 'kg', expiryDate: '2026-12-01' };
  const dueToday = { ...expired, ingredientProductId: 'i-burro', ingredientName: 'Burro', lotNumber: 'B2', expiryDate: CTX.today };
  it('mantiene separati i lotti scaduti delle altre voci dal saldo esatto', async () => {
    const [result] = run('Quanti kg di burro sono già scaduti?');
    if (result.type !== 'read') throw new Error('Lettura del saldo attesa');
    getIngredientAnswer.mockResolvedValueOnce({
      name: 'burro', unit: 'g', answer: { quantity: 1541 }, incoming: null,
      batches: { valid: [{ ...dueToday, quantityRemaining: 1541, unit: 'g' }], expired: [] },
    });
    getExpiringBatches.mockResolvedValueOnce([expired, dueToday, { ...expired, ingredientName: 'Uova' }]);
    const lines = await stock.answer(stock.schema.parse({ ...result.draft.payload,
      ingredientProductIds: ['00000000-0000-4000-8000-000000000001'] }), ctx);
    expect(lines).toMatchObject([
      expect.stringContaining('burro: 1541 g in magazzino'),
      expect.stringContaining('0 kg con scadenza superata. Lotti non scaduti · 1,541 kg'),
      expect.stringContaining('Lotti scaduti di altre voci'),
      expect.stringContaining('Burro 82% m.g. (lotto B1): 4,3 kg'),
      expect.stringMatching(/registro di magazzino, letto alle \d\d:\d\d/u),
    ]);
  });
  it('per la voce esatta indica numero e peso del singolo lotto scaduto', async () => {
    getIngredientAnswer.mockResolvedValueOnce({
      name: 'Burro', unit: 'kg', answer: { quantity: 4.3 }, incoming: null,
      batches: { valid: [], expired: [expired] },
    });
    getExpiringBatches.mockResolvedValueOnce([]);
    const lines = await stock.answer({ ingredientProductIds: ['i-burro'], breakdown: true, relatedExpired: true, weightUnit: 'g' }, ctx);
    expect(lines).toContainEqual(expect.stringContaining('4300 g con scadenza superata'));
    expect(lines).toContainEqual(expect.stringContaining('Burro (lotto B1): 4,3 kg'));
  });

  it('elenca i lotti già scaduti, esclusi quelli che scadono oggi', async () => {
    const text = 'Quali lotti sono già scaduti?';
    const results = run(text);
    expect(results).toEqual([read('inventory.expiring', { onlyExpired: true })]);
    expect(preserveOriginal(text, results)).toBe(true);
    getExpiringBatches.mockResolvedValueOnce([expired, dueToday]);
    const lines = await expiring.answer(expiring.schema.parse({ onlyExpired: true }), ctx);
    expect(lines).toHaveLength(2);
    expect(lines).toContainEqual(expect.stringContaining('Burro 82% m.g. (lotto B1): 4,3 kg'));
    expect(lines[1]).toContain('fuori dal catalogo attivo');
  });
  it('se non trova lotti già scaduti lo dice anche quando qualcuno scade oggi', async () => {
    getExpiringBatches.mockResolvedValueOnce([dueToday]);
    expect(await expiring.answer({ onlyExpired: true }, ctx)).toEqual(['Nessun lotto già scaduto con quantità residua.']);
  });
  it('mantiene separati i due gruppi nel riepilogo dei prossimi sette giorni', async () => {
    expect(run('Cosa scade nei prossimi 7 giorni?')).toEqual([read('inventory.expiring', {})]);
    getExpiringBatches.mockResolvedValueOnce([expired, dueToday]);
    const lines = await expiring.answer({}, ctx);
    expect(lines).toMatchObject([expect.stringContaining('Già scaduti'), expect.stringContaining('B1'), 'Scadono entro 7 giorni:', expect.stringContaining('B2')]);
    expect(run('Che lotto di burro ho usato?')).toMatchObject([{ type: 'unknown', explained: true, said: expect.stringContaining('tracciabilità') }]);
  });
});
