import { describe, expect, it } from 'vitest';
import { isCut, looksLikeDocument, looksLikeRecipe, normalizeTranscript, readDocument, readRecipes, uncertainRows } from '../reading';
import { CATALOG } from './fixtures';

const ddt = (rows: string[], header = 'BIANCHI LATTICINI - Ingrosso alimentare') => [
  header, 'Via Roma 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)', 'Numero: DDT-2026-0500    Data: 01/12/2026',
  'Destinatario: Pasticceria Sintetica', '', 'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE', ...rows, '', 'Totale merce: EUR 89,40',
].join('\n');

describe('lettura di un DDT', () => {
  it('senza un mittente non abbina il solo destinatario presente in rubrica', () => {
    expect(readDocument('Documento di trasporto\nMittente | Destinatario\n[illeggibile] | Molino Verdi\nDescrizione | UM | Quantità\nFarina | kg | 7', [], CATALOG).supplierId).toBeNull();
  });
  it.each([
    'Mittente | Destinatario\nMolino Luna Blu | Molino Verdi',
    'Mittente: Molino Luna Blu, Via del Mulino 8, Borgo Prova\nDestinatario: Molino Verdi',
  ])('non collega il destinatario quando il mittente non è in anagrafica · %s', header => {
    const result = readDocument('Documento di trasporto\n' + header + '\nDescrizione | UM | Quantità\nFarina | kg | 7', [], CATALOG);
    expect(result.supplierSaid).toBe('Molino Luna Blu');
    expect(result.supplierId).toBeNull();
  });
  // Trascrizione VERA di mimo-v2.6-flash per la foto di un DDT sintetico (collaudo dal telefono,
  // 2026-12-02): tabella con «|», trattino prima del lotto, segnaposto inventato «[celeratura]».
  const REAL = [
    'BIANCHI LATTICINI', 'Ingrosso alimentari · Via del Caseificio 12, 10100 Torino', 'P.IVA 00000000000 · ordini@bianchi-latticini.example.test', '',
    'DOCUMENTO DI TRASPORTO', 'Numero: DDT-2026-1202', 'Data: 02/12/2026', '', 'DESTINATARIO', 'Pasticceria di prova Telegram', 'Torino', '',
    'RIGA | DESCRIZIONE | QUANTITÀ | PREZZO | TOTALE',
    '1 | Burro — lotto BU26-1202 | 10 kg | 8,50 | 85,00',
    '2 | Latte intero | [celeratura] l | 1,10 | [celeratura]',
    '', 'Causale: vendita · Porto: franco · Colli: 2', 'Trasporto a cura del mittente', 'Firma del conducente', 'G. Bianchi',
  ].join('\n');

  it('trascrizione vera: tabella con «|» e segnaposto diverso da quello chiesto → due righe, la quantità del latte aperta', () => {
    const r = readDocument(REAL, [{ where: 'riga 2, colonna QUANTITÀ: cifra coperta da censura', kind: 'illeggibile' }], CATALOG);
    expect(r.number).toBe('DDT-2026-1202');
    expect(r.date).toBe('2026-12-02');
    expect(r.supplierId).toBe('s-bianchi');
    expect(r.lines.map((l) => [l.description, l.ingredientProductId, l.quantity, l.unit, l.lotNumber])).toEqual([
      ['Burro', 'i-burro', 10, 'kg', 'BU26-1202'],
      ['Latte intero', 'i-latte', null, 'l', null], // la quantità non si legge, l'unità sì
    ]);
  });

  it('tabella markdown: la riga di separazione sparisce, le celle restano associate', () => {
    const out = normalizeTranscript('| RIGA | DESCRIZIONE | QTA |\n|---|:---|---:|\n| 1 | Burro | [?] kg |\n| 2 | Latte [BIO] intero | 4 l |');
    expect(out.split('\n')).toEqual(['RIGA   DESCRIZIONE   QTA', '1   Burro   [illeggibile] kg', '2   Latte [BIO] intero   4 l']);
  });

  it('fuori dalle tabelle solo i sinonimi noti diventano «illeggibile»; il resto fra quadre resta com\'è', () => {
    expect(normalizeTranscript('Burro [coperto] kg')).toBe('Burro [illeggibile] kg');
    expect(normalizeTranscript('Latte [non leggibile] l')).toBe('Latte [illeggibile] l');
    expect(normalizeTranscript('Farina [BIO] 25 kg')).toBe('Farina [BIO] 25 kg');
  });

  it('numero, data, righe e fornitore esistente', () => {
    const r = readDocument(ddt(['1     Burro lotto BU26-1201        10 kg    8,50      85,00', '2     Latte intero                 4 l      1,10      4,40']), [], CATALOG);
    expect(r.documentType).toBe('delivery_note');
    expect(r.number).toBe('DDT-2026-0500');
    expect(r.date).toBe('2026-12-01');
    expect(r.supplierId).toBe('s-bianchi');
    expect(r.lines.map((l) => [l.ingredientProductId, l.quantity, l.unit, l.lotNumber])).toEqual([['i-burro', 10, 'kg', 'BU26-1201'], ['i-latte', 4, 'l', null]]);
  });

  it('fornitore non in anagrafica: resta ciò che è scritto, nessun abbinamento «al più simile»', () => {
    const r = readDocument(ddt(['1     Burro        10 kg    8,50      85,00'], 'ROSSI SRL'), [], CATALOG);
    expect(r.supplierId).toBeNull();
    expect(r.supplierSaid).toMatch(/ROSSI/);
  });

  it('20 righe, un lotto illeggibile: 20 righe tenute, 19 lotti letti, uno da chiedere', () => {
    const rows = Array.from({ length: 20 }, (_, i) => i === 7
      ? `${i + 1}     Burro lotto [illeggibile]     2 kg    8,50      17,00`
      : `${i + 1}     Burro lotto BU26-${String(1300 + i)}     2 kg    8,50      17,00`);
    const r = readDocument(ddt(rows), [{ where: 'riga 8', kind: 'illeggibile' }], CATALOG);
    expect(r.lines).toHaveLength(20);
    expect(r.lines.filter((l) => l.lotNumber !== null)).toHaveLength(19);
    expect(r.lines[7]).toMatchObject({ lotUnreadable: true, lotNumber: null, quantity: 2, unit: 'kg' });
    // Un lotto non si corregge né si completa per somiglianza con i vicini.
    expect(r.lines[6].lotNumber).toBe('BU26-1306');
    expect(r.lines[8].lotNumber).toBe('BU26-1308');
  });

  it('quantità illeggibile: la riga resta con la quantità aperta, non diventa zero', () => {
    const r = readDocument(ddt(['1     Burro        [illeggibile] kg    8,50', '2     Latte intero                 4 l      1,10      4,40']), [{ where: 'riga 1', kind: 'illeggibile' }], CATALOG);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatchObject({ ingredientProductId: 'i-burro', quantity: null, unit: 'kg' });
    expect(r.lines[1].quantity).toBe(4);
  });

  it('quantità illeggibile con l\'unità leggibile: l\'unità non finisce nel nome del prodotto', () => {
    const r = readDocument(ddt(['1     Burro lotto BU26-1201        10 kg    8,50      85,00', '2     Latte intero                 [illeggibile] l      1,10      [illeggibile]']), [{ where: 'riga 2, quantità', kind: 'illeggibile' }], CATALOG);
    expect(r.lines.map((l) => [l.description, l.ingredientProductId, l.quantity, l.unit])).toEqual([['Burro', 'i-burro', 10, 'kg'], ['Latte intero', 'i-latte', null, 'l']]);
  });

  it('l\'unità letta accanto alla quantità illeggibile resta; senza unità leggibile resta aperta anche lei', () => {
    const r = readDocument(ddt(['1 | Latte intero | [celeratura] lt | 1,10 | [celeratura]', '2 | Burro | [illeggibile] | 8,50 | [illeggibile]']), [], CATALOG);
    expect(r.lines.map((l) => [l.description, l.quantity, l.unit])).toEqual([['Latte intero', null, 'l'], ['Burro', null, null]]);
  });

  it('fattura riconosciuta dall\'intestazione', () => {
    const r = readDocument(['BIANCHI LATTICINI', 'Via Roma 1, Torino', '', 'FATTURA', 'Numero: FT-2026-0090    Data: 01/12/2026', '', 'RIGA  DESCRIZIONE   QTA   PREZZO   TOTALE', '1     Burro        10 kg    9,90      99,00'].join('\n'), [], CATALOG);
    expect(r.documentType).toBe('invoice');
    expect(r.number).toBe('FT-2026-0090');
    expect(r.lines).toHaveLength(1);
  });

  it('fonte tagliata', () => {
    expect(isCut([{ where: 'bordo', kind: 'fonte_tagliata' }])).toBe(true);
    expect(isCut([{ where: 'riga 2', kind: 'illeggibile' }])).toBe(false);
  });
});

