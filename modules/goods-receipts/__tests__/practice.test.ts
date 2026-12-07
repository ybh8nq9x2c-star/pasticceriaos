// 4C — Ricevimento per differenze: la stessa definizione per chat, pagina e servizio.
import { describe, expect, it } from 'vitest';
import type { UnitOfMeasure } from '@/lib/database.types';
import { documentedQuantity, partitionPractice, practiceCheck, type PracticeLineInput } from '../review';

let n = 0;
function line(over: Partial<PracticeLineInput> & { name?: string }): PracticeLineInput & { name: string } {
  n++;
  return {
    id: `l${n}`, name: over.name ?? `Riga ${n}`, productId: `p${n}`, orderLineItemId: `o${n}`, unit: 'kg', qtyExpected: null, qtyReceived: 0, qtyPosted: 0,
    lotNumber: null, expiryDate: null, discrepancyReason: null, lineStatus: 'matched',
    qtyDocumented: 1, documentUnit: 'kg', documentKey: `ddt·k${n}`, openReason: null, receivedBasis: null,
    ...over,
  };
}
const order = (ordered: number, unit: UnitOfMeasure = 'kg', received = 0) => ({ ordered, received, unit });

describe('4C · pratica di un DDT letto', () => {
  it('il DDT di 14 righe del turno: la riga illeggibile e quella incerta sono le differenze, le altre 12 «come sul DDT»', () => {
    const rows: [string, number, number | null, string | null][] = [
      ['Burro', 5, 5, null], ['Farina 00', 25, 25, null], ['Zucchero', 10, 10, null], ['Uova', 6, 6, null], ['Latte intero', 12, 12, null],
      ['Panna fresca', 4, null, 'la quantità sul DDT non si legge: scrivi quella arrivata'], ['Lievito di birra', 1, 1, null], ['Sale fino', 2, 2, null],
      ['Cioccolato fondente', 3, 3, null], ['Marmellata di albicocche', 4, 4, null],
      ['Mandorle pelate', 2, 2.5, 'la lettura non è sicura che 2,5 kg sia di questa riga: verifica la quantità'],
      ['Vaniglia', 0.1, 0.1, null], ['Miele', 2, 2, null], ['Burro di cacao', 1, 1, null],
    ];
    const orderLines: Record<string, ReturnType<typeof order>> = {};
    const lines = rows.map(([name, ordered, onDdt, reason]) => {
      const l = line({ name, unit: name === 'Latte intero' ? 'l' : 'kg', qtyDocumented: onDdt, documentUnit: name === 'Latte intero' ? 'l' : 'kg', openReason: reason });
      orderLines[l.orderLineItemId!] = order(ordered, l.unit);
      return l;
    });
    const p = partitionPractice(lines, orderLines, new Map(lines.map((l) => [l.productId!, l.unit] as const)))!;
    expect(p.differences.map((d) => d.line.name)).toEqual(['Panna fresca', 'Mandorle pelate']);
    expect(p.differences[0].check.why).toEqual(['la quantità sul DDT non si legge: scrivi quella arrivata']);
    expect(p.differences[1].check).toMatchObject({ documented: 2.5, ordered: 2, left: 2 });
    expect(p.differences[1].check.why).toEqual([
      'la lettura non è sicura che 2,5 kg sia di questa riga: verifica la quantità',
      'sul DDT 2,5 kg, ordinati 2 kg',
    ]);
    expect(p.asDocument).toHaveLength(12);
    expect(p.asDocument.find((a) => a.line.name === 'Latte intero')!.check).toMatchObject({ quantity: 12, unit: 'l' });
    expect(p.others).toHaveLength(0);
  });

  it('una riga incerta con la stessa quantità dell\'ordine resta una differenza: il tocco «come sul DDT» non la prende', () => {
    const unsure = line({ qtyDocumented: 3, openReason: 'la lettura non è sicura che 3 kg sia di questa riga: verifica la quantità' });
    const same = line({ qtyDocumented: 3 });
    const p = partitionPractice([unsure, same], { [unsure.orderLineItemId!]: order(3), [same.orderLineItemId!]: order(3) }, new Map())!;
    expect(p.differences.map((d) => d.line.id)).toEqual([unsure.id]);
    expect(p.asDocument.map((a) => a.line.id)).toEqual([same.id]);
  });

  it('toccata da chi riceve (quantità scritta, «come sul DDT», carico) → revisione normale', () => {
    const stated = line({ qtyReceived: 4, receivedBasis: 'stated' });
    const zero = line({ qtyReceived: 0, receivedBasis: 'stated' });
    const posted = line({ qtyReceived: 2, qtyPosted: 2, receivedBasis: 'as_document' });
    const p = partitionPractice([stated, zero, posted], {}, new Map())!;
    expect(p.others.map((l) => l.id)).toEqual([stated.id, zero.id, posted.id]);
    expect(p.differences).toHaveLength(0);
  });

  it('unità: 500 g sul DDT per una riga in kg = 0,5 kg; un\'unità del DDT che non è di magazzino è una differenza', () => {
    expect(documentedQuantity({ qtyDocumented: 500, documentUnit: 'g', unit: 'kg' })).toBe(0.5);
    expect(documentedQuantity({ qtyDocumented: 2, documentUnit: 'KG', unit: 'kg' })).toBe(2);
    expect(documentedQuantity({ qtyDocumented: 1, documentUnit: 'CFZ', unit: 'pz' })).toBeNull();
    const grams = line({ qtyDocumented: 500, documentUnit: 'g' });
    expect(practiceCheck(grams, order(0.5), 'kg')).toMatchObject({ kind: 'as_document', quantity: 0.5 });
    const cfz = line({ qtyDocumented: 1, documentUnit: 'CFZ', unit: 'pz' });
    const check = practiceCheck(cfz, order(1, 'pz'), 'pz');
    expect(check).toMatchObject({ kind: 'difference', why: ['sul DDT 1 CFZ: unità che non si converte in pz'] });
  });

  it('fuori ordine, senza ingrediente, ordine già arrivato in parte', () => {
    expect(practiceCheck(line({ qtyDocumented: 3 }), null, 'kg')).toMatchObject({ kind: 'difference', why: ['sul DDT 3 kg, ma non è nell\'ordine'] });
    expect(practiceCheck(line({ productId: null, qtyDocumented: 3 }), order(3), null)).toMatchObject({ kind: 'difference', why: ['da collegare a un ingrediente del catalogo'] });
    // Ordinati 5, già arrivati 3: il DDT con 2 copre ciò che manca; con 5 è una differenza.
    expect(practiceCheck(line({ qtyDocumented: 2 }), order(5, 'kg', 3), 'kg')).toMatchObject({ kind: 'as_document', quantity: 2, ordered: 5, left: 2 });
    expect(practiceCheck(line({ qtyDocumented: 5 }), order(5, 'kg', 3), 'kg')).toMatchObject({ kind: 'difference', why: ['sul DDT 5 kg, ancora da ricevere 2 kg'] });
    // Un'unità della riga che non si converte in quella dell'ingrediente.
    expect(practiceCheck(line({ unit: 'pz', qtyDocumented: 2, documentUnit: 'pz' }), order(2, 'pz'), 'kg')).toMatchObject({ kind: 'difference', why: ['la riga è in pz, l\'ingrediente in kg: nessuna conversione'] });
  });

  it('senza righe da DDT non c\'è pratica: vale la revisione normale', () => {
    expect(partitionPractice([line({ documentKey: null })], {}, new Map())).toBeNull();
  });
});
