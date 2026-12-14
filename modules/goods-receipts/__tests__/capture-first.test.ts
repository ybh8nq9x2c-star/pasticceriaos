import { describe, it, expect } from 'vitest';
import { planScan, rebalanceGroupExpected, type ScanLineRef } from '../scan-target';
import {
  lineIssues,
  newLotLineIds,
  orderLineResidual,
  orderResiduals,
  lineShortage,
  canFillExpected,
  partitionForReview,
  wholeLineQuantity,
  type ReviewLineInput,
} from '../review';
import { mergeDdtIntoSession } from '../ddt-merge';
import type { UnitOfMeasure } from '@/lib/database.types';
import { receiptLineFacts } from '@/lib/fact-state';

const line = (over: Partial<ScanLineRef> = {}): ScanLineRef => ({
  id: 'l1',
  productId: 'burro',
  orderLineItemId: 'oli-1',
  lotNumber: null,
  qtyExpected: 10,
  qtyReceived: 0,
  qtyPosted: 0,
  ...over,
});

describe('planScan (UX-13: la scansione si aggancia alla riga attesa)', () => {
  it('collo con lotto su riga attesa vuota → la riga attesa prende il lotto, niente seconda riga', () => {
    expect(planScan([line()], 'burro', 'L1')).toEqual({ kind: 'attach_to_expected', lineId: 'l1' });
  });

  it('stesso prodotto e stesso lotto → incrementa', () => {
    expect(planScan([line({ lotNumber: 'L1', qtyReceived: 4 })], 'burro', ' L1 ')).toEqual({
      kind: 'increment',
      lineId: 'l1',
    });
  });

  it('scansione senza lotto su riga senza lotto → incrementa la stessa riga', () => {
    expect(planScan([line({ qtyReceived: 2 })], 'burro', '')).toEqual({ kind: 'increment', lineId: 'l1' });
  });

  it('lotto diverso → «nuovo lotto per la stessa consegna» sulla stessa riga d\'ordine', () => {
    expect(planScan([line({ lotNumber: 'L1', qtyReceived: 4 })], 'burro', 'L2')).toEqual({
      kind: 'new_lot_same_line',
      parentLineId: 'l1',
      orderLineItemId: 'oli-1',
    });
  });

  it('scansione senza lotto NON eredita il lotto della riga esistente', () => {
    const plan = planScan([line({ lotNumber: 'L1', qtyReceived: 4 })], 'burro', null);
    expect(plan).toEqual({ kind: 'new_lot_same_line', parentLineId: 'l1', orderLineItemId: 'oli-1' });
  });

  it('riga attesa già avviata senza lotto + collo con lotto → nuova riga di lotto (non riscrive il lotto)', () => {
    expect(planScan([line({ qtyReceived: 3 })], 'burro', 'L1').kind).toBe('new_lot_same_line');
  });

  it('preferisce la riga collegata all\'ordine', () => {
    const lines = [line({ id: 'free', orderLineItemId: null, lotNumber: 'X', qtyReceived: 1 }), line({ id: 'ord' })];
    expect(planScan(lines, 'burro', 'L1')).toEqual({ kind: 'attach_to_expected', lineId: 'ord' });
  });

  it('prodotto senza righe → riga nuova', () => {
    expect(planScan([line()], 'farina', 'L1')).toEqual({ kind: 'new_line' });
  });
});