describe('riconoscere che cos\'è', () => {
  it('documento, ricetta o foglio di lavoro', () => {
    expect(looksLikeDocument('DOCUMENTO DI TRASPORTO\nNumero 1')).toBe(true);
    expect(looksLikeDocument('Brioche 40\nCornetti 24')).toBe(false);
    expect(looksLikeRecipe('Frolla\nIngredienti:\n500 g farina')).toBe(true);
    expect(looksLikeRecipe('Brioche 40\nCornetti 24')).toBe(false);
  });
});

describe('4C · quantità di riga incerta («associazione_incerta»)', () => {
  const rows = ['1     Burro                        5 kg', '2     Farina 00                    25 kg', '3     Mandorle pelate              2,5 kg'];

  it('«riga 3» = la riga che stampa 3 nella prima cella: segnata incerta, quantità e dubbio della lettura invariati', () => {
    const r = readDocument(ddt(rows), [{ where: 'riga 3, descrizione', kind: 'associazione_incerta' }], CATALOG);
    expect(r.lines.map((l) => [l.description, l.quantity, l.doubt, l.uncertain ?? false])).toEqual([
      ['Burro', 5, null, false], ['Farina 00', 25, null, false], ['Mandorle pelate', 2.5, null, true],
    ]);
    expect(r.uncertainUnplaced).toBeUndefined();
  });

  it('il codice articolo nella prima cella vale come «riga 5501»; il nome per intero colloca l\'avviso senza numero', () => {
    const table = [{ description: 'Burro panetto', text: '5501 | BURRO PANETTO | 5 | KG' }, { description: 'Semola', text: '2SEMOLA02008 | SEMOLA | 10 | KG' }];
    expect([...uncertainRows([{ where: 'riga 5501, quantità e scadenza', kind: 'associazione_incerta' }], table).rows]).toEqual([0]);
    expect([...uncertainRows([{ where: 'riga 2SEMOLA02008, scadenza', kind: 'associazione_incerta' }], table).rows]).toEqual([1]);
    expect([...uncertainRows([{ where: 'quantità di Burro panetto', kind: 'associazione_incerta' }], table).rows]).toEqual([0]);
  });

  it('un riferimento che non individua UNA riga non ne sceglie nessuna: resta un avviso del documento', () => {
    const r = readDocument(ddt(rows), [{ where: 'riga 9, quantità', kind: 'associazione_incerta' }, { where: 'fra le prime righe', kind: 'associazione_incerta' }], CATALOG);
    expect(r.lines.some((l) => l.uncertain)).toBe(false);
    expect(r.uncertainUnplaced).toEqual(['riga 9, quantità', 'fra le prime righe']);
    // Due righe con lo stesso nome: nessuna delle due.
    const twins = uncertainRows([{ where: 'quantità del burro', kind: 'associazione_incerta' }], [{ description: 'Burro', text: '1 Burro 5 kg' }, { description: 'Burro', text: '2 Burro 3 kg' }]);
    expect(twins.rows.size).toBe(0);
    expect(twins.unplaced).toEqual(['quantità del burro']);
  });
});

