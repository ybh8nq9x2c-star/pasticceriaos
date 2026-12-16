// «Quanti pezzi posso vendere adesso tenendo da parte quelli dei ritiri di oggi?» — pezzi liberi al banco.
// Ritiri del caso (come pickup-coverage.test.ts): 07:30 Bar Centrale 30 · 08:00 Hotel Roma 24 · 08:30 Sig.ra Bianchi 12 ·
// 09:00 Sig. Verdi 6 = 72 brioche; 08:00 Sig. Neri 20 annullata.
import { describe, expect, it } from 'vitest';
import { pickupCoverage, type CoverageOrder } from '@/modules/production/pickup-coverage';
import {
  availabilityNote, checkCounterSale, counterAvailability, counterReservations, decisionBasis, freeLabel, overrideNote, saleWarning, uncertaintyNotes, unlinkedNote,
  type CounterStock,
} from '../counter-availability';

const BRIOCHE = '11111111-1111-4111-8111-111111111111';
const CROSTATA = '22222222-2222-4222-8222-222222222222';
const DAY = '2026-12-10';

const order = (id: string, customerName: string, pickupTime: string | null, status: CoverageOrder['status'], items: CoverageOrder['items']): CoverageOrder =>
  ({ id, customerName, pickupTime, status, items });
const brioche = (quantity: number) => [{ id: null, recipeId: BRIOCHE, description: 'Brioche', quantity }];
/** Registro: saldo, venduto oggi, di cui dalla vendita rapida del Banco (null = non letto). */
const stock = (onHand: number, soldToday = 0, quickSoldToday: number | null = 0): CounterStock[] => [{ recipeId: BRIOCHE, name: 'Brioche', onHand, soldToday, quickSoldToday }];

const SEVENTY_TWO: CoverageOrder[] = [
  order('o1', 'Bar Centrale', '07:30:00', 'confirmed', brioche(30)),
  order('o2', 'Hotel Roma', '08:00:00', 'confirmed', brioche(24)),
  order('o3', 'Sig.ra Bianchi', '08:30:00', 'ready', brioche(12)),
  order('o4', 'Sig. Verdi', '09:00:00', 'pending', brioche(6)),
  order('o6', 'Sig. Neri', '08:00:00', 'cancelled', brioche(20)),
];
const TWELVE: CoverageOrder[] = [
  order('a', 'Sig.ra Bianchi', '08:30:00', 'confirmed', brioche(6)),
  order('b', 'Sig. Verdi', '09:00:00', 'confirmed', brioche(6)),
];
/** Il caso del rilascio: il ritiro delle 08:30 (6) è consegnato, quello delle 09:00 (6) è ancora prenotato. */
const DELIVERED_AND_OPEN: CoverageOrder[] = [order('a', 'Sig.ra Bianchi', '08:30:00', 'delivered', brioche(6)), TWELVE[1]];
const one = (orders: CoverageOrder[] | null, s: CounterStock[] | null) => counterAvailability({ stock: s, orders });
const cart = (quantity: number) => [{ recipeId: BRIOCHE, name: 'Brioche', quantity }];