describe('rebalanceGroupExpected (atteso diviso tra lotti, totale invariato)', () => {
  it('10 attesi arrivati 4 + 6 su due lotti → nessuna riga resta parziale', () => {
    const changes = rebalanceGroupExpected(
      [
        { id: 'p', qtyExpected: 10, qtyReceived: 4 },
        { id: 's', qtyExpected: null, qtyReceived: 6 },
      ],
      'p',
    );
    expect(changes).toEqual([
      { id: 'p', qtyExpected: 4 },
      { id: 's', qtyExpected: 6 },
    ]);
  });

  it('arrivati 4 + 3 su 10 → il mancante resta sulla riga principale', () => {
    const changes = rebalanceGroupExpected(
      [
        { id: 'p', qtyExpected: 10, qtyReceived: 4 },
        { id: 's', qtyExpected: null, qtyReceived: 3 },
      ],
      'p',
    );
    expect(changes).toEqual([
      { id: 'p', qtyExpected: 7 },
      { id: 's', qtyExpected: 3 },
    ]);
  });

  it('eccedenza: il secondo lotto supera il residuo → la differenza resta visibile sulla riga del lotto', () => {
    const changes = rebalanceGroupExpected(
      [
        { id: 'p', qtyExpected: 10, qtyReceived: 8 },
        { id: 's', qtyExpected: null, qtyReceived: 5 },
      ],
      'p',
    );
    expect(changes).toEqual([
      { id: 'p', qtyExpected: 8 },
      { id: 's', qtyExpected: 2 },
    ]);
  });

  it('D3 · secondo lotto tutto in eccedenza (10 ordinati, lotto A da 10, lotto B da 2) → B resta senza atteso, mai 0', () => {
    const changes = rebalanceGroupExpected(
      [
        { id: 'p', qtyExpected: 10, qtyReceived: 10 },
        { id: 'b', qtyExpected: null, qtyReceived: 2 },
      ],
      'p',
    );
    // prima: [{ id: 'b', qtyExpected: 0 }] → rifiutato dal vincolo qty_expected > 0
    expect(changes).toEqual([]);
  });

  it('D3 · una riga che perde tutta la quota torna senza atteso (null), il totale resta sulle altre', () => {
    const changes = rebalanceGroupExpected(
      [
        { id: 'p', qtyExpected: 6, qtyReceived: 10 },
        { id: 's', qtyExpected: 4, qtyReceived: 3 },
      ],
      'p',
    );
    expect(changes).toEqual([
      { id: 'p', qtyExpected: 10 },
      { id: 's', qtyExpected: null },
    ]);
    expect(changes.every((c) => c.qtyExpected === null || c.qtyExpected > 0)).toBe(true);
  });

  it('riga singola → nessun cambiamento', () => {
    expect(rebalanceGroupExpected([{ id: 'p', qtyExpected: 10, qtyReceived: 3 }], 'p')).toEqual([]);
  });
});

const rl = (over: Partial<ReviewLineInput> = {}): ReviewLineInput => ({
  id: 'r1',
  productId: 'burro',
  orderLineItemId: 'oli-1',
  unit: 'kg',
  qtyExpected: 5,
  qtyReceived: 5,
  qtyPosted: 0,
  lotNumber: null,
  expiryDate: null,
  discrepancyReason: null,
  lineStatus: 'matched',
  ...over,
});

