// =============================================================================
// V5 — ricevuta di passaggio: chi ha confermato cosa, effetto, residuo,
// prossima azione, per i cinque passaggi.
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  actorLabel,
  applyBookingsToPlan,
  bookingCreatedPassage,
  bookingDeliveryPassage,
  bookingToPlanPassage,
  planOutcomePassage,
  receiptPassage,
  salePassage,
  whenLabel,
  type ReceiptPassageInput,
} from '../passage-receipt';

const NOW = new Date('2026-11-26T09:00:00Z'); // 10:00 a Roma

describe('whenLabel / actorLabel', () => {
  it('oggi / ieri / data, ora di Roma', () => {
    expect(whenLabel('2026-11-26T06:43:00Z', NOW)).toBe('oggi alle 07:43');
    expect(whenLabel('2026-11-25T17:10:00Z', NOW)).toBe('ieri alle 18:10');
    expect(whenLabel('2026-11-20T08:00:00Z', NOW)).toBe('20/11 alle 09:00');
  });
  it('da te / da un altro utente / non registrato', () => {
    expect(actorLabel('u1', 'u1')).toBe('da te');
    expect(actorLabel('u2', 'u1')).toBe("da un altro utente dell'organizzazione");
    expect(actorLabel(null, 'u1')).toBeNull();
  });
});

describe('receiptPassage', () => {
  const base: ReceiptPassageInput = {
    receiptId: 'r1',
    status: 'partial',
    completedAt: null,
    purchaseOrderId: 'po1',
    lines: [
      { name: 'Farina', qtyExpected: 25, qtyReceived: 25, qtyPosted: 25, unit: 'kg', orderLineItemId: 'ol1' },
      { name: 'Burro', qtyExpected: 10, qtyReceived: 6, qtyPosted: 6, unit: 'kg', orderLineItemId: 'ol2' },
    ],
    orderResiduals: [
      { name: 'Farina', stillToReceive: 0, unit: 'kg' },
      { name: 'Burro', stillToReceive: 4, unit: 'kg' },
    ],
    actor: 'da te',
    postedAt: '2026-11-26T06:43:00Z',
    ordersHref: (id) => `/orders/${id}`,
    receiptHref: '/receipts/r1',
  };

  it('niente a magazzino → nessuna ricevuta', () => {
    expect(receiptPassage({ ...base, lines: base.lines.map((l) => ({ ...l, qtyPosted: 0 })) }, NOW)).toBeNull();
  });

  it('parziale: entrato, residuo per riga d’ordine, ordine avanzato, prossima azione', () => {
    const m = receiptPassage(base, NOW)!;
    expect(m.title).toBe('Ricevimento registrato · carico parziale');
    expect(m.confirmedBy).toBe('Confermato da te · oggi alle 07:43');
    expect(m.facts[0].value).toContain('Farina 25 kg');
    expect(m.facts.find((f) => f.label === 'Ordine')!.value).toContain('parziale');
    expect(m.residual).toContain('Burro 4 kg');
    expect(m.next!.label).toBe('Riprendi quando arriva il resto');
    expect(m.secondary[0].href).toBe('/orders/po1');
  });

  it('una CFZ da convertire resta aperta dopo il carico delle altre righe, anche senza ordine', () => {
    const m = receiptPassage({
      ...base, status: 'partial', purchaseOrderId: null, orderResiduals: [],
      lines: [
        { ...base.lines[0], orderLineItemId: null },
        { name: 'Uova', qtyExpected: null, qtyReceived: 0, qtyPosted: 0, unit: 'pz', orderLineItemId: null, openReason: 'confezione da convertire' },
      ],
    }, NOW)!;
    expect(m.tone).toBe('warning');
    expect(m.title).toContain('carico parziale');
    expect(m.residual).toContain('1 riga del DDT da verificare · Uova');
    expect(m.next?.href).toBe('#receipt-lines');
  });

  it('evaso: niente in sospeso, ordine evaso', () => {
    const m = receiptPassage(
      { ...base, status: 'completed', orderResiduals: [{ name: 'Farina', stillToReceive: 0, unit: 'kg' }], lines: [base.lines[0]] },
      NOW,
    )!;
    expect(m.tone).toBe('success');
    expect(m.residual).toBeNull();
    expect(m.facts.find((f) => f.label === 'Ordine')!.value).toContain('evaso');
  });

  it('unità non convertibile nel residuo: lo dice invece di inventare', () => {
    const m = receiptPassage({ ...base, orderResiduals: [{ name: 'Uova', stillToReceive: null, unit: 'pz' }] }, NOW)!;
    expect(m.residual).toContain('unità da verificare');
    expect(m.facts.find((f) => f.label === 'Ordine')!.value).toContain('da verificare');
  });

  it('riga in bozza non ancora a magazzino → prossima azione: confermarla', () => {
    const m = receiptPassage({ ...base, lines: [...base.lines, { name: 'Zucchero', qtyExpected: null, qtyReceived: 3, qtyPosted: 0, unit: 'kg', orderLineItemId: null }] }, NOW)!;
    expect(m.residual).toContain('in bozza');
    expect(m.next!.label).toBe('Conferma le righe in bozza');
  });

  it('chi non è registrato: dichiarato', () => {
    const m = receiptPassage({ ...base, actor: null }, NOW)!;
    expect(m.confirmedBy).toBe('Confermato · oggi alle 07:43 · autore non registrato');
  });
});

