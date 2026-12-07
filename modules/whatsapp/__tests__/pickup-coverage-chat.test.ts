// «Ho coperto tutti i ritiri di domani mattina?» in chat: dalla frase alla consultazione dei ritiri per fascia,
// l'offerta «Simula 1 dose in più» verso la simulazione del piano (la stessa di «Cosa riesco a produrre?») e
// l'anteprima con i ritiri coperti e i pezzi in più per il banco. Finti solo i servizi; calcolo e testi veri.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { production, customers } = vi.hoisted(() => ({
  production: { loadSimulationWorld: vi.fn(), createPlan: vi.fn(), updatePlan: vi.fn(), getPlanForDate: vi.fn(), getPickupCoverage: vi.fn() },
  customers: { getPickupSummary: vi.fn(), getCustomerOrder: vi.fn(), getCustomerOrdersForDate: vi.fn(), listCustomerOrders: vi.fn(), assignItemRecipe: vi.fn(), changeCustomerOrderStatus: vi.fn(), createCustomerOrder: vi.fn() },
}));
vi.mock('@/modules/production/service', () => production);
vi.mock('@/modules/customers/service', () => customers);

import { pickupCoverage, type CoverageOrder } from '@/modules/production/pickup-coverage';
import type { SimWorld } from '@/modules/production/simulation';
import { interpret } from '../interpret';
import { assignRecipe, coverageRead } from '../handlers/bookings';
import { checkSchema, planCheck, type CheckPayload } from '../handlers/simulation';
import { runRead } from '../registry';
import type { ActionContext, ReadAnswer } from '../contract';
import type { Catalog } from '../frames';
import { CATALOG, TODAY } from './fixtures';

const TOMORROW = '2026-12-03'; // TODAY è mercoledì 2 dicembre
const B = '00000000-0000-4000-8000-0000000000b1';
const BURRO = '00000000-0000-4000-8000-0000000000e1';
const catalog: Catalog = { ...CATALOG, recipes: [{ id: B, name: 'Brioche', basePortions: 20, piecesPerBatch: 20 }, ...CATALOG.recipes.filter((r) => r.name !== 'Brioche')] };
const run = (text: string) => interpret(text, { today: TODAY, catalog, previous: null });
const ctx: ActionContext = { today: TODAY, now: new Date(`${TODAY}T16:00:00Z`), userId: 'u', organizationId: 'o', catalog, source: null, requestKey: '00000000-0000-4000-8000-000000000001' };

const o = (id: string, customerName: string, pickupTime: string, status: CoverageOrder['status'], quantity: number): CoverageOrder =>
  ({ id, customerName, pickupTime, status, items: [{ id: `${id}-i`, recipeId: B, description: 'Brioche', quantity }] });
/** I ritiri dell'accettazione: 72 brioche entro le 9, un'annullata; il piano di domani ne ha 60 (3 dosi da 20). */
const ACCEPTANCE: CoverageOrder[] = [
  o('o1', 'Bar Centrale', '07:30:00', 'confirmed', 30), o('o2', 'Hotel Roma', '08:00:00', 'confirmed', 24),
  o('o3', 'Sig.ra Bianchi', '08:30:00', 'confirmed', 12), o('o4', 'Sig. Verdi', '09:00:00', 'pending', 6),
  o('o6', 'Sig. Neri', '08:00:00', 'cancelled', 20),
];
const coverageOf = (until: string | null, orders = ACCEPTANCE) => pickupCoverage({
  date: TOMORROW, until, orders, recipes: [{ id: B, name: 'Brioche', piecesPerBatch: 20 }], produced: {},
  plan: { id: 'plan-1', status: 'draft', items: [{ recipeId: B, batches: 3, postedBatches: 0 }] },
});

afterEach(() => vi.clearAllMocks());

describe('dalla frase alla consultazione dei ritiri', () => {
  it.each([
    ['Ho coperto tutti i ritiri di domani mattina?', '12:00'],
    ['ho coperto i ritiri di domani entro le 9?', '09:00'],
    ['i ritiri di domani mattina sono coperti?', '12:00'],
    ['bastano le brioche per i ritiri di domani fino alle 9:30?', '09:30'],
    ['i ritiri di domani sono coperti?', null],
  ])('«%s» → bookings.coverage di domani, fino a %s', (text, until) => {
    const out = run(text);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'read', draft: { actionId: 'bookings.coverage', payload: { date: TOMORROW, until } } });
  });

  it('l\'elenco dei ritiri resta l\'elenco', () => {
    expect(run('che ritiri ho domani?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'bookings.query' } });
  });
});

