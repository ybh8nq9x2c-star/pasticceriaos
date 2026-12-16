import { describe, it, expect } from 'vitest';
import {
  STOCK_ANSWER_LABELS,
  stockAnswer,
  plannedUse,
  finishedFuture,
  splitBatches,
  lastMovementSource,
  movementSourceName,
  romeToday,
  type PlannedUseLine,
} from '../answer';
import { expectedStock, type OpenOrderLine } from '@/lib/fact-state';

describe('stockAnswer — tre stati onesti', () => {
  it('tre etichette diverse fra loro e diverse da «Registrato»', () => {
    const labels = [
      STOCK_ANSWER_LABELS.zero_recorded,
      STOCK_ANSWER_LABELS.not_initialized,
      STOCK_ANSWER_LABELS.unavailable,
    ];
    expect(new Set(labels).size).toBe(3);
    expect(labels).toEqual(['Zero registrato', 'Inventario ancora da inizializzare', 'Dato non disponibile']);
    expect(labels).not.toContain(STOCK_ANSWER_LABELS.recorded);
  });

  it('storia presente e saldo 0 → zero registrato, con il numero 0', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: 0, hasMovements: true });
    expect(a.state).toBe('zero_recorded');
    expect(a.label).toBe('Zero registrato');
    expect(a.quantity).toBe(0);
  });

  it('nessun movimento e proiezione a 0 → da inizializzare, SENZA numero (niente falso zero)', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: 0, hasMovements: false });
    expect(a.state).toBe('not_initialized');
    expect(a.quantity).toBeNull();
    expect(a.fact).toBeNull();
  });

  it('nessun movimento e nessuna proiezione → da inizializzare', () => {
    expect(stockAnswer({ readFailed: false, currentQuantity: null, hasMovements: false }).state).toBe('not_initialized');
  });

  it('errore di lettura → non disponibile, qualunque cosa dica il resto', () => {
    const a = stockAnswer({ readFailed: true, currentQuantity: 5, hasMovements: true });
    expect(a.state).toBe('unavailable');
    expect(a.label).toBe('Dato non disponibile');
    expect(a.quantity).toBeNull();
  });

  it('movimenti presenti ma proiezione assente → non disponibile', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: null, hasMovements: true });
    expect(a.state).toBe('unavailable');
    expect(a.quantity).toBeNull();
  });

  it('saldo ≠ 0 senza nessun movimento → non disponibile (il registro non lo spiega)', () => {
    expect(stockAnswer({ readFailed: false, currentQuantity: 3, hasMovements: false }).state).toBe('unavailable');
  });

  it('saldo positivo con storia → Registrato con l\'etichetta V1', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: 4.2, hasMovements: true });
    expect(a.state).toBe('recorded');
    expect(a.label).toBe('Registrato');
    expect(a.quantity).toBe(4.2);
    expect(a.fact?.state).toBe('recorded');
  });

  it('saldo negativo con storia → numero mostrato ma «Da verificare»', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: -1.5, hasMovements: true });
    expect(a.state).toBe('recorded');
    expect(a.label).toBe('Da verificare');
    expect(a.quantity).toBe(-1.5);
  });
});

const plan = (o: Partial<PlannedUseLine> = {}): PlannedUseLine => ({
  planId: 'p1', planDate: '2026-11-28', planStatus: 'draft', batchCount: 2, postedBatchCount: 0, quantityPerBatch: 250, unit: 'g', ...o,
});