describe('lineIssues / partitionForReview (solo eccezioni)', () => {
  it('riga uguale all\'atteso, prodotto e unità a posto → pulita', () => {
    expect(lineIssues(rl(), 'kg')).toEqual([]);
    expect(lineIssues(rl({ unit: 'g', qtyExpected: 5000, qtyReceived: 5000 }), 'kg')).toEqual([]);
  });

  it('associazione mancante, unità incompatibile (P0212), quantità diverse', () => {
    expect(lineIssues(rl({ productId: null }), null)).toEqual(['unmatched']);
    expect(lineIssues(rl({ unit: 'pz' }), 'kg')).toEqual(['unit_mismatch']);
    expect(lineIssues(rl({ qtyReceived: 3 }), 'kg')).toEqual(['short']);
    expect(lineIssues(rl({ qtyReceived: 7 }), 'kg')).toEqual(['over_expected']);
    expect(lineIssues(rl({ qtyReceived: 0 }), 'kg')).toEqual(['not_received']);
  });

  it.each([
    [10, 4, 0],
    [6, 0, 0],
    [8, 2, 2],
  ])('ricalcola il residuo con %i kg già registrati e %i kg contabilizzati sul secondo lotto', (received, posted, missing) => {
    const first = rl({ qtyExpected: 10, qtyReceived: 6, qtyPosted: 6 });
    const next = rl({ id: 'r2', qtyExpected: null, qtyReceived: (posted || 4) * 1000, qtyPosted: posted * 1000, unit: 'g' });
    const extra = rl({ id: 'r3', orderLineItemId: null, qtyExpected: null, qtyReceived: 3, qtyPosted: 3 });
    const lines = [first, next, extra];
    const residuals = orderResiduals(lines, { 'oli-1': { ordered: 10, received, unit: 'kg' } });
    const left = lineShortage(first, residuals.get('oli-1'));
    expect(left).toBe(missing);
    expect(canFillExpected(first, residuals.get('oli-1'))).toBe(false);
    const facts = receiptLineFacts(first, left);
    expect(facts.pendingPost).toBe(0);
    expect(facts.received?.detail ?? null).toBe(missing ? "−2 rispetto all'atteso" : null);
    expect(partitionForReview(lines, new Map(), residuals).exceptions.flatMap(e => e.issues)).toEqual(missing ? ['short'] : []);
    expect(receiptLineFacts({ ...first, lineStatus: 'discrepancy' }, left).received?.detail).toBe('differenza segnalata');
  });

  it('lotto o scadenza mancanti', () => {
    expect(lineIssues(rl({ lotNumber: 'L1' }), 'kg')).toEqual(['lot_without_expiry']);
    expect(lineIssues(rl({ expiryDate: '2026-12-01' }), 'kg')).toEqual(['expiry_without_lot']);
    expect(lineIssues(rl({ lotNumber: 'L1', expiryDate: '2026-12-01' }), 'kg')).toEqual([]);
  });

  it('ordina dalla più grave e separa le righe pulite', () => {
    expect(lineIssues(rl({ productId: null, qtyReceived: 0 }), null)).toEqual(['unmatched', 'not_received']);
    const units = new Map<string, UnitOfMeasure>([['burro', 'kg']]);
    const p = partitionForReview([rl({ id: 'a' }), rl({ id: 'b', qtyReceived: 2 }), rl({ id: 'c', productId: null })], units);
    expect(p.clean.map((l) => l.id)).toEqual(['a']);
    expect(p.exceptions.map((e) => e.line.id)).toEqual(['b', 'c']);
    expect(p.blockingCount).toBe(1);
  });

  it('riga fuori ordine senza quantità → da completare', () => {
    expect(lineIssues(rl({ qtyExpected: null, qtyReceived: 0 }), 'kg')).toEqual(['not_received']);
    expect(lineIssues(rl({ qtyExpected: null, qtyReceived: 2 }), 'kg')).toEqual([]);
  });

  it('newLotLineIds marca le righe di lotto successive della stessa riga d\'ordine', () => {
    expect([...newLotLineIds([rl({ id: 'a' }), rl({ id: 'b' }), rl({ id: 'c', orderLineItemId: null })])]).toEqual(['b']);
  });
});

describe('orderLineResidual («ordinato / già arrivato / ancora da ricevere»)', () => {
  it('somma la bozza di tutti i lotti nella stessa unità della riga d\'ordine', () => {
    expect(
      orderLineResidual({ ordered: 10, received: 2, unit: 'kg' }, [
        { qtyReceived: 3, qtyPosted: 0, unit: 'kg' },
        { qtyReceived: 1000, qtyPosted: 0, unit: 'g' },
      ]),
    ).toEqual({ ordered: 10, alreadyArrived: 2, inDraft: 4, stillToReceive: 4, overResidual: 0, unit: 'kg' });
  });

  it('non conta due volte quanto è già a magazzino', () => {
    expect(
      orderLineResidual({ ordered: 10, received: 4, unit: 'kg' }, [{ qtyReceived: 6, qtyPosted: 4, unit: 'kg' }]),
    ).toMatchObject({ inDraft: 2, stillToReceive: 4 });
  });

  it('unità non convertibile → null (niente cifra inventata)', () => {
    expect(orderLineResidual({ ordered: 10, received: 0, unit: 'kg' }, [{ qtyReceived: 1, qtyPosted: 0, unit: 'pz' }])).toBeNull();
  });

  it('«Tutta la riga» porta il ricevuto all\'atteso, mai sotto quanto già registrato', () => {
    expect(wholeLineQuantity({ qtyExpected: 5, qtyPosted: 0 })).toBe(5);
    expect(wholeLineQuantity({ qtyExpected: 5, qtyPosted: 6 })).toBe(6);
    expect(wholeLineQuantity({ qtyExpected: null, qtyPosted: 0 })).toBeNull();
  });
});

