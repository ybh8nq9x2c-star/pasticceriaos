// «Ho coperto tutti i ritiri di domani mattina?» — una sola ripartizione per chat, app e simulazione.
// Mondo MORNING (come la fixture e2e del turno): 07:30 Bar Centrale 30 · 08:00 Hotel Roma 24 · 08:30 Sig.ra Bianchi 12 ·
// 09:00 Sig. Verdi 6 (da confermare) · 11:00 Caffè Sole 10 · 08:00 Sig. Neri 20 annullata. Piano: Brioche 3 dosi da 20.
import { describe, expect, it } from 'vitest';
import {
  coverageAnswer, pickupCoverage, simulationPickupLines, type CoverageInput, type CoverageOrder,
} from '../pickup-coverage';

const BRIOCHE = '11111111-1111-4111-8111-111111111111';
const CROSTATA = '22222222-2222-4222-8222-222222222222';
const SFOGLIA = '33333333-3333-4333-8333-333333333333';
const DAY = '2026-12-08';
const dayLabel = (iso: string) => (iso === DAY ? 'domani, martedì 8 dicembre' : iso);

const order = (id: string, customerName: string, pickupTime: string | null, status: CoverageOrder['status'], items: CoverageOrder['items']): CoverageOrder =>
  ({ id, customerName, pickupTime, status, items });
const brioche = (quantity: number) => [{ id: null, recipeId: BRIOCHE, description: 'Brioche', quantity }];

const MORNING: CoverageOrder[] = [
  order('o1', 'Bar Centrale', '07:30:00', 'confirmed', brioche(30)),
  order('o2', 'Hotel Roma', '08:00:00', 'confirmed', brioche(24)),
  order('o3', 'Sig.ra Bianchi', '08:30:00', 'confirmed', brioche(12)),
  order('o4', 'Sig. Verdi', '09:00:00', 'pending', brioche(6)),
  order('o5', 'Caffè Sole', '11:00:00', 'confirmed', brioche(10)),
  order('o6', 'Sig. Neri', '08:00:00', 'cancelled', brioche(20)),
];
const ACCEPTANCE = MORNING.filter((o) => o.id !== 'o5');

const RECIPES = [
  { id: BRIOCHE, name: 'Brioche', piecesPerBatch: 20 },
  { id: CROSTATA, name: 'Crostata', piecesPerBatch: 1 },
  { id: SFOGLIA, name: 'Sfoglia', piecesPerBatch: null },
];

function input(over: Partial<CoverageInput> = {}): CoverageInput {
  return {
    date: DAY, until: '12:00', orders: MORNING, recipes: RECIPES, produced: {},
    plan: { id: 'plan-1', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 3, postedBatches: 0 }] },
    ...over,
  };
}

