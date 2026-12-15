// Gestori del magazzino in chat (handlers/inventory.ts). Il saldo arriva per intero (`stockAnswer`, 7 decimali):
// la chat mostra e decide al millesimo, come prima; solo il saldo visto del conteggio va al database per intero.
// Finto è solo il servizio del magazzino; testi e soglie sono quelli veri.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { inventory } = vi.hoisted(() => ({
  inventory: { getIngredientAnswer: vi.fn(), adjustStockToCount: vi.fn(), getLevelForIngredient: vi.fn(), stockThrough: vi.fn(), getLowStockAlerts: vi.fn() },
}));
vi.mock('@/modules/inventory/service', () => inventory);

import { count, lowStock, stock, waste } from '../handlers/inventory';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

const ctx: ActionContext = { today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog: CATALOG, source: null, requestKey: '00000000-0000-4000-8000-000000000000' };
const ID = '00000000-0000-4000-8000-000000000001';
const vaniglia = (quantity: number, incoming: { quantity: number; orderCount: number } | null = null) => ({
  kind: 'materia', id: ID, name: 'Vaniglia', unit: 'kg', isActive: true,
  answer: { state: 'recorded', label: 'Registrato', detail: '', quantity },
  lastMovement: null, batches: null, incoming, plannedUse: null,
});

afterEach(() => { vi.clearAllMocks(); });

describe('saldo e scadenze', () => {
  it('saldo storico solo dai movimenti del giorno e precedenti, anche quando il dato manca', async () => {
    const asOf = '2026-11-30';
    const payload = { ingredientProductIds: ['i-burro'], asOf };
    inventory.stockThrough.mockResolvedValueOnce(new Map([['i-burro', { quantity: 1541, unit: 'g' }]])).mockResolvedValueOnce(new Map());
    const lines = await stock.answer(payload, ctx);
    expect(inventory.stockThrough).toHaveBeenCalledWith(['i-burro'], asOf);
    expect(lines).toContain('Burro · 1541 g.');
    expect(lines[0]).toContain('30/11/2026');
    expect((await stock.answer(payload, ctx)).join(' ')).toContain('non bastano');
    expect(inventory.getIngredientAnswer).not.toHaveBeenCalled();
  });

  it('distingue la scorta sotto soglia da quella esattamente al minimo', async () => {
    inventory.getLowStockAlerts.mockResolvedValue([
      { ingredientName: 'Burro', currentQuantity: 4, minThreshold: 5, unit: 'kg' },
      { ingredientName: 'Latte', currentQuantity: 5, minThreshold: 5, unit: 'l' },
    ]);
    const lines = await lowStock.answer({}, ctx);
    expect(lines[0]).toBe('Sotto la scorta minima (1)');
    expect(lines[1]).toContain('Burro');
    expect(lines[2]).toBe('Alla scorta minima (1) · Latte.');
  });
  it('mantiene separate quantità scadute, non scadute e senza data', async () => {
    inventory.getIngredientAnswer.mockResolvedValue({ ...vaniglia(4.75), batches: {
      expired: [{ quantityRemaining: 2000, unit: 'g', expiryDate: '2026-12-01' }],
      valid: [{ quantityRemaining: 2, unit: 'kg', expiryDate: '2026-12-10' }],
    } });
    const lines = await stock.answer({ ingredientProductIds: [ID], breakdown: true }, ctx);
    expect(lines).toContainEqual(expect.stringContaining('inclusi 2 kg con scadenza superata'));
    expect(lines).toContainEqual(expect.stringContaining('non scaduti · 2 kg'));
    expect(lines).toContainEqual(expect.stringContaining('0,75 kg non risulta una scadenza'));
  });
  it('non tratta un errore nella lettura dei lotti come zero scaduti', async () => {
    inventory.getIngredientAnswer.mockResolvedValue(vaniglia(3));
    const lines = await stock.answer({ ingredientProductIds: [ID], breakdown: true }, ctx);
    expect(lines).toContain('Dettaglio dei lotti non disponibile.');
  });
});

describe('inventory.waste — la soglia «più del saldo» guarda il saldo che la chat mostra', () => {
  it('saldo 0,0014 kg, scarto 0,0018 kg: la chat mostra 0,001 contro 0,002 e lo ferma, come prima', async () => {
    inventory.getIngredientAnswer.mockResolvedValue(vaniglia(0.0014));
    const out = await waste.preview({ ingredientProductId: ID, name: 'Vaniglia', quantity: 0.0018, unit: 'kg', reason: 'Scaduto' }, ctx);
    expect(out).toEqual({ kind: 'blocked', message: expect.stringContaining('risultano 0,001 kg, meno dei 0,002 kg da scartare') });
  });

  it('saldo 0,0016 kg, scarto 0,0022 kg: mostrati 0,002 e 0,002, passa (mai «risultano 0,002 kg, meno dei 0,002 kg»)', async () => {
    inventory.getIngredientAnswer.mockResolvedValue(vaniglia(0.0016));
    const out = await waste.preview({ ingredientProductId: ID, name: 'Vaniglia', quantity: 0.0022, unit: 'kg', reason: 'Scaduto' }, ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    // Il «Dopo:» qui è «-0 kg», come prima (0,002 − 0,0022 al millesimo): residuo noto della chat, non lo fissa questa prova.
    expect(out.lines.slice(0, 3)).toEqual(['Motivo: scaduto', 'Prima: 0,002 kg', 'Variazione: −0,002 kg']);
  });
});

describe('inventory.count — saldo visto per intero, testo al millesimo', () => {
  it('saldo 1,0004 kg contato a 2: anteprima al millesimo, e al database va 1.0004 (non 1, che darebbe P0271)', async () => {
    inventory.getIngredientAnswer.mockResolvedValue(vaniglia(1.0004));
    const out = await count.preview({ ingredientProductId: ID, name: 'Vaniglia', countedQuantity: 2, unit: 'kg' }, ctx);
    expect(out).toMatchObject({
      kind: 'ready',
      lines: ['Prima: 1 kg', 'Variazione: +1 kg', 'Dopo: 2 kg', 'È un conteggio: il magazzino viene portato a questo valore.'],
      state: { previous: 1.0004 },
    });
    if (out.kind !== 'ready') throw new Error('attesa una proposta');
    inventory.adjustStockToCount.mockResolvedValue({ replayed: false, previousQuantity: 1.0004, delta: 0.9996, newQuantity: 2, unit: 'kg' });
    inventory.getLevelForIngredient.mockResolvedValue({ currentQuantity: 2 });
    await count.apply(out.resolved, ctx);
    expect(inventory.adjustStockToCount).toHaveBeenCalledWith(expect.objectContaining({ countedQuantity: '2', expectedQuantity: '1.0004' }));
  });
});

describe('inventory.stock — risposta al millesimo', () => {
  it('saldo 1,0004 kg e 0,0004 kg in arrivo: «1 kg», e nessun «in arrivo 0 kg»', async () => {
    inventory.getIngredientAnswer.mockResolvedValue(vaniglia(1.0004, { quantity: 0.0004, orderCount: 1 }));
    expect(await stock.answer({ ingredientProductIds: [ID] }, ctx)).toEqual(['Vaniglia: 1 kg in magazzino.', 'Fonte · registro di magazzino, letto alle 09:00.']);
  });
});
