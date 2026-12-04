// DDT → catalogo: nessun collegamento silenzioso (4 dicembre 2026).
// Sul codice di prima le prime due prove falliscono: la lettura collegava una riga all'ingrediente
// il cui nome era CONTENUTO nella descrizione, quindi due farine diverse diventavano «Farina 00» e
// il riepilogo non lo mostrava. Documento sintetico, stessa struttura a colonne del caso reale.
import { describe, expect, it } from 'vitest';
import { amendReceiving } from '../receiving-amend';
import { readDocument } from '../reading';
import { CATALOG } from './fixtures';
import { ddtColumns } from './ddt-columns.fixture';

export const TWO_FLOURS = [
  'FC10 | FARINA 00 PER CROISSANT SACCO 10KG | 4 | KG | 40.0 | 31/10/2027 | 1.29000 | -10.00 | 46.44',
  'FB25 | FARINA 00 PER BISCOTTERIA SACCO 25KG | 1 | KG | 25.0 | 30/11/2027 | 0.80000 | -10.00 | 18.00',
  'BUR5 | BURRO PER PASTICCERIA PANETTO | 5 | KG | 5.0 | 15/01/2027 | 9.20000 | -10.00 | 41.40',
];

describe('lettura del DDT: una parola in comune non è un collegamento', () => {
  const reading = readDocument(ddtColumns({ number: '5101', rows: TWO_FLOURS, total: '105,84' }), [], CATALOG);

  it('due farine diverse NON diventano entrambe «Farina 00»; «Burro per pasticceria» non diventa «Burro»', () => {
    expect(reading.lines.map((l) => l.description)).toEqual([
      'FARINA 00 PER CROISSANT SACCO 10KG', 'FARINA 00 PER BISCOTTERIA SACCO 25KG', 'BURRO PER PASTICCERIA PANETTO',
    ]);
    expect(reading.lines.map((l) => l.ingredientProductId)).toEqual([null, null, null]);
  });

  it('4 colli · KG · 40,0 resta 40 kg, e la riga porta il codice articolo del fornitore', () => {
    expect(reading.lines[0]).toMatchObject({ quantity: 40, unit: 'kg', code: 'FC10' });
    expect(reading.lines.map((l) => (l as { code?: string | null }).code)).toEqual(['FC10', 'FB25', 'BUR5']);
  });

  it('un nome scritto IDENTICO a un solo ingrediente resta collegato', () => {
    const exact = readDocument(ddtColumns({ number: '5102', rows: ['Z1 | ZUCCHERO | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45'], total: '10,45' }), [], CATALOG);
    expect(exact.lines[0].ingredientProductId).toBe('i-zucchero');
  });
});

describe('rettifiche scritte su un riepilogo di merce arrivata', () => {
  const rows = [
    { description: 'FARINA 00 PER CROISSANT SACCO 10KG', product: null },
    { description: 'BURRO PER PASTICCERIA PANETTO', product: 'Burro' },
    { description: 'LIEVITO SECCO BARATTOLO', product: null },
    { description: 'FARINA 00 PER BISCOTTERIA SACCO 25KG', product: null },
  ];
  const fix = (said: string) => amendReceiving(said, rows, CATALOG.ingredients);

  it('«del burro ne sono arrivati 8 kg» → solo quella riga, 8 kg detti', () => {
    expect(fix('del burro ne sono arrivati 8 kg')).toEqual({ kind: 'patch', patches: [{ index: 1, received: { quantity: 8, unit: 'kg' } }] });
  });
  it('«il lievito non è arrivato» → quantità zero, la riga resta nel documento', () => {
    expect(fix('il lievito non è arrivato')).toEqual({ kind: 'patch', patches: [{ index: 2, received: { quantity: 0, unit: null } }] });
  });
  it('«riga 1: 36 kg» → per numero di riga', () => {
    expect(fix('riga 1: 36 kg')).toEqual({ kind: 'patch', patches: [{ index: 0, received: { quantity: 36, unit: 'kg' } }] });
  });
  it('«della farina ne sono arrivati 30 kg» con due farine → non scelgo io: chiedo la riga', () => {
    expect(fix('della farina ne sono arrivati 30 kg')).toEqual({ kind: 'ambiguous', rows: [0, 3] });
  });
  it('«la riga 1 è farina 00» → collegamento scelto; «la riga 3 è un prodotto nuovo» → prodotto distinto', () => {
    expect(fix('la riga 1 è farina 00')).toEqual({ kind: 'patch', patches: [{ index: 0, link: { kind: 'existing', productId: 'i-farina' } }] });
    expect(fix('la riga 3 è un prodotto nuovo')).toEqual({ kind: 'patch', patches: [{ index: 2, link: { kind: 'new' } }] });
  });
  it('una frase che non parla del riepilogo non lo tocca', () => {
    expect(fix('quanto zucchero mi resta?')).toBeNull();
    expect(fix('domani 40 brioche')).toBeNull();
  });
});