describe('Pezzi riservati al banco e nella produzione', () => {
  it('riserva i pezzi ottenuti, poi li libera contestualmente alla vendita senza sottrarli di nuovo', () => {
    const ready = order('x', 'Bar', '11:00', 'ready', brioche(2));
    const before = one([ready], stock(10));
    expect(counterReservations(before)).toMatchObject([{ onHand: 10, reservedNow: 2, free: 8, missing: 0 }]);
    expect(checkCounterSale(before, cart(9)).needsConfirm).toBe(true);
    const after = one([{ ...ready, status: 'delivered' }], [{ ...stock(8, 2)[0], linkedToday: 2 }]);
    expect(counterReservations(after)).toEqual([]);
    expect(after.products[0]).toMatchObject({ free: 8, reserved: 0, doubt: null });
    expect(one([{ ...ready, status: 'cancelled' }], stock(10)).products[0].free).toBe(10);
  });

  it('distingue il banco non letto, vuoto e sotto zero', () => {
    expect(counterReservations(one(TWELVE, null))).toBeNull();
    expect(counterReservations(one(null, stock(5)))).toBeNull();
    for (const rows of [[], stock(-1)]) {
      expect(counterReservations(one(TWELVE, rows))).toMatchObject([{ reserved: 12, reservedNow: 0, missing: 12, free: 0 }]);
    }
  });

  it('le consegne da verificare riducono la riserva disponibile anche nella previsione del piano', () => {
    const av = one(DELIVERED_AND_OPEN, stock(10));
    const reservation = counterReservations(av)![0];
    expect(reservation).toMatchObject({ reserved: 6, reservedNow: 4, missing: 2, free: 0, uncertain: true });
    const plan = pickupCoverage({
      date: DAY, until: null, orders: DELIVERED_AND_OPEN, recipes: [{ id: BRIOCHE, name: 'Brioche', piecesPerBatch: 12 }],
      plan: { id: 'p', status: 'draft', items: [{ recipeId: BRIOCHE, batches: 1, postedBatches: 0 }] },
      produced: {}, counter: { [BRIOCHE]: { onHand: 10, produced: 0, unverifiedDeliveries: 6 } },
    });
    expect(plan.products[0]).toMatchObject({ counter: { reservedNow: 4, missing: 2, free: 0 }, missing: 0, free: 10 });
  });
});

describe('counterAvailability — a banco, per i ritiri, liberi ora', () => {
  it('70 a banco, 72 per i ritiri: zero liberi, ne mancano 2 al ritiro delle 09:00; l\'annullata non conta, «pronto» resta nel saldo', () => {
    const b = one(SEVENTY_TWO, stock(70)).products[0];
    expect(b).toMatchObject({ onHand: 70, reserved: 72, ready: 12, free: 0, missing: 2, deliveredUnsold: 0, doubt: null });
    expect(b.shortSlots).toEqual([{ time: '09:00', customers: [{ name: 'Sig. Verdi', quantity: 6 }], missing: 2 }]);
    expect(availabilityNote(b)).toBe('Mancano 2 pz per il ritiro delle 09:00, Sig. Verdi.');
    expect(freeLabel(b)).toBe('0');
  });

  it('dopo una vendita rapida di 1 pezzo: 69 a banco, ne mancano 3', () => {
    expect(one(SEVENTY_TWO, stock(69, 1, 1)).products[0]).toMatchObject({ onHand: 69, reserved: 72, free: 0, missing: 3, doubt: null });
  });

  it('10 a banco, 12 prenotate, 20 da sfornare: zero liberi ORA; i 20 contano solo nella pianificazione (pickup-coverage)', () => {
    expect(one(TWELVE, stock(10)).products[0]).toMatchObject({ onHand: 10, reserved: 12, free: 0, missing: 2 });
    // La pianificazione, con gli stessi ritiri e la dose ancora da sfornare, ne vede 18 in più: è un'altra domanda.
    const planning = pickupCoverage({
      date: DAY, until: null, orders: TWELVE, produced: { [BRIOCHE]: 10 },
      recipes: [{ id: BRIOCHE, name: 'Brioche', piecesPerBatch: 20 }],
      plan: { id: 'p', status: 'in_progress', items: [{ recipeId: BRIOCHE, batches: 2, postedBatches: 1 }] },
    }).products[0];
    expect(planning.free).toBe(18);
    // Registrata la sfornata effettiva (+20 a banco): solo allora i pezzi sono liberi.
    expect(one(TWELVE, stock(30)).products[0]).toMatchObject({ free: 18, missing: 0 });
  });

  it('20 a banco, 12 prenotate: 8 liberi, nessuna nota', () => {
    const b = one(TWELVE, stock(20)).products[0];
    expect(b).toMatchObject({ free: 8, missing: 0, doubt: null });
    expect(availabilityNote(b)).toBeNull();
    expect(uncertaintyNotes(b)).toEqual([]);
  });

  it('prenotazione annullata: i suoi pezzi tornano liberi', () => {
    const orders = [TWELVE[0], order('b', 'Sig. Verdi', '09:00:00', 'cancelled', brioche(6))];
    expect(one(orders, stock(20)).products[0]).toMatchObject({ reserved: 6, free: 14, doubt: null });
  });

  it('ritiri non letti: mai «per i ritiri 0», i liberi non si sanno', () => {
    const b = one(null, stock(20)).products[0];
    expect(b).toMatchObject({ onHand: 20, reserved: null, free: null, missing: null });
    expect(freeLabel(b)).toBe('?');
    expect(availabilityNote(b)).toContain('non so quanti pezzi sono liberi');
  });

  it('voce senza ricetta di un ritiro aperto: non è di nessun prodotto, si elenca', () => {
    const orders = [...TWELVE, order('t', 'Sig.ra Rossi', '10:00:00', 'confirmed', [{ id: 'i1', recipeId: null, description: 'Brioche alla crema', quantity: 4 }])];
    const av = one(orders, stock(20));
    expect(av.products[0]).toMatchObject({ reserved: 12, free: 8 });
    expect(av.unlinked).toEqual([{ customerName: 'Sig.ra Rossi', time: '10:00', description: 'Brioche alla crema', quantity: 4 }]);
    expect(unlinkedNote(av.unlinked)).toContain('i pezzi liberi potrebbero essere meno');
  });

  it('saldo sotto zero: zero liberi, tutto mancante, e si dice che va contato', () => {
    const b = one(TWELVE, stock(-3)).products[0];
    expect(b).toMatchObject({ onHand: -3, free: 0, missing: 12 });
    expect(uncertaintyNotes(b)).toEqual(['Il registro del banco è sotto zero: va contato.']);
  });

  it('prodotto prenotato senza riga nel registro: zero a banco, col nome della ricetta', () => {
    const av = counterAvailability({ stock: [], orders: TWELVE, recipeNames: { [BRIOCHE]: 'Brioche' } });
    expect(av.products).toMatchObject([{ name: 'Brioche', onHand: 0, reserved: 12, free: 0, missing: 12 }]);
  });
});