describe('mergeDdtIntoSession (PDF su sessione d\'ordine: niente righe parallele)', () => {
  const session = [
    { id: 's-burro', productId: 'burro', unit: 'kg' as const, qtyReceived: 0, qtyPosted: 0, lotNumber: null },
    { id: 's-farina', productId: 'farina', unit: 'kg' as const, qtyReceived: 0, qtyPosted: 0, lotNumber: null },
  ];

  it('dopo un parziale il nuovo PDF usa solo il suo lotto, anche se manca', () => {
    const posted = { ...session[0], qtyReceived: 6, qtyPosted: 6, lotNumber: 'LOT-A' };
    for (const lotNumber of [null, 'LOT-B']) {
      const plan = mergeDdtIntoSession([posted], [{ productId: 'burro', qty: 4, unit: 'kg', lotNumber, payload: 'burro' }]);
      expect(plan.updates).toEqual([{ lineId: posted.id, qtyReceived: 10, lotNumber }]);
    }
  });

  it('le righe riconosciute diventano proposta di ricevuto sulla riga attesa, convertite', () => {
    const plan = mergeDdtIntoSession(session, [
      { productId: 'burro', qty: 5000, unit: 'g', lotNumber: 'L9', payload: 'burro' },
      { productId: 'farina', qty: 20, unit: 'kg', lotNumber: null, payload: 'farina' },
    ]);
    expect(plan.updates).toEqual([
      { lineId: 's-burro', qtyReceived: 5, lotNumber: 'L9' },
      { lineId: 's-farina', qtyReceived: 20, lotNumber: null },
    ]);
    expect(plan.extras).toEqual([]);
  });

  it('non riconosciute, non attese o in unità non convertibile → righe in più', () => {
    const plan = mergeDdtIntoSession(session, [
      { productId: null, qty: 1, unit: 'pz', lotNumber: null, payload: 'ignota' },
      { productId: 'zucchero', qty: 1, unit: 'kg', lotNumber: null, payload: 'zucchero' },
      { productId: 'burro', qty: 3, unit: 'pz', lotNumber: null, payload: 'burro-pz' },
    ]);
    expect(plan.updates).toEqual([]);
    expect(plan.extras).toEqual(['ignota', 'zucchero', 'burro-pz']);
  });

  it('non sovrascrive una riga con quantità già in bozza', () => {
    const plan = mergeDdtIntoSession(
      [{ ...session[0], qtyReceived: 2 }],
      [{ productId: 'burro', qty: 5, unit: 'kg', lotNumber: null, payload: 'burro' }],
    );
    expect(plan.updates).toEqual([]);
    expect(plan.extras).toEqual(['burro']);
  });
});

describe('orderLineResidual · per intero', () => {
  it('0,0004 kg ancora da ricevere restano 0,0004, non «0»', () => {
    expect(orderLineResidual({ ordered: 1.0004, received: 1, unit: 'kg' }, []))
      .toEqual({ ordered: 1.0004, alreadyArrived: 1, inDraft: 0, stillToReceive: 0.0004, overResidual: 0, unit: 'kg' });
  });

  it('la bozza in grammi resta intera in kg: 999,6 g → 0,9996 kg, ne manca 0,0004', () => {
    expect(orderLineResidual({ ordered: 1, received: 0, unit: 'kg' }, [{ qtyReceived: 999.6, qtyPosted: 0, unit: 'g' }]))
      .toMatchObject({ inDraft: 0.9996, stillToReceive: 0.0004 });
  });

  it('ne manca 0,0001: la riga è chiusa, come per il database (c_eps della chiusura dell\'ordine)', () => {
    expect(orderLineResidual({ ordered: 1, received: 0.9999, unit: 'kg' }, [])).toMatchObject({ alreadyArrived: 0.9999, stillToReceive: 0 });
  });

  it('il rumore dei float non lascia aperta una riga completa (1,1 − 0,3 − 0,8)', () => {
    expect(orderLineResidual({ ordered: 1.1, received: 0.3, unit: 'kg' }, [{ qtyReceived: 0.8, qtyPosted: 0, unit: 'kg' }]))
      .toMatchObject({ stillToReceive: 0 });
  });
});