describe('prenotazione → piano', () => {
  let k = 100;
  const nextKey = () => ++k;
  const recipes = [
    { id: 'torta', name: 'Torta', basePortions: 8, piecesPerBatch: 8 },
    { id: 'pane', name: 'Pane', basePortions: 10, piecesPerBatch: 10 },
    { id: 'frolla', name: 'Frolla', basePortions: 12, piecesPerBatch: 12 },
  ];
  const bookings = [
    { id: 'b1', customerName: 'Rossi', items: [{ recipeId: 'torta', recipeName: 'Torta', description: 'Torta', quantity: 10 }, { recipeId: null, recipeName: null, description: 'Torta unicorno', quantity: 1 }] },
    { id: 'b2', customerName: 'Bianchi', items: [{ recipeId: 'pane', recipeName: 'Pane', description: 'Pane', quantity: 5 }, { recipeId: 'frolla', recipeName: 'Frolla', description: 'Frolla', quantity: 12 }] },
  ];

  it('cinque pezzi su dieci sono già coperti da mezza dose', () => {
    const out = applyBookingsToPlan(bookings, recipes, [{ key: 1, recipeId: 'pane', batchCount: '0.5', notes: '' }], nextKey);
    expect(out.rows.find(r => r.recipeId === 'pane')?.batchCount).toBe('0.5');
    expect(out.lines.find(r => r.recipeId === 'pane')?.outcome).toBe('covered');
  });

  it('detrae la riserva una sola volta tra clienti e conserva le righe già inserite', () => {
    const twice = [bookings[1], { ...bookings[1], id: 'b3', customerName: 'Neri' }];
    const rows = [{ key: 1, recipeId: 'pane', batchCount: '0.5', notes: 'extra' }];
    const held = [{ recipeId: 'pane', reservedNow: 10 }, { recipeId: 'frolla', reservedNow: 12 }];
    const out = applyBookingsToPlan(twice, recipes, rows, nextKey, held);
    expect(out.lines).toMatchObject([
      { recipeId: 'pane', pieces: 10, reservedNow: 10, batches: 0, outcome: 'covered' },
      { recipeId: 'frolla', pieces: 24, reservedNow: 12, batches: 1, outcome: 'inserted' },
    ]);
    expect(out.rows[0]).toEqual(rows[0]);
    expect(out.rows[1].batchCount).toBe('1');
    expect(applyBookingsToPlan(twice, recipes, out.rows, nextKey, held).rows).toEqual(out.rows);
  });

  it('a domanda già coperta dal banco non propone dosi né un piano vuoto', () => {
    const held = [{ recipeId: 'pane', reservedNow: 5 }, { recipeId: 'frolla', reservedNow: 12 }];
    const out = applyBookingsToPlan([bookings[1]], recipes, [], nextKey, held);
    expect(out.rows).toEqual([]);
    expect(bookingToPlanPassage(out, 1, NOW).next?.href).toBe('/banco#ritiri');
  });

  it('inserito / alzato / già coperto / da pianificare a mano', () => {
    const rows = [
      { key: 1, recipeId: 'pane', batchCount: '3', notes: '' }, // copre 5 pz
      { key: 2, recipeId: 'frolla', batchCount: '0', notes: '' },
    ];
    const out = applyBookingsToPlan(bookings, recipes, rows, nextKey);
    const by = Object.fromEntries(out.lines.map((l) => [l.recipeId, l]));
    expect(by.torta).toMatchObject({ outcome: 'inserted', batches: 2, pieces: 10 });
    expect(by.pane.outcome).toBe('covered');
    expect(by.frolla).toMatchObject({ outcome: 'raised', batches: 1 });
    expect(out.manual).toEqual([{ customerName: 'Rossi', description: 'Torta unicorno', quantity: 1 }]);
    expect(out.rows.find((r) => r.recipeId === 'torta')!.batchCount).toBe('2');
    expect(rows[1].batchCount).toBe('0'); // input non mutato

    const m = bookingToPlanPassage(out, bookings.length, NOW);
    expect(m.facts.map((f) => f.label)).toEqual(['Proposto', 'Inserito', 'Alzato', 'Già coperto']);
    expect(m.residual).toContain('Torta unicorno');
    expect(m.confirmedBy).toContain('non è ancora salvato');
  });

  it('pezzi per dose dalla resa in pezzi: 3 crostate prenotate (una torta da 8 porzioni per dose) sono 3 dosi, non 1', () => {
    const cakes = [{ id: 'b9', customerName: 'Verdi', items: [{ recipeId: 'crostata', recipeName: 'Crostata', description: 'Crostata', quantity: 3 }] }];
    const out = applyBookingsToPlan(cakes, [{ id: 'crostata', name: 'Crostata', basePortions: 8, piecesPerBatch: 1 }], [], nextKey);
    expect(out.lines[0]).toMatchObject({ pieces: 3, batches: 3, outcome: 'inserted' });
    expect(out.rows[0].batchCount).toBe('3');
    // Stesso lessico del piano: dosi, non infornate.
    expect(bookingToPlanPassage(out, 1, NOW).facts[0].value).toBe('1 prenotazione · Crostata 3 pz → 3 dosi');
  });

  it('non confonde le porzioni con i pezzi mancanti dopo la riserva', () => {
    const out = applyBookingsToPlan([bookings[0]], [{ ...recipes[0], piecesPerBatch: null }], [], nextKey,
      [{ recipeId: 'torta', reservedNow: 2 }]);
    expect(out.rows).toEqual([]);
    expect(out.withoutYield).toEqual([{ name: 'Torta', missing: 8 }]);
    expect(bookingToPlanPassage(out, 1, NOW).tone).toBe('warning');
  });

  it('riga vuota iniziale sostituita dalle prenotazioni', () => {
    const out = applyBookingsToPlan([bookings[1]], recipes, [{ key: 9, recipeId: '', batchCount: '1', notes: '' }], nextKey);
    expect(out.rows.every((r) => r.recipeId !== '')).toBe(true);
    expect(out.rows).toHaveLength(2);
  });
});