describe('lettura di una ricetta', () => {
  it('dose illeggibile: l\'ingrediente resta con la dose aperta', () => {
    const [recipe] = readRecipes('Frolla\nIngredienti:\n500 g farina 00\n[illeggibile] g burro\n200 g zucchero', CATALOG);
    expect(recipe.name).toBe('Frolla');
    expect(recipe.ingredients).toHaveLength(3);
    const burro = recipe.ingredients.find((i) => /burro/i.test(i.name))!;
    expect(burro.quantity).toBeNull();
    expect(burro.productId).toBe('i-burro');
  });

  it('la resa mancante non viene dedotta', () => {
    const [recipe] = readRecipes('Frolla\nIngredienti:\n500 g farina 00\n250 g burro', CATALOG);
    expect(recipe.basePortions).toBeNull();
  });

  it('foglio intestato «Ricetta»: il nome è la riga dopo, non «Ricetta 1»', () => {
    // Difetto riprodotto dalla giornata simulata (R5): la foto di una ricetta veniva importata con un nome provvisorio.
    const [recipe] = readRecipes('Ricetta\nFrolla alle mandorle (10 porzioni)\n500 g farina 00\n250 g burro\n100 g mandorle', CATALOG);
    expect(recipe.name).toBe('Frolla alle mandorle');
    expect(recipe.basePortions).toBe(10);
    expect(recipe.ingredients).toHaveLength(3);
    // Un nome che COMINCIA con «Ricetta» non è un'intestazione e resta com'è stato scritto dal parser condiviso.
    expect(readRecipes('Ricetta della nonna (8 porzioni)\n500 g farina 00\n250 g burro', CATALOG)[0].name).not.toMatch(/^Ricetta \d+$/);
  });

  it('«Importa questa ricetta:» è il comando, non il titolo', () => {
    const [recipe] = readRecipes('Importa questa ricetta:\nFrolla (10 porzioni)\n500 g farina 00\n250 g burro', CATALOG);
    expect(recipe.name).toBe('Frolla');
    expect(recipe.basePortions).toBe(10);
  });
});

it('il DDT citato nella fattura non ne determina il numero', () => {
  const read = (label: string) => readDocument(['FATTURA', 'Rif. DDT n. 2026/0777', label, 'Data: 11/12/2026'].join('\n'), [], CATALOG);
  expect(read('Numero: FT-2026-0412').number).toBe('FT-2026-0412');
  expect(read('').number).toBeNull();
});

it('tiene separata la data del DDT da quella della fattura anche se il DDT compare prima o manca la data della fattura', () => {
  const read = (label: string) => readDocument([
    'FATTURA n. 112', 'Rif. DDT nr. 555 del 02/12/2026', label,
    'Descrizione | UM | Quantità', 'Farina 00 | kg | 7',
  ].join('\n'), [], CATALOG);
  expect(read('Data: 10/12/2026')).toMatchObject({ number: '112', date: '2026-12-10' });
  expect(read('Data documento: 10/12/2026').date).toBe('2026-12-10');
  expect(read('').date).toBeNull();
  expect(readDocument('FATTURA n. 112 del 10/12/2026 · DDT n. 555 del 02/12/2026', [], CATALOG).date).toBe('2026-12-10');
});