describe('plannedUse — «Previsto in uso» dei piani futuri', () => {
  const today = '2026-11-26';

  it('converte nell\'unità di magazzino e somma i piani aperti futuri', () => {
    const r = plannedUse([plan(), plan({ planId: 'p2', planDate: '2026-11-27', planStatus: 'in_progress', batchCount: 1, quantityPerBatch: 0.5, unit: 'kg' })], 'kg', today);
    expect(r.quantity).toBe(1); // 2×250 g = 0,5 kg + 0,5 kg
    expect(r.planCount).toBe(2);
    expect(r.firstDate).toBe('2026-11-27');
  });

  it('esclude completati, annullati e piani passati', () => {
    const r = plannedUse([
      plan({ planStatus: 'completed' }),
      plan({ planStatus: 'cancelled' }),
      plan({ planDate: '2026-11-25' }),
    ], 'kg', today);
    expect(r).toEqual({ quantity: 0, planCount: 0, firstDate: null, otherUnitLines: 0 });
  });

  it('include il piano di oggi', () => {
    expect(plannedUse([plan({ planDate: today })], 'kg', today).planCount).toBe(1);
  });

  it('esclude le dosi già registrate anche dal numero di piani e dagli avvisi di conversione', () => {
    const r = plannedUse([
      plan({ planDate: today, postedBatchCount: 2 }),
      plan({ planDate: today, postedBatchCount: 2, unit: 'pz' }),
      plan({ planId: 'p2', batchCount: 1.5001, postedBatchCount: 1.5 }),
    ], 'kg', today);
    expect(r).toEqual({ quantity: 0.000025, planCount: 1, firstDate: '2026-11-28', otherUnitLines: 0 });
  });

  it('non somma le unità non convertibili: le conta a parte', () => {
    const r = plannedUse([plan({ unit: 'pz' })], 'kg', today);
    expect(r.quantity).toBe(0);
    expect(r.otherUnitLines).toBe(1);
  });
});

describe('separazione attuale / futuro', () => {
  const today = '2026-11-26';
  const orderLine = (o: Partial<OpenOrderLine> = {}): OpenOrderLine => ({
    orderId: 'o1', orderStatus: 'partial', dispatchOutcome: 'delivered',
    quantityOrdered: 10, quantityReceived: 4, unit: 'kg', ...o,
  });

  it('saldo, in arrivo e previsto in uso restano tre numeri distinti', () => {
    const current = stockAnswer({ readFailed: false, currentQuantity: 4.2, hasMovements: true });
    const incoming = expectedStock([orderLine()], 'kg');
    const use = plannedUse([plan()], 'kg', today);
    expect(current.quantity).toBe(4.2);   // invariato
    expect(incoming.quantity).toBe(6);    // residuo per riga (10 − 4)
    expect(use.quantity).toBe(0.5);
    // Nessuna delle strutture espone un «saldo previsto».
    for (const o of [current, incoming, use]) {
      expect(Object.keys(o)).not.toEqual(expect.arrayContaining(['projected']));
      expect(Object.keys(o)).not.toEqual(expect.arrayContaining(['total']));
    }
  });

  it('il saldo non cambia al variare di arrivi e fabbisogno', () => {
    const base = stockAnswer({ readFailed: false, currentQuantity: 2, hasMovements: true });
    expectedStock([orderLine({ quantityOrdered: 100, quantityReceived: 0 })], 'kg');
    plannedUse([plan({ batchCount: 50 })], 'kg', today);
    expect(stockAnswer({ readFailed: false, currentQuantity: 2, hasMovements: true })).toEqual(base);
  });

  it('zero registrato con arrivi resta zero registrato (l\'arrivo non diventa saldo)', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: 0, hasMovements: true });
    const incoming = expectedStock([orderLine({ quantityReceived: 0 })], 'kg');
    expect(a.state).toBe('zero_recorded');
    expect(a.quantity).toBe(0);
    expect(incoming.quantity).toBe(10);
  });
});