describe('consegna, prenotazione creata, piano, vendita', () => {
  it('consegna: banco non scalato, prossima azione vendita', () => {
    const m = bookingDeliveryPassage({ customerName: 'Rossi', deliveredAt: '2026-11-26T08:00:00Z', itemsCount: 2, unlinkedItems: 1, actor: 'da te' }, NOW);
    expect(m.facts[1].value).toContain('non ancora scalato');
    expect(m.residual).toContain('1 riga personalizzata');
    expect(m.next!.href).toBe('#registra-vendita');
  });

  it('prenotazione creata e ritentativo', () => {
    const input = { id: 'c1', customerName: 'Rossi', pickupDate: '2026-11-28', pickupTime: '16:00:00', itemsCount: 2, withRecipe: 1, replayed: false, createdAt: '2026-11-26T08:00:00Z', actor: 'da te' };
    const m = bookingCreatedPassage(input, NOW);
    expect(m.title).toBe('Prenotazione di Rossi registrata');
    expect(m.next!.href).toBe('/production/new?data=2026-11-28');
    expect(m.residual).toContain('1 articolo personalizzato');
    const r = bookingCreatedPassage({ ...input, replayed: true }, NOW);
    expect(r.title).toContain('già registrata');
    expect(r.facts.some((f) => f.label === 'Ritentativo')).toBe(true);
  });

  it('piano → esito: righe saltate e lotti scaduti nel residuo', () => {
    const m = planOutcomePassage(
      {
        planId: 'p1', completedAt: '2026-11-26T05:10:00Z', actor: 'da te', consumedCount: 3, lotsUsed: 2, untrackedCount: 1, expiredSkipped: 1,
        skipped: [{ recipeName: 'Biscotto', ingredientName: 'Zucchero' }],
        output: [{ recipeName: 'Pane', quantity: 20, ingredientsComplete: true }],
      },
      NOW,
    );
    expect(m.title).toContain('scarico incompleto');
    expect(m.residual).toContain('Biscotto · Zucchero');
    expect(m.residual).toContain('lotti scaduti');
    expect(m.next!.href).toBe('#righe-saltate');
    expect(m.confirmedBy).toBe('Confermata da te · oggi alle 06:10');
  });

  it('vendita con righe non collegate: «banco non scalato per N righe» + collega e aggiorna', () => {
    const m = salePassage(
      { saleId: 's1', externalSaleId: 'SC-1', createdAt: '2026-11-26T08:00:00Z', actor: 'da te', deducted: [{ productName: 'Cornetto', quantity: 3, recipeName: 'Cornetto' }], unlinked: [{ productName: 'Torta unicorno', quantity: 1 }] },
      NOW,
    );
    expect(m.title).toBe('Vendita registrata, banco non scalato per 1 riga');
    expect(m.next).toEqual({ label: 'Collega e aggiorna', href: '/sales/s1#collega' });
    expect(m.residual).toContain('Torta unicorno ×1');
    const ok = salePassage({ saleId: 's2', externalSaleId: 'SC-2', createdAt: null, actor: 'da te', deducted: [{ productName: 'Pane', quantity: 1, recipeName: 'Pane' }], unlinked: [] }, NOW);
    expect(ok.tone).toBe('success');
    expect(ok.residual).toBeNull();
  });
});