describe('ritiri consegnati: che cosa dicono i totali, senza un legame vendita–ritiro', () => {
  it('se una delle due consegne ha una vendita associata, solo l’altra resta da verificare', () => {
    const orders = [DELIVERED_AND_OPEN[0], order('c', 'Hotel Roma', '08:45:00', 'delivered', brioche(6)), TWELVE[1]];
    const av = one(orders, [{ ...stock(14, 6, 0)[0], linkedToday: 6 }]);
    expect(av.products[0]).toMatchObject({ free: 8, unverifiedDeliveries: 6, doubt: { free: 2, missing: 0 } });
    expect(uncertaintyNotes(av.products[0])[0]).toContain('Dei 12 pz consegnati, restano da verificare 6 pz');
    const sale = checkCounterSale(av, cart(3));
    expect(sale.lines[0]).toMatchObject({ sureFree: 2, over: 1, missingAfter: 1 });
    expect(saleWarning(sale).lines[0]).toContain('ai ritiri mancherà 1 pz');
  });

  it('una quantità oltre il saldo senza prenotazioni non attribuisce i pezzi a clienti inesistenti', () => {
    const sale = checkCounterSale(one([], stock(1)), cart(2));
    expect(sale.needsConfirm).toBe(true);
    expect(saleWarning(sale).title).toBe('La vendita supera i pezzi a banco');
  });

  it('consegnato SENZA vendita (20 a registro, 6 consegnati, 6 prenotati): i due dati certi restano, i liberi sono «da 8 a 14»', () => {
    const b = one(DELIVERED_AND_OPEN, stock(20, 0)).products[0];
    // Certi: saldo del registro e pezzi ancora prenotati. Il saldo non si corregge.
    expect(b).toMatchObject({ onHand: 20, reserved: 6, free: 14, deliveredToday: 6, pickupSalesToday: 0, deliveredUnsold: 6 });
    expect(b.doubt).toEqual({ free: 8, missing: 0, shortSlots: [] });
    expect(freeLabel(b)).toBe('da 8 a 14');
    expect(uncertaintyNotes(b)).toEqual(['Liberi incerti: oggi risultano consegnati 6 pz e vendite che possono essere dei ritiri per 0 pz. Se i pezzi consegnati sono usciti dal banco senza una vendita, i liberi sono 8. Se la vendita del ritiro non è stata registrata, registrala.']);
  });

  it('caso inverso, consegnato CON la sua vendita: il saldo è già sceso (14), i 6 pezzi non si tolgono una seconda volta', () => {
    const b = one(DELIVERED_AND_OPEN, stock(14, 6)).products[0];
    expect(b).toMatchObject({ onHand: 14, reserved: 6, free: 8, missing: 0, deliveredToday: 6, pickupSalesToday: 6, deliveredUnsold: 0, doubt: null });
    expect(freeLabel(b)).toBe('8');
    expect(uncertaintyNotes(b)).toEqual([]);
    expect(checkCounterSale(one(DELIVERED_AND_OPEN, stock(14, 6)), cart(8)).needsConfirm).toBe(false);
  });

  it('vendite al passaggio dalla vendita rapida: non possono essere la vendita del ritiro, il dubbio resta', () => {
    // 20 sfornate, 6 consegnate senza vendita, 6 vendute al passaggio dal Banco: registro 14, in vetrina 8.
    const b = one(DELIVERED_AND_OPEN, stock(14, 6, 6)).products[0];
    expect(b).toMatchObject({ onHand: 14, free: 8, pickupSalesToday: 0, deliveredUnsold: 6, doubt: { free: 2, missing: 0 } });
    expect(freeLabel(b)).toBe('da 2 a 8');
  });

  it('LIMITE: vendite al passaggio dal form manuale o dalla cassa, pari ai consegnati senza vendita, nascondono il caso', () => {
    // Stessi totali del caso inverso (registro 14, venduti 6, nessuna vendita rapida), ma qui i 6 venduti erano di
    // passanti e il ritiro è uscito senza vendita: in vetrina ce ne sono 8, liberi veri 2. Dai totali è
    // indistinguibile dal caso inverso: si mostrano 8 liberi. Lo distingue solo un legame vendita–ritiro.
    const b = one(DELIVERED_AND_OPEN, stock(14, 6, 0)).products[0];
    expect(b).toMatchObject({ free: 8, deliveredUnsold: 0, doubt: null });
  });

  it('caso misto (due ritiri da 6 consegnati, una sola vendita): il valore basso toglie TUTTI i consegnati', () => {
    // Registro 20 − 6 = 14; consegnati 12, vendite dei ritiri 6: almeno 6 pezzi sono usciti senza vendita. Ma la
    // vendita da 6 potrebbe anche essere di un passante (form manuale): nel caso peggiore mancano tutti e 12.
    const orders = [DELIVERED_AND_OPEN[0], order('c', 'Hotel Roma', '08:45:00', 'delivered', brioche(6)), TWELVE[1]];
    const b = one(orders, stock(14, 6)).products[0];
    expect(b).toMatchObject({ onHand: 14, reserved: 6, free: 8, deliveredToday: 12, deliveredUnsold: 6 });
    expect(b.doubt).toEqual({ free: 0, missing: 4, shortSlots: [{ time: '09:00', customers: [{ name: 'Sig. Verdi', quantity: 6 }], missing: 4 }] });
    expect(freeLabel(b)).toBe('da 0 a 8');
    expect(uncertaintyNotes(b)[0]).toContain('i liberi sono 0 e ai ritiri mancano 4 pz per il ritiro delle 09:00, Sig. Verdi');
  });

  it('LIMITE: dopo una conta che rettifica il saldo (14) il dubbio resta, perché i totali non cambiano: chiede una conferma in più', () => {
    const b = one(DELIVERED_AND_OPEN, stock(14, 0)).products[0];
    expect(freeLabel(b)).toBe('da 2 a 8');
    // La frase non promette che la conta tolga l'incertezza, e non fa registrare due volte la vendita.
    expect(uncertaintyNotes(b)[0]).toContain('Se la vendita del ritiro non è stata registrata, registrala.');
    expect(uncertaintyNotes(b)[0]).not.toContain('conta');
  });

  it('vendite rapide non lette: nessuna vendita vale per i ritiri, il dubbio c\'è', () => {
    expect(one(DELIVERED_AND_OPEN, stock(14, 6, null)).products[0]).toMatchObject({ pickupSalesToday: 0, deliveredUnsold: 6, doubt: { free: 2 } });
  });

  it('carrello da 9 sul caso del rilascio: 8 passano, 9 chiedono una scelta esplicita', () => {
    const av = one(DELIVERED_AND_OPEN, stock(20, 0));
    expect(checkCounterSale(av, cart(8)).needsConfirm).toBe(false);
    const nine = checkCounterSale(av, cart(9));
    expect(nine.needsConfirm).toBe(true);
    expect(nine.lines[0]).toMatchObject({ free: 14, sureFree: 8, over: 1, overByRegister: 0, uncertain: true, missingAfter: 1 });
    expect(saleWarning(nine)).toEqual({
      title: 'Non è certo che questi pezzi siano liberi',
      lines: ['Brioche: non è certo che 9 pz siano liberi. Secondo il registro: a banco 20 · per i ritiri 6 · liberi 14. Ma oggi risultano consegnati 6 pz e vendite che possono essere dei ritiri per 0 pz: se i pezzi consegnati sono usciti dal banco senza una vendita, i liberi sono 8, e vendendo 9 pz ai ritiri mancherà 1 pz per il ritiro delle 09:00, Sig. Verdi.'],
    });
    expect(overrideNote(nine)).toBe('Vendi comunque: Brioche 9 con liberi incerti (a banco 20, per i ritiri 6, consegnati oggi 6, vendite possibili dei ritiri 0, liberi da 8 a 14, mancanti dopo fino a 1).');
  });

  it('dopo «Vendi comunque» di 9 pezzi il dubbio NON sparisce: la tessera resta coerente con l\'avviso', () => {
    // Registro 11, venduti oggi 9, tutti dalla vendita rapida: i consegnati restano senza vendita.
    const b = one(DELIVERED_AND_OPEN, stock(11, 9, 9)).products[0];
    expect(b).toMatchObject({ onHand: 11, reserved: 6, free: 5, deliveredUnsold: 6, doubt: { free: 0, missing: 1 } });
    expect(freeLabel(b)).toBe('da 0 a 5');
    expect(checkCounterSale(one(DELIVERED_AND_OPEN, stock(11, 9, 9)), cart(1)).needsConfirm).toBe(true);
  });

  it('anche dopo 8 pezzi venduti senza avviso: il pezzo successivo chiede', () => {
    const av = one(DELIVERED_AND_OPEN, stock(12, 8, 8));
    expect(av.products[0]).toMatchObject({ free: 6, doubt: { free: 0, missing: 0 } });
    expect(checkCounterSale(av, cart(1))).toMatchObject({ needsConfirm: true, lines: [{ over: 1, uncertain: true, missingAfter: 1 }] });
  });
});

