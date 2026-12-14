import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const production = vi.hoisted(() => ({ getPlanForDate: vi.fn(), computePlanRequirements: vi.fn(async () => []) }));
vi.mock('@/modules/production/service', () => production);

import type { ActionContext } from '../contract';
import { planSet } from '../handlers/production';
import { amendFrame, answerPending, interpret, preserveOriginal } from '../interpret';
import { CATALOG, TODAY } from './fixtures';

const brioche = '00000000-0000-4000-8000-0000000000b1';
const cornetti = '00000000-0000-4000-8000-0000000000c1';
const catalog = { ...CATALOG, recipes: [{ ...CATALOG.recipes[0], id: brioche }, { ...CATALOG.recipes[1], id: cornetti }] };
const ctx: ActionContext = {
  today: TODAY, now: new Date(TODAY), userId: 'u', organizationId: 'o', catalog, source: null,
  requestKey: '00000000-0000-4000-8000-000000000000',
};
const plan = (batchCount = 3, piecesPerBatch = 20) => ({
  id: 'p', status: 'draft', items: [
    { recipeId: brioche, recipeName: 'Brioche', batchCount, piecesPerBatch, notes: null },
    { recipeId: cornetti, recipeName: 'Cornetti vuoti', batchCount: 4, piecesPerBatch: 12, notes: 'Banco' },
  ],
});
function proposal(text: string) {
  const outcomes = interpret(text, ctx);
  expect(outcomes).toMatchObject([{ type: 'write', draft: { actionId: 'production.plan_set' } }]);
  const [out] = outcomes;
  if (out.type !== 'write') throw Error(text);
  return { payload: planSet.schema.parse(out.draft.payload), frame: out.frame };
}

beforeEach(() => {
  vi.clearAllMocks();
  production.getPlanForDate.mockResolvedValue(plan());
});

describe('Piano di domani con 3 dosi di brioche e 4 di cornetti', () => {
  it.each([
    'Aggiungi una dose di brioche al piano di domani',
    'Per domani fai una dose in più di brioche',
    'Aumenta da 3 a 4 le dosi di brioche di domani',
    'Domani in totale 4 dosi di brioche, lascia invariati i cornetti',
    'Aggiungi 20 brioche al piano di domani',
    'Domani 4 dosi di brioche e 4 dosi di cornetti',
  ])('mantiene entrambe le righe con 4 dosi anche con Haiku attivo — %s', async text => {
    const { payload } = proposal(text);
    expect(preserveOriginal(text, interpret(text, ctx))).toBe(true);
    expect(payload.planDate).toBe('2026-12-03');
    const out = await planSet.preview(payload, ctx);
    expect(out).toMatchObject({ kind: 'ready', resolved: { mode: 'update', items: [
      { recipeId: brioche, batchCount: 4 }, { recipeId: cornetti, batchCount: 4, notes: 'Banco' },
    ] } });
    if (out.kind === 'ready' && payload.items[0].planChange === 'add') {
      expect(out.lines[0]).toContain('3 dosi + 1 dose = 4 dosi');
      expect(out.lines[0]).toContain('80 pezzi previsti');
    }
  });

  it.each([
    'Domani aumenta le brioche di una dose',
    'Aggiungi un’altra dose di brioche per domani',
  ])('riconosce una dose aggiuntiva — %s', async text => {
    const { payload } = proposal(text);
    expect(preserveOriginal(text, interpret(text, ctx))).toBe(true);
    expect(await planSet.preview(payload, ctx)).toMatchObject({ resolved: { items: [{ batchCount: 4 }, { batchCount: 4 }] } });
  });

  it('se manca la resa chiede solo le dosi in più e accetta un totale esplicito', () => {
    const [ask] = interpret('Aggiungi 2 crostate per domani', { today: TODAY, catalog: CATALOG });
    if (ask.type !== 'ask') throw Error('Manca la resa in pezzi');
    expect(ask.question).toContain('vuoi aggiungere');
    const reply = (text: string) => answerPending(ask.pending, text, { today: TODAY, catalog: CATALOG });
    expect(reply('2 dosi')).toMatchObject({ frame: { items: [{ amount: 2, planChange: 'add' }] } });
    expect(reply('4 dosi in totale')).toMatchObject({ frame: { items: [{ amount: 4 }] } });
    expect(reply('4 dosi in totale')).not.toHaveProperty('frame.items.0.planChange');
  });

  it('somma i pezzi prima di arrotondare e conserva le frazioni esplicite', async () => {
    const { payload } = proposal('Aggiungi 10 brioche e 10 brioche per domani');
    expect(await planSet.preview(payload, ctx)).toMatchObject({ resolved: { items: [{ batchCount: 4 }, { batchCount: 4 }] } });
    const half = proposal('Aggiungi 0,5 dosi di brioche per domani');
    expect(await planSet.preview(half.payload, ctx)).toMatchObject({ resolved: { items: [{ batchCount: 3.5 }, { batchCount: 4 }] } });
  });

  it('la correzione cambia la quantità aggiunta, salvo indicazione esplicita di un totale', () => {
    const { frame } = proposal('Aggiungi una dose di brioche per domani');
    expect(amendFrame(frame, '2 dosi', ctx)).toMatchObject({ frame: { items: [{ planChange: 'add', amount: 2 }] } });
    expect(amendFrame(frame, '2 dosi in totale', ctx)).toMatchObject({ frame: { items: [{ amount: 2 }] } });
    expect(amendFrame(frame, '2 dosi in totale', ctx)).not.toHaveProperty('frame.items.0.planChange');
  });

  it('rilegge la bozza senza mutare la richiesta. Da 3 a 4 si ferma se la base è cambiata', async () => {
    const { payload } = proposal('Aggiungi 20 brioche al piano di domani');
    const first = await planSet.preview(payload, ctx);
    production.getPlanForDate.mockResolvedValue(plan(5));
    const next = await planSet.preview(payload, ctx);
    expect(first).toMatchObject({ resolved: { items: [{ batchCount: 4 }, { batchCount: 4 }] } });
    expect(next).toMatchObject({ resolved: { items: [{ batchCount: 6 }, { batchCount: 4 }] } });
    const range = proposal('Aumenta da 3 a 4 le dosi di brioche di domani');
    expect(await planSet.preview(range.payload, ctx)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('5 dosi') });
    production.getPlanForDate.mockResolvedValue(plan(3, 10));
    expect(await planSet.preview(payload, ctx)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('resa') });
  });

  it('crea la bozza se manca e lascia intatto un totale già raggiunto', async () => {
    production.getPlanForDate.mockResolvedValueOnce(null);
    const add = proposal('Aggiungi 20 brioche al piano di domani');
    expect(await planSet.preview(add.payload, ctx)).toMatchObject({ resolved: { mode: 'create', items: [{ batchCount: 1 }] } });
    const total = proposal('Domani in totale 3 dosi di brioche');
    expect(await planSet.preview(total.payload, ctx)).toMatchObject({ kind: 'done' });
  });

  it.each([
    'Se aggiungo una dose di brioche al piano di domani?',
    'Non aggiungere 20 brioche al piano di domani',
    'Aggiungi in totale 4 dosi di brioche per domani',
    'Aggiungi -1 dose di brioche per domani',
    'Aumenta da 4 a 3 le dosi di brioche di domani',
  ])('non propone di scrivere — %s', text => {
    expect(interpret(text, ctx).some(o => o.type === 'write')).toBe(false);
  });
});