describe('pickupCoverage — fasce in ordine, destinati mai liberi', () => {
  it('il banco comprende il riporto e le vendite, la previsione aggiunge solo le dosi residue', () => {
    const data = input({
      orders: [order('x', 'Bar Centro', '09:00', 'confirmed', brioche(20))],
      plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 1.7, postedBatches: 1 }] },
      produced: { [BRIOCHE]: 12 },
      counter: { [BRIOCHE]: { onHand: 5, produced: 12, unverifiedDeliveries: 0 } },
    });
    const before = pickupCoverage(data);
    expect(before.products[0]).toMatchObject({
      available: 19, missing: 1, extraBatches: 0.3, afterExtra: { free: 5, missing: 0 },
      counter: { onHand: 5, reserved: 20, reservedNow: 5, free: 0, missing: 15 },
    });
    expect(coverageAnswer(before, dayLabel).offer?.label).toBe('Simula +0,3 dosi');
    const after = pickupCoverage({
      ...data, produced: { [BRIOCHE]: 29 },
      plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 1.7, postedBatches: 1.7 }] },
    });
    expect(after.products[0]).toMatchObject({ available: 22, missing: 0, counter: { onHand: 22, reservedNow: 20, free: 2 } });
    expect(coverageAnswer(after, dayLabel).lines[0]).toContain('Riservati 20 su 20');
  });

  it('senza la lettura del banco di oggi nessuna promessa e nessuna nuova dose automatica', () => {
    const c = pickupCoverage(input({ counter: null }));
    expect(c.verdict).toBe('unknown');
    expect(c.products[0]).toMatchObject({ available: null, free: null, missing: null, extraBatches: null });
    const answer = coverageAnswer(c, dayLabel);
    expect(answer.offer).toBeNull();
    expect(answer.lines[0]).toContain('non riesco a leggere il banco');
    expect(simulationPickupLines(c, dayLabel)[0]).toContain('Non riesco a leggere il banco');
  });

  it('MORNING fino alle 12: 82 prenotate, 60 nel piano, 22 da pianificare, prima fascia scoperta alle 08:30', () => {
    const c = pickupCoverage(input());
    expect(c.verdict).toBe('short');
    const b = c.products[0];
    expect(b.recipeId).toBe(BRIOCHE);
    expect(b).toMatchObject({ planned: 60, produced: 0, available: 60, destined: 82, pending: 6, ready: 0, delivered: 0, free: 0, missing: 22, extraBatches: 2 });
    expect(b.window).toEqual({ booked: 82, missing: 22 });
    expect(b.slots.map((s) => [s.time, s.booked, s.covered, s.missing])).toEqual([
      ['07:30', 30, 30, 0], ['08:00', 24, 24, 0], ['08:30', 12, 6, 6], ['09:00', 6, 0, 6], ['11:00', 10, 0, 10],
    ]);
    // Con UNA dose in più le 11:00 restano senza 2 brioche e al banco non va nulla: con due, 18 libere.
    expect(b.afterExtra).toEqual({ free: 18, missing: 0 });
    expect(c.cancelled).toEqual([{ customerName: 'Sig. Neri', time: '08:00', pieces: 20 }]);
  });

  it('entro le 9: 72 prenotate, 12 da pianificare; dopo le 9 altre 10, che una dose in più non copre', () => {
    const b = pickupCoverage(input({ until: '09:00' })).products[0];
    expect(b.window).toEqual({ booked: 72, missing: 12 });
    expect(b.later).toEqual({ booked: 10, missing: 10 });
    expect(b.extraBatches).toBe(1);
    expect(b.afterExtra).toEqual({ free: 0, missing: 2 });
  });

  it('accettazione (72 entro le 9, nient\'altro nel giorno): 12 da pianificare, una dose in più, 8 liberi per il banco', () => {
    const b = pickupCoverage(input({ orders: ACCEPTANCE })).products[0];
    expect(b.window).toEqual({ booked: 72, missing: 12 });
    expect(b.extraBatches).toBe(1);
    expect(b.afterExtra).toEqual({ free: 8, missing: 0 });
  });

  it('dopo la sfornata: prodotto dichiarato (54 su 60), ritirati e pronti distinti, nessun pezzo destinato contato libero', () => {
    const orders = MORNING.map((o) => (o.id === 'o1' ? { ...o, status: 'delivered' as const } : o.id === 'o2' ? { ...o, status: 'ready' as const } : o));
    const c = pickupCoverage(input({ orders, produced: { [BRIOCHE]: 54 }, plan: { id: 'plan-1', status: 'in_progress', items: [{ recipeId: BRIOCHE, batches: 3, postedBatches: 3 }] } }));
    const b = c.products[0];
    expect(b).toMatchObject({ planned: 60, produced: 54, available: 54, destined: 52, ready: 24, delivered: 30, free: 0, missing: 28 });
    expect(b.slots.map((s) => [s.time, s.covered, s.missing])).toEqual([['07:30', 30, 0], ['08:00', 24, 0], ['08:30', 0, 12], ['09:00', 0, 6], ['11:00', 0, 10]]);
  });

  it('dosi non ancora sfornate contano come disponibili; l\'ottenuto dichiarato sostituisce il previsto', () => {
    const b = pickupCoverage(input({ produced: { [BRIOCHE]: 18 }, plan: { id: 'p', status: 'in_progress', items: [{ recipeId: BRIOCHE, batches: 4, postedBatches: 1 }] } })).products[0];
    expect(b.available).toBe(18 + 3 * 20);
    expect(b.planned).toBe(80);
  });

  it('senza piano: tutto da pianificare, dosi in più dal numero intero di dosi', () => {
    const c = pickupCoverage(input({ orders: ACCEPTANCE, plan: null }));
    expect(c.planStatus).toBeNull();
    expect(c.products[0]).toMatchObject({ planned: 0, available: 0, missing: 72, extraBatches: 4 });
    expect(c.products[0].afterExtra).toEqual({ free: 8, missing: 0 });
  });

  it('più clienti nella stessa fascia: si dice quanti mancano alla fascia, senza scegliere il cliente', () => {
    const orders = [order('a', 'Hotel Roma', '08:00', 'confirmed', brioche(24)), order('b', 'Bar Sport', '08:00', 'confirmed', brioche(20))];
    const b = pickupCoverage(input({ orders, plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 2, postedBatches: 0 }] } })).products[0];
    expect(b.slots).toHaveLength(1);
    expect(b.slots[0]).toMatchObject({ time: '08:00', booked: 44, covered: 40, missing: 4 });
    expect(b.slots[0].customers.map((x) => x.name)).toEqual(['Hotel Roma', 'Bar Sport']);
  });

  it('voce senza ricetta: non contata, elencata con quantità; il resto resta calcolato', () => {
    const orders = [...ACCEPTANCE, order('o7', 'Sig. Rossi', '08:45', 'confirmed', [{ id: 'it-7', recipeId: null, description: 'brioche vuote', quantity: 6 }])];
    const c = pickupCoverage(input({ orders }));
    expect(c.products[0].window).toEqual({ booked: 72, missing: 12 });
    expect(c.unlinked).toEqual([{ orderId: 'o7', itemId: 'it-7', customerName: 'Sig. Rossi', time: '08:45', description: 'brioche vuote', quantity: 6 }]);
  });

  it('senza orario: fuori dalla mattina, contati nel giorno', () => {
    const orders = [...ACCEPTANCE, order('o8', 'Sig. Gialli', null, 'confirmed', brioche(5))];
    const b = pickupCoverage(input({ orders, plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 4, postedBatches: 0 }] } })).products[0];
    expect(b.window).toEqual({ booked: 72, missing: 0 });
    expect(b.noTime).toEqual({ booked: 5, missing: 0 });
    expect(b.free).toBe(3);
  });

  it('assegna i pezzi prima ai ritiri con orario, gli articoli già ritirati senza ricetta non impegnano il piano', () => {
    const orders = [
      order('x', 'Bar', null, 'confirmed', brioche(4)),
      order('y', 'Hotel', '08:00', 'ready', brioche(5)),
      order('z', 'Caffè', '09:00', 'delivered', [{ id: 'a', recipeId: null, description: 'Torta', quantity: 3 }]),
    ];
    const c = pickupCoverage(input({ orders, plan: null, produced: { [BRIOCHE]: 6 } }));
    expect(c.unlinked).toEqual([]);
    expect(c.verdict).toBe('covered');
    expect(c.products[0].slots.map(s => [s.time, s.covered, s.missing])).toEqual([['08:00', 5, 0], [null, 1, 3]]);
  });

  it('resa in pezzi sconosciuta: copertura indeterminata per quella ricetta, mai zero', () => {
    const orders = [...ACCEPTANCE, order('o9', 'Pasticceria Blu', '10:00', 'confirmed', [{ id: null, recipeId: SFOGLIA, description: 'Sfoglia', quantity: 4 }])];
    const c = pickupCoverage(input({ orders, plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 4, postedBatches: 0 }, { recipeId: SFOGLIA, batches: 1, postedBatches: 0 }] } }));
    const s = c.products.find((p) => p.recipeId === SFOGLIA)!;
    expect(s).toMatchObject({ planned: null, available: null, missing: null, extraBatches: null, free: null });
    expect(c.verdict).toBe('unknown');
  });

  it('un piano salvato non rende pronta una prenotazione: «pronto» viene solo dallo stato del banco', () => {
    const b = pickupCoverage(input({ plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 5, postedBatches: 0 }] } })).products[0];
    expect(b).toMatchObject({ planned: 100, ready: 0, missing: 0, free: 18 });
  });
});