describe('receiptPassage · misure per intero', () => {
  it('entrato e residuo si leggono interi: 0,0004 kg non diventa «0»', () => {
    const input: ReceiptPassageInput = {
      receiptId: 'r9',
      status: 'partial',
      completedAt: null,
      purchaseOrderId: 'po9',
      lines: [
        { name: 'Vaniglia', qtyExpected: 0.0012, qtyReceived: 0.0008, qtyPosted: 0.0008, unit: 'kg', orderLineItemId: 'ol9' },
        { name: 'Cannella', qtyExpected: 0.0006, qtyReceived: 0.0002, qtyPosted: 0.0002, unit: 'kg', orderLineItemId: null },
      ],
      orderResiduals: [{ name: 'Vaniglia', stillToReceive: 0.0004, unit: 'kg' }],
      actor: 'da te',
      postedAt: '2026-11-26T06:43:00Z',
      ordersHref: (id) => `/orders/${id}`,
      receiptHref: '/receipts/r9',
    };
    const m = receiptPassage(input, NOW)!;
    expect(m.facts[0].value).toBe('2 righe · Vaniglia 0,0008 kg · Cannella 0,0002 kg');
    // 0,0006 − 0,0002 in virgola mobile fa 0,00039999999999999996: si legge 0,0004.
    expect(m.residual).toContain('da ricevere: Vaniglia 0,0004 kg, Cannella 0,0004 kg');
  });
});