describe('bookings.coverage — risposta per fascia e offerta della simulazione', () => {
  it('accettazione: 12 da pianificare, «Simula 1 dose in più» con il piano intero (Brioche 4 dosi, sostituisce)', async () => {
    production.getPickupCoverage.mockResolvedValue(coverageOf('12:00'));
    const answer = await coverageRead.answer({ date: TOMORROW, until: '12:00' }, ctx) as ReadAnswer;
    expect(production.getPickupCoverage).toHaveBeenCalledWith({ date: TOMORROW, until: '12:00' });
    expect(answer.lines[0]).toBe('Ritiri di domani, giovedì 3 dicembre, fino alle 12: non tutti coperti dal piano.');
    expect(answer.lines.join('\n')).toMatch(/Restano da pianificare 12 brioche\./u);
    expect(answer.offers).toHaveLength(1);
    const offer = answer.offers[0];
    expect(offer.label).toBe('Simula 1 dose in più');
    expect(offer.actionId).toBe('production.plan_check');
    const payload = offer.payload as CheckPayload;
    expect(checkSchema.safeParse(payload).success).toBe(true);
    expect(payload).toEqual({
      planDate: TOMORROW, existing: 'replace',
      items: [{ recipeId: B, recipeName: 'Brioche', batchCount: 4, requestedPieces: 80, piecesPerBatch: 20, line: '1 dose in più per i ritiri' }],
    });
  });

  it('tutto coperto: solo testo, nessun pulsante', async () => {
    production.getPickupCoverage.mockResolvedValue(pickupCoverage({
      date: TOMORROW, until: '12:00', orders: ACCEPTANCE, recipes: [{ id: B, name: 'Brioche', piecesPerBatch: 20 }], produced: {},
      plan: { id: 'plan-1', status: 'draft', items: [{ recipeId: B, batches: 4, postedBatches: 0 }] },
    }));
    const lines = await runRead('bookings.coverage', { date: TOMORROW, until: '12:00' }, 'owner', ctx);
    expect(lines[0]).toBe('Ritiri di domani, giovedì 3 dicembre, fino alle 12: tutti coperti dal piano.');
    expect(lines.join('\n')).toMatch(/8 in più che puoi destinare al banco/u);
  });

  it('chi è in sola lettura consulta i ritiri (la simulazione gli resta in sola lettura)', async () => {
    production.getPickupCoverage.mockResolvedValue(coverageOf('12:00'));
    const lines = await runRead('bookings.coverage', { date: TOMORROW, until: '12:00' }, 'viewer', ctx);
    expect(lines.join('\n')).toMatch(/Restano da pianificare 12 brioche/u);
  });
});

describe('anteprima della dose in più: nuovo fabbisogno, mancanze e pezzi per il banco', () => {
  const world = (batches: number): SimWorld => ({
    date: TOMORROW,
    recipes: [{ id: B, name: 'Brioche', piecesPerBatch: 20, portionsPerBatch: 20, ingredients: [{ quantity: 300, unit: 'g', product: { id: BURRO, name: 'Burro', unit: 'kg' } }] }],
    stock: { [BURRO]: 1.4 }, incoming: [], unconfirmedIncoming: [], committed: {},
    plan: { id: 'plan-1', status: 'draft', updatedAt: '2026-12-02T10:00:00Z', items: [{ recipeId: B, batchCount: batches, notes: null }] },
    pickups: { orders: ACCEPTANCE, produced: {}, posted: {} },
  } as SimWorld);

  it('Brioche 3 → 4 dosi: bastano gli ingredienti, coperti i 72, 8 da destinare al banco; si salva solo confermando', async () => {
    production.loadSimulationWorld.mockResolvedValue({ world: world(3), fingerprint: 'f1' });
    production.getPickupCoverage.mockResolvedValue(coverageOf('12:00'));
    const answer = await coverageRead.answer({ date: TOMORROW, until: '12:00' }, ctx) as ReadAnswer;
    const preview = await planCheck.preview(answer.offers[0].payload as CheckPayload, ctx);
    if (preview.kind !== 'ready') throw new Error(preview.kind);
    expect(preview.title).toBe('Per 80 brioche gli ingredienti bastano; di burro restano 200 g');
    expect(preview.lines).toContain('Ritiri di domani, giovedì 3 dicembre: 72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.');
    expect(preview.resolved).toMatchObject({ mode: 'update', planId: 'plan-1', items: [{ recipeId: B, batchCount: 4 }] });
    expect(production.updatePlan).not.toHaveBeenCalled();
    expect(production.createPlan).not.toHaveBeenCalled();
  });
});

