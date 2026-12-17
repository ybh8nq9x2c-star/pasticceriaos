import { describe, expect, it } from 'vitest';
import { readDocument } from '@/modules/whatsapp/reading';
import { practiceDdt } from '@/modules/whatsapp/__tests__/ddt-practice.fixture';
import { attentionLine, goodsCheck, isoOf, lineExceptions, priceFacts, priceText, splitLotsOnOrder, type SheetLine } from '../ddt-practice';

const catalog = { ingredients: [], recipes: [], suppliers: [] } as never;
const sheet = (): SheetLine[] => readDocument(practiceDdt(), [], catalog).lines.map((l, i) => ({
  position: i + 1, code: l.code, description: l.description, quantity: l.quantity, unit: l.unit, unitSaid: l.unitSaid, doubt: l.doubt,
  lot: l.lotNumber, lotUnreadable: l.lotUnreadable, expiry: isoOf(l.expiry), expiryUnreadable: !!l.expiryUnreadable, lots: l.lots ?? null, listed: l.listed ?? null,
}));

describe('pratica da una foto: lettura del DDT di 15 righe', () => {
  it('legge righe, lotti, scadenze, prezzi e il piede separato', () => {
    const reading = readDocument(practiceDdt(), [], catalog);
    expect(reading.number).toBe('3304');
    expect(reading.date).toBe('2026-12-05');
    expect(reading.transportDate).toBe('2026-12-06');
    expect(reading.lines).toHaveLength(15);
    expect(reading.supplierRead).toEqual({ name: expect.stringMatching(/DOLCE FORNITURE/u), vat: '09876543210', email: 'ordini@dolce-forniture.example.test', phone: '0000.11.22.33' });
    expect(reading.amounts).toEqual({ goods: 364, vat: 37.9, transport: 15, other: null, total: 416.9 });
    const [farina, , uova, burro, panna, pirottini] = sheet();
    expect(farina).toMatchObject({ quantity: 40, unit: 'kg', lot: 'LF2611', expiry: '2027-10-31' });
    expect(uova).toMatchObject({ quantity: 1, unit: null, unitSaid: 'CFZ' });
    expect(uova.listed).toEqual({ price: 45, discount: '10%', factor: 0.9, amount: 40.5 });
    expect(burro.lots).toEqual([{ lot: 'A2611', expiry: '12/01/2027' }, { lot: 'B2614', expiry: '20/01/2027' }]);
    expect(panna).toMatchObject({ lot: 'LP9', expiry: null, expiryUnreadable: true });
    expect(pirottini).toMatchObject({ quantity: 1, unit: 'pz' });
  });

  it('dice subito che cosa richiede attenzione', () => {
    const { head, items } = attentionLine({ number: '3304', lines: sheet(), supplierKnown: false });
    expect(head).toBe('DDT 3304 · 15 righe lette.');
    expect(items).toEqual(['nuovo fornitore', 'confezione di Uova fresche cat. a (1 CFZ)', '2 lotti di Burro panetto', 'scadenza di Panna fresca 35%']);
    expect(lineExceptions(sheet()[0])).toEqual([]);
  });

  it('uova: 45 € sconto 10% = 40,50 € → 0,225 €/uovo sul DDT, anche se ne arrivano 170', () => {
    const uova = sheet()[2];
    const facts = priceFacts(uova, 'pz', 180);
    expect(facts).toEqual({ listPrice: 45, priceUnit: 'CFZ', discount: '10%', lineNet: 40.5, normalized: 0.225, normalizedUnit: 'pz', status: 'document_only' });
    expect(priceText(facts)).toBe('45,00 €/CFZ · sconto 10% · netto 40,50 € · 0,225 €/pz');
    // Senza confezione confermata il prezzo per uovo non si calcola (nessuna divisione inventata).
    expect(priceFacts(uova, 'pz', null).normalized).toBeNull();
  });

  it('farina: 4 colli · KG · 40,0 = 40 kg, nessuna moltiplicazione; prezzo per kg', () => {
    const farina = sheet()[0];
    expect(farina.quantity).toBe(40);
    expect(priceFacts(farina, 'kg', null).normalized).toBe(1.2);
    expect(priceFacts(farina, 'g', null).normalized).toBe(0.0012);
  });

  it('il formato nel nome richiede una scelta, il prezzo unitario dipende da come si contano i pezzi', () => {
    const line = { ...sheet()[5], description: 'Pirottini in carta PZ.2000' };
    expect(lineExceptions(line).map(x => x.kind)).toEqual(['pack']);
    expect(priceFacts(line, 'pz', null).normalized).toBeNull();
    expect(priceFacts(line, 'pz', 1).normalized).toBe(3.50);
    expect(priceFacts(line, 'pz', 2000).normalized).toBe(0.00175);
  });

  it('conti che non tornano: prezzo da verificare; DDT senza prezzi: prezzo sconosciuto', () => {
    const wrong = { ...sheet()[1], listed: { price: 1.1, discount: null, factor: 1, amount: 15 } };
    expect(lineExceptions(wrong).map((e) => e.kind)).toEqual(['price']);
    expect(priceFacts(wrong, 'kg', null).status).toBe('to_verify');
    expect(priceFacts({ ...sheet()[1], listed: null }, 'kg', null).status).toBe('unknown');
  });

  it('totale merce = somma dei netti di riga, separato da IVA e trasporto', () => {
    expect(goodsCheck(sheet(), 364)).toEqual({ sum: 364, printed: 364, ok: true });
    expect(goodsCheck(sheet(), 379)?.ok).toBe(false);
  });
});

describe('splitLotsOnOrder (100: più lotti oltre il residuo)', () => {
  const lots = [{ lot: 'A', quantity: 1 }, { lot: 'B', quantity: 4 }];
  it('residuo 2 su 1 + 4: A 1 e B 1 sull\'ordine, B 3 fuori ordine', () => {
    expect(splitLotsOnOrder(lots, 2)).toEqual([
      { lot: 'A', quantity: 1, off: false }, { lot: 'B', quantity: 1, off: false }, { lot: 'B', quantity: 3, off: true },
    ]);
  });
  it('residuo che finisce sul confine di un lotto: nessuna parte a zero', () => {
    expect(splitLotsOnOrder(lots, 1)).toEqual([{ lot: 'A', quantity: 1, off: false }, { lot: 'B', quantity: 4, off: true }]);
  });
  it('residuo a zero: la riga principale resta (a zero), tutto il resto fuori ordine', () => {
    expect(splitLotsOnOrder(lots, 0)).toEqual([
      { lot: 'A', quantity: 0, off: false }, { lot: 'A', quantity: 1, off: true }, { lot: 'B', quantity: 4, off: true },
    ]);
  });
  it('decimali: le parti di un lotto sommano al lotto', () => {
    const parts = splitLotsOnOrder([{ lot: 'A', quantity: 0.3333 }, { lot: 'B', quantity: 0.6667 }], 0.5);
    expect(parts.map((p) => p.quantity)).toEqual([0.3333, 0.1667, 0.5]);
  });
});