describe('checkCounterSale — l\'avviso al tocco su «Registra vendita»', () => {
  it('20 a banco, 12 prenotate: 8 passano, 9 chiedono conferma', () => {
    const av = one(TWELVE, stock(20));
    expect(checkCounterSale(av, cart(8)).needsConfirm).toBe(false);
    const nine = checkCounterSale(av, cart(9));
    expect(nine.needsConfirm).toBe(true);
    expect(nine.lines[0]).toMatchObject({ over: 1, free: 8, uncertain: false, missingBefore: 0, missingAfter: 1 });
    expect(saleWarning(nine).lines[0]).toBe('Brioche: 1 pz oltre i liberi. A banco 20 · per i ritiri 12 · liberi ora 8. Vendendo 9 pz, ai ritiri mancherà 1 pz per il ritiro delle 09:00, Sig. Verdi.');
  });

  it('70 a banco, 72 per i ritiri, 1 pezzo: conferma; dopo, ne mancano 3', () => {
    const check = checkCounterSale(one(SEVENTY_TWO, stock(70)), cart(1));
    expect(check.needsConfirm).toBe(true);
    expect(check.lines[0]).toMatchObject({ over: 1, missingBefore: 2, missingAfter: 3 });
    expect(saleWarning(check).title).toBe('Questi pezzi sono per i ritiri di oggi');
    expect(overrideNote(check)).toBe('Vendi comunque: Brioche 1 oltre i liberi (a banco 70, per i ritiri 72, mancanti dopo 3).');
  });

  it('la base della decisione cambia se un\'altra cassa vende, se cambia il carrello o la giornata; non per un prodotto fuori dal carrello', () => {
    const both = (b: number, c: number): CounterStock[] => [...stock(b), { recipeId: CROSTATA, name: 'Crostata', onHand: c, soldToday: 0, quickSoldToday: 0 }];
    const basis = (orders: CoverageOrder[], s: CounterStock[], q: number, day = DAY) => decisionBasis(checkCounterSale(one(orders, s), cart(q)), day);
    const before = basis(TWELVE, both(20, 5), 9);
    expect(basis(TWELVE, both(20, 2), 9)).toBe(before);
    expect(basis(TWELVE, both(15, 5), 9)).not.toBe(before);
    expect(basis(TWELVE, both(20, 5), 10)).not.toBe(before);
    expect(basis(TWELVE.slice(0, 1), both(20, 5), 9)).not.toBe(before);
    expect(basis(TWELVE, both(20, 5), 9, '2026-12-11')).not.toBe(before);
  });

  it('cambio di fascia o di cliente a quantità totale invariata: cambia il ritiro indicato, quindi cambia la base', () => {
    const basis = (orders: CoverageOrder[]) => decisionBasis(checkCounterSale(one(orders, stock(20)), cart(9)), DAY);
    const before = basis(TWELVE);
    // Stessi 12 pezzi prenotati, stessi 8 liberi, stesso pezzo mancante: ma ora manca a un altro cliente, a un'altra ora.
    const swapped = [order('a', 'Sig.ra Bianchi', '09:30:00', 'confirmed', brioche(6)), TWELVE[1]];
    const check = checkCounterSale(one(swapped, stock(20)), cart(9));
    expect(check.lines[0]).toMatchObject({ reserved: 12, free: 8, over: 1, missingAfter: 1 });
    expect(saleWarning(check).lines[0]).toContain('per il ritiro delle 09:30, Sig.ra Bianchi');
    expect(basis(swapped)).not.toBe(before);
    const renamed = [TWELVE[0], order('b', 'Hotel Roma', '09:00:00', 'confirmed', brioche(6))];
    expect(basis(renamed)).not.toBe(before);
  });

  it('carrello con due prodotti: l\'avviso è per prodotto, anche per quello che la tessera non mostra', () => {
    const av = counterAvailability({
      stock: [...stock(20), { recipeId: CROSTATA, name: 'Crostata', onHand: 3, soldToday: 0, quickSoldToday: 0 }],
      orders: [...TWELVE, order('c', 'Hotel Roma', '10:00:00', 'confirmed', [{ id: null, recipeId: CROSTATA, description: 'Crostata', quantity: 2 }])],
    });
    const check = checkCounterSale(av, [...cart(8), { recipeId: CROSTATA, name: 'Crostata', quantity: 2 }]);
    expect(check.needsConfirm).toBe(true);
    expect(check.lines.map((l) => [l.name, l.over])).toEqual([['Brioche', 0], ['Crostata', 1]]);
    expect(saleWarning(check).lines).toHaveLength(1);
  });

  it('ritiri o registro non letti: non si sa, quindi si chiede', () => {
    const noPickups = checkCounterSale(one(null, stock(20)), cart(1));
    expect(noPickups).toMatchObject({ needsConfirm: true, pickupsKnown: false });
    expect(saleWarning(noPickups)).toMatchObject({ title: 'Non so se questi pezzi sono liberi' });
    expect(overrideNote(noPickups)).toBe('Vendi comunque: ritiri di oggi non letti.');
    const noStock = checkCounterSale(one(TWELVE, null), cart(1));
    expect(noStock).toMatchObject({ needsConfirm: true, stockKnown: false });
  });

  it('voci senza ricetta: da sole non fermano la vendita, ma l\'avviso le ripete', () => {
    const orders = [...TWELVE, order('t', 'Sig.ra Rossi', null, 'confirmed', [{ id: 'i1', recipeId: null, description: 'Torta', quantity: 1 }])];
    const av = one(orders, stock(20));
    expect(checkCounterSale(av, cart(8)).needsConfirm).toBe(false);
    expect(saleWarning(checkCounterSale(av, cart(9))).lines.at(-1)).toContain('«Torta» di Sig.ra Rossi');
  });
});