describe('coverageAnswer — la risposta in chat e nell\'app', () => {
  it('accettazione: 12 pezzi restano da pianificare e l\'offerta «Simula 1 dose in più» con il piano intero', () => {
    const a = coverageAnswer(pickupCoverage(input({ orders: ACCEPTANCE })), dayLabel);
    expect(a.headline).toBe('Ritiri di domani, martedì 8 dicembre, fino alle 12: non tutti coperti dal piano');
    expect(a.lines.join('\n')).toMatch(/Brioche: 72 prenotate, 60 nel piano \(3 dosi da 20\)\. Restano da pianificare 12 brioche\./u);
    expect(a.lines).toContain('• 08:30 Sig.ra Bianchi 12 · ne mancano 6');
    expect(a.lines).toContain('• 09:00 Sig. Verdi 6, da confermare · ne mancano 6');
    expect(a.lines.join('\n')).toMatch(/Non contata: 1 prenotazione annullata \(Sig\. Neri, 20\)\./u);
    expect(a.lines.join('\n')).toMatch(/Pianificate 60 · prodotte 0 · destinate ai ritiri 72 \(6 da confermare\) · pronte 0 · ritirate 0/u);
    expect(a.offer).toEqual({
      label: 'Simula 1 dose in più',
      planDate: DAY,
      existing: 'replace',
      items: [{ recipeId: BRIOCHE, recipeName: 'Brioche', batchCount: 4, piecesPerBatch: 20, line: '1 dose in più per i ritiri' }],
    });
  });

  it('MORNING: 22 da pianificare, due dosi; la frase dice che una sola non basta per le 11:00', () => {
    const a = coverageAnswer(pickupCoverage(input()), dayLabel);
    expect(a.lines.join('\n')).toMatch(/Restano da pianificare 22 brioche\./u);
    expect(a.offer?.label).toBe('Simula 2 dosi in più');
    expect(a.offer?.items[0].batchCount).toBe(5);
    expect(a.offer!.label.length).toBeLessThanOrEqual(20);
  });

  it('tutto coperto: nessuna offerta, i pezzi in più per il banco detti', () => {
    const a = coverageAnswer(pickupCoverage(input({ orders: ACCEPTANCE, plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 4, postedBatches: 0 }] } })), dayLabel);
    expect(a.headline).toBe('Ritiri di domani, martedì 8 dicembre, fino alle 12: tutti coperti dal piano');
    expect(a.lines.join('\n')).toMatch(/8 in più che puoi destinare al banco/u);
    expect(a.offer).toBeNull();
  });

  it('piano non in bozza: nessuna simulazione offerta (il piano in lavorazione non si riscrive)', () => {
    const a = coverageAnswer(pickupCoverage(input({ plan: { id: 'p', status: 'in_progress', items: [{ recipeId: BRIOCHE, batches: 3, postedBatches: 0 }] } })), dayLabel);
    expect(a.offer).toBeNull();
  });

  it('dopo la sfornata non si «pianifica»: mancano, con lo sfornato e gli stati distinti', () => {
    const orders = MORNING.map((o) => (o.id === 'o1' ? { ...o, status: 'delivered' as const } : o.id === 'o2' ? { ...o, status: 'ready' as const } : o));
    const a = coverageAnswer(pickupCoverage(input({ orders, produced: { [BRIOCHE]: 54 }, plan: { id: 'p', status: 'completed', items: [{ recipeId: BRIOCHE, batches: 3, postedBatches: 3 }] } })), dayLabel);
    const all = a.lines.join('\n');
    expect(all).toMatch(/Brioche: 82 prenotate, 60 nel piano \(3 dosi da 20\), 54 già sfornate\. Ne mancano 28\./u);
    expect(all).not.toMatch(/Restano da pianificare/u);
    expect(all).toMatch(/Pianificate 60 · prodotte 54 · destinate ai ritiri 52 \(6 da confermare\) · pronte 24 · ritirate 30\./u);
    expect(a.offer).toBeNull();
  });

  it('una ricetta che non si trova più non prende il nome di un cliente', () => {
    const c = pickupCoverage({ ...input({}), recipes: [] });
    expect(c.products[0].recipeName).toBe('Ricetta senza nome');
  });

  it('nessuna prenotazione', () => {
    const a = coverageAnswer(pickupCoverage(input({ orders: [] })), dayLabel);
    expect(a.headline).toBe('Nessun ritiro prenotato per domani, martedì 8 dicembre, fino alle 12');
    expect(a.offer).toBeNull();
  });
});

describe('simulationPickupLines — anteprima della simulazione', () => {
  it('accettazione con una dose in più: coperti i 72, 8 da destinare al banco', () => {
    const c = pickupCoverage(input({ orders: ACCEPTANCE, until: null, plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 4, postedBatches: 0 }] } }));
    expect(simulationPickupLines(c, dayLabel)).toEqual(['Ritiri di domani, martedì 8 dicembre: 72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.']);
  });

  it('MORNING con una dose in più: ne mancano 2 per il ritiro delle 11:00', () => {
    const c = pickupCoverage(input({ until: null, plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 4, postedBatches: 0 }] } }));
    expect(simulationPickupLines(c, dayLabel)).toEqual(['Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 80 ne mancano 2 per il ritiro delle 11:00 (Caffè Sole).']);
  });
});