describe('finishedFuture — finiti: prenotato e produzione pianificata', () => {
  const today = '2026-11-26';
  it('somma le prenotazioni aperte da oggi in poi e i piani aperti', () => {
    const r = finishedFuture(
      [
        { customerOrderId: 'c1', pickupDate: '2026-11-29', status: 'confirmed', quantity: 2 },
        { customerOrderId: 'c1', pickupDate: '2026-11-29', status: 'confirmed', quantity: 1 },
        { customerOrderId: 'c2', pickupDate: today, status: 'pending', quantity: 1 },
        { customerOrderId: 'c3', pickupDate: '2026-11-29', status: 'cancelled', quantity: 5 },
        { customerOrderId: 'c4', pickupDate: '2026-11-29', status: 'delivered', quantity: 5 },
        { customerOrderId: 'c5', pickupDate: '2026-11-20', status: 'confirmed', quantity: 5 },
      ],
      [
        { planId: 'p1', planDate: '2026-11-28', planStatus: 'draft', batchCount: 2, postedBatchCount: 0, piecesPerBatch: 8 },
        { planId: 'p2', planDate: '2026-11-28', planStatus: 'completed', batchCount: 2, postedBatchCount: 0, piecesPerBatch: 8 },
      ],
      today,
    );
    expect(r).toEqual({ reserved: 4, reservedOrders: 2, plannedOutput: 16, plannedPlans: 1 });
  });
});

describe('splitBatches — scaduti separati', () => {
  it('scaduti a parte, validi per scadenza, residuo zero escluso', () => {
    const b = (id: string, expiryDate: string, q = 1) => ({ id, lotNumber: id, expiryDate, quantityRemaining: q, unit: 'kg' as const });
    const r = splitBatches([b('a', '2026-12-05'), b('b', '2026-11-20'), b('c', '2026-11-26'), b('d', '2026-11-30', 0)], '2026-11-26');
    expect(r.valid.map((x) => x.id)).toEqual(['c', 'a']);
    expect(r.expired.map((x) => x.id)).toEqual(['b']);
  });
});

describe('fonte dell\'ultimo movimento', () => {
  it('tipo + data in lingua di bottega', () => {
    const now = new Date('2026-11-26T10:00:00Z');
    const r = lastMovementSource({ movementType: 'purchase_receipt', createdAt: '2026-11-25T06:43:00Z' }, now);
    expect(r).toEqual({ updated: 'aggiornato ieri alle 07:43', source: 'da ricevimento del 25/11' });
  });
  it('nessun movimento → nessuna fonte inventata', () => {
    expect(lastMovementSource(null, new Date())).toBeNull();
  });
  it('tipi storici e dei finiti hanno un nome', () => {
    expect(movementSourceName('sale_deduction')).toBe('vendita');
    expect(movementSourceName('production_output')).toBe('produzione');
    expect(movementSourceName('sconosciuto')).toBe('movimento');
  });
  it('romeToday usa il giorno di Roma', () => {
    expect(romeToday(new Date('2026-11-26T23:30:00Z'))).toBe('2026-11-27');
  });
});

describe('misure per intero (scheda «Quanto ho adesso?»)', () => {
  it('un saldo di −0,0004 kg resta −0,0004, non «0» accanto a «sotto zero»', () => {
    const a = stockAnswer({ readFailed: false, currentQuantity: -0.0004, hasMovements: true });
    expect(a.state).toBe('recorded');
    expect(a.quantity).toBe(-0.0004);
  });

  it('1,0004 kg restano 1,0004: è il saldo visto che il conteggio in chat manda al server', () => {
    expect(stockAnswer({ readFailed: false, currentQuantity: 1.0004, hasMovements: true }).quantity).toBe(1.0004);
  });

  it('previsto in uso: 0,4 g di un piano su una scorta in kg sono 0,0004 kg, non 0', () => {
    const r = plannedUse([plan({ batchCount: 1, quantityPerBatch: 0.4, unit: 'g' })], 'kg', '2026-11-26');
    expect(r.quantity).toBe(0.0004);
    expect(r.planCount).toBe(1);
  });

  it('previsto in uso: il rumore dei float sparisce (0,1 + 0,2 kg → 0,3)', () => {
    const r = plannedUse([
      plan({ batchCount: 1, quantityPerBatch: 0.1, unit: 'kg' }),
      plan({ planId: 'p2', batchCount: 1, quantityPerBatch: 0.2, unit: 'kg' }),
    ], 'kg', '2026-11-26');
    expect(r.quantity).toBe(0.3);
  });
});