describe('una voce scritta a mano che non identifica una ricetta: si chiede solo quella', () => {
  const ORDER = '00000000-0000-4000-8000-0000000000c1';
  const ITEM = '00000000-0000-4000-8000-0000000000c2';
  const loose: CoverageOrder = { id: ORDER, customerName: 'Bar Stazione', pickupTime: '08:45:00', status: 'confirmed', items: [{ id: ITEM, recipeId: null, description: 'brioche vuote', quantity: 12 }] };
  const order = (recipeId: string | null) => ({
    id: ORDER, customerName: 'Bar Stazione', pickupDate: TOMORROW, pickupTime: '08:45:00', status: 'confirmed',
    items: [{ id: ITEM, recipeId, recipeName: recipeId ? 'Brioche' : null, description: 'brioche vuote', quantity: 12 }],
  });

  it('il resto resta calcolato; l\'unica domanda è l\'associazione («È Brioche»)', async () => {
    production.getPickupCoverage.mockResolvedValue(pickupCoverage({
      date: TOMORROW, until: '12:00', orders: [...ACCEPTANCE, loose], recipes: [{ id: B, name: 'Brioche', piecesPerBatch: 20 }], produced: {},
      plan: { id: 'plan-1', status: 'draft', items: [{ recipeId: B, batches: 4, postedBatches: 0 }] },
    }));
    const answer = await coverageRead.answer({ date: TOMORROW, until: '12:00' }, ctx) as ReadAnswer;
    expect(answer.lines[0]).toBe('Ritiri di domani, giovedì 3 dicembre, fino alle 12: non posso dire se sono tutti coperti.');
    const all = answer.lines.join('\n');
    expect(all).toMatch(/Brioche: 72 prenotate, 80 nel piano \(4 dosi da 20\)\. Coperte: 8 in più che puoi destinare al banco\./u);
    expect(all).toMatch(/Non contata: «brioche vuote» di Bar Stazione \(12, alle 08:45\): non è collegata a una ricetta\./u);
    expect(answer.offers).toEqual([{ label: 'È Brioche', actionId: 'bookings.assign_recipe', payload: { orderId: ORDER, itemId: ITEM, recipeId: B, until: '12:00' } }]);
  });

  it('anteprima «Collega»: cambia solo la ricetta della voce', async () => {
    customers.getCustomerOrder.mockResolvedValue(order(null));
    const preview = await assignRecipe.preview({ orderId: ORDER, itemId: ITEM, recipeId: B, until: '12:00' }, ctx);
    if (preview.kind !== 'ready') throw new Error(preview.kind);
    expect(preview.confirmLabel).toBe('Collega');
    expect(preview.lines[0]).toBe('Collego «brioche vuote» (12, ritiro domani, giovedì 3 dicembre alle 08:45) alla ricetta Brioche.');
    expect(customers.assignItemRecipe).not.toHaveBeenCalled();
  });

  it('già collegata a quella ricetta: fatto; a un\'altra: si rimanda al sito', async () => {
    customers.getCustomerOrder.mockResolvedValue(order(B));
    expect(await assignRecipe.preview({ orderId: ORDER, itemId: ITEM, recipeId: B, until: null }, ctx)).toMatchObject({ kind: 'done' });
    const other = '00000000-0000-4000-8000-0000000000b9';
    const withOther = { ...catalog, recipes: [...catalog.recipes, { id: other, name: 'Cornetto', basePortions: 12, piecesPerBatch: 12 }] };
    expect(await assignRecipe.preview({ orderId: ORDER, itemId: ITEM, recipeId: other, until: null }, { ...ctx, catalog: withOther })).toMatchObject({ kind: 'blocked' });
  });

  it('dopo «Collega» la ricevuta porta i ritiri ricalcolati come seguito (con i loro pulsanti), senza riscrivere la domanda', async () => {
    customers.assignItemRecipe.mockResolvedValue(undefined);
    customers.getCustomerOrder.mockResolvedValue(order(B));
    const receipt = await assignRecipe.apply({ orderId: ORDER, itemId: ITEM, recipeId: B, until: '12:00', recipeName: 'Brioche', description: 'brioche vuote', customerName: 'Bar Stazione' }, ctx);
    expect(customers.assignItemRecipe).toHaveBeenCalledWith(ITEM, B);
    expect(receipt.lines[0]).toMatch(/^Collegata: «brioche vuote» di Bar Stazione ora conta come Brioche\./u);
    expect(receipt.next).toEqual({ actionId: 'bookings.coverage', payload: { date: TOMORROW, until: '12:00' } });
  });

  it('se la voce non risulta collegata dopo la scrittura, nessuna ricevuta di successo', async () => {
    customers.assignItemRecipe.mockResolvedValue(undefined);
    customers.getCustomerOrder.mockResolvedValue(order(null));
    await expect(assignRecipe.apply({ orderId: ORDER, itemId: ITEM, recipeId: B, until: null, recipeName: 'Brioche', description: 'brioche vuote', customerName: 'Bar Stazione' }, ctx)).rejects.toThrow(/non risulta collegata/u);
  });
});
