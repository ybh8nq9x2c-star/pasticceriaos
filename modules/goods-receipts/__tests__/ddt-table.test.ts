// Tabella a colonne esplicite: ogni cella resta associata alla sua intestazione.
// Dati sintetici.
import { describe, expect, it } from 'vitest';
import { datesIn, findItemTable, headerWithoutOtherData, readDdtFields, splitCells, verifiedUnitPrice } from '../ddt-table';

const table = (rows: string[], header = 'Codice | Descrizione | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconto | Importo') => findItemTable([header, ...rows])!;
const pick = (rows: string[], header?: string) => table(rows, header).lines.map((l) => [l.description, l.packages, l.quantity, l.unit, l.unitSaid, l.doubt]);

describe('colonne: Colli, U.M., Quantità e formato nel nome sono dati distinti', () => {
  it('4 colli · KG · 40,0 → 40 kg (il parser a testo libero leggeva 4 kg)', () => {
    expect(pick(['ABC123 | FARINA 00 SACCO 10KG | 4 | KG | 40,0 | 31/10/2027 | 1,29000 | -10,00 | 46,44']))
      .toEqual([['FARINA 00 SACCO 10KG', 4, 40, 'kg', null, null]]);
  });

  it('ordine delle colonne diverso: stessa associazione alle intestazioni', () => {
    const header = 'Descrizione | Quantità | U.M. | Colli | Lotto | Importo';
    const t = table(['FARINA 00 SACCO 10KG | 40,0 | KG | 4 | L2211 | 46,44', 'LATTE UHT 1LX6 | 12 | LT | 2 | LT-09 | 11,34'], header);
    expect(t.columns.map((c) => c.role)).toEqual(['description', 'quantity', 'unit', 'packages', 'lot', 'amount']);
    expect(t.lines.map((l) => [l.description, l.quantity, l.unit, l.packages, l.lotNumber])).toEqual([
      ['FARINA 00 SACCO 10KG', 40, 'kg', 4, 'L2211'], ['LATTE UHT 1LX6', 12, 'l', 2, 'LT-09'],
    ]);
  });

  it('unità di confezione (CFZ, CT, CONF): la quantità resta, l\'unità resta aperta, nessuna conversione', () => {
    expect(pick(['V1 | PASTA VANIGLIA 250GR | 1 | CFZ | 1,0 | 30/04/2028 | 18,50 | | 18,50', 'U1 | UOVA CT.180 | 1 | CT | 2 | | 31,00 | | 62,00', 'S1 | SAC A POCHE | 1 | CONF | 3 | | 4,00 | | 12,00']))
      .toEqual([['PASTA VANIGLIA 250GR', 1, 1, null, 'CFZ', 'unit'], ['UOVA CT.180', 1, 2, null, 'CT', 'unit'], ['SAC A POCHE', 1, 3, null, 'CONF', 'unit']]);
  });

  it('celle vuote omesse dal trascrittore: la riga si riallinea per tipo di cella, la quantità resta la sua', () => {
    expect(pick([
      '5501 | BURRO PANETTO | 5 | KG | 5.00 | 9.20000 | -10.00 | 41.40',   // senza scadenza
      'CACAO1 | CACAO AMARO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | 78.00', // senza sconto
      'U2B | UOVA CAT. A | 1 | n | 1.00 | 31.00000 | 31.00',                 // senza scadenza né sconto
      'X9 | ZUCCHERO | KG | 25,0 | 30/06/2028 | 1,10 | -5,00 | 26,13',       // senza colli
    ])).toEqual([
      ['BURRO PANETTO', 5, 5, 'kg', null, null], ['CACAO AMARO', 1, 10, 'kg', null, null],
      ['UOVA CAT. A', 1, 1, 'pz', null, null], ['ZUCCHERO', null, 25, 'kg', null, null],
    ]);
  });

  it('più allineamenti possibili che cambiano la quantità: resta aperta, non si sceglie un numero', () => {
    // Manca la scadenza e una fra quantità e prezzo: «1,29000» può essere l'una o l'altro.
    const [line] = table(['ABC123 | FARINA 00 | 4 | KG | 1,29000 | -10,00 | 46,44']).lines;
    expect([line.description, line.quantity, line.doubt]).toEqual(['FARINA 00', null, 'alignment']);
  });

  it('cella della quantità illeggibile, coperta, vuota o non numerica: la riga resta, il campo è aperto, mai zero', () => {
    expect(pick([
      'A | BURRO | 1 | KG | [illeggibile] | | 8,50 | | 85,00',
      'B | LATTE | 1 | LT | [coperto] | | 1,10 | | 6,60',
      'C | PANNA | 1 | LT | | | 3,00 | | 6,00',
      'D | LIEVITO | 1 | KG | circa due | | 3,00 | | 6,00',
    ])).toEqual([
      ['BURRO', 1, null, 'kg', null, 'unreadable'], ['LATTE', 1, null, 'l', null, 'covered'],
      ['PANNA', 1, null, 'l', null, 'empty'], ['LIEVITO', 1, null, 'kg', null, 'unrecognized'],
    ]);
  });

  it('più celle delle intestazioni: la riga resta come problema puntuale', () => {
    const [line] = table(['A | BURRO | extra | 1 | KG | 10,0 | 31/10/2027 | 8,50 | -10 | 76,50 | ?']).lines;
    expect([line.description, line.quantity, line.doubt]).toEqual(['BURRO', null, 'unrecognized']);
  });

  it('quantità con l\'unità nella stessa cella, lotto nel nome, segnaposto accanto all\'unità', () => {
    const t = table(['1 | Burro — lotto BU26-1202 | 10 kg | 8,50 | 85,00', '2 | Latte intero | [celeratura] l | 1,10 | [celeratura]'], 'RIGA | DESCRIZIONE | QUANTITÀ | PREZZO | TOTALE');
    expect(t.lines.map((l) => [l.description, l.quantity, l.unit, l.lotNumber, l.doubt])).toEqual([['Burro', 10, 'kg', 'BU26-1202', null], ['Latte intero', null, 'l', null, 'unreadable']]);
  });

  it('lotto e scadenza restano due campi; una riga di lotto sotto l\'articolo si aggancia a quello', () => {
    const t = findItemTable(['Descrizione | Lotto | Scadenza | Q.tà | U.M.', 'BURRO | BU-77 | 31/10/2027 | 10 | KG', 'LATTE | | 15/03/2027 | 6 | LT', 'Lotto: LT-2203', 'PANNA | [illeggibile] | 01/02/2027 | 2 | LT'])!;
    expect(t.lines.map((l) => [l.description, l.lotNumber, l.lotUnreadable, l.expiry, l.quantity])).toEqual([
      ['BURRO', 'BU-77', false, '31/10/2027', 10], ['LATTE', 'LT-2203', false, '15/03/2027', 6], ['PANNA', null, true, '01/02/2027', 2],
    ]);
  });

  it('annotazione a penna: fonte distinta, non sostituisce la quantità stampata', () => {
    const [printed, only] = table(['A | BURRO | 1 | KG | 10,0 [a penna: 8] | | 8,50 | | 85,00', 'B | LATTE | 1 | LT | [a penna: 6] | | 1,10 | | 6,60']).lines;
    expect([printed.quantity, printed.handwritten, printed.doubt]).toEqual([10, '8', null]);
    // Solo l'annotazione, nessun dato stampato: la quantità resta aperta.
    expect([only.quantity, only.handwritten, only.doubt]).toEqual([null, '6', 'empty']);
  });

  it('riga di totale e piede non sono articoli; la tabella finisce dove finiscono le righe', () => {
    const t = findItemTable(['Descrizione | Quantità | U.M. | Importo', 'BURRO | 10 | KG | 85,00', 'Totale | | | 85,00', '', 'N Colli 2 | Peso Netto | Peso Lordo | Vettore'])!;
    expect(t.lines.map((l) => l.description)).toEqual(['BURRO']);
    expect(t.total).toBe('85,00');
    expect(t.lastLine).toBe(2);
  });

  it('senza intestazioni di descrizione e quantità non è una tabella di articoli', () => {
    expect(findItemTable(['Codice Cliente: 1 | Data Documento: 01/12/2026 | Numero Documento: 7'])).toBeNull();
    expect(findItemTable(['N Colli 27 | Peso Netto | Peso Lordo'])).toBeNull();
    expect(splitCells('| a |  | c |')).toEqual(['a', '', 'c']);
  });
});

describe('codice merce e colonne IVA', () => {
  const header = 'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.';
  it('separa codice e denominazione, anche quando il nome contiene quantità o percentuali', () => {
    const result = findItemTable([header,
      '0009 | FARINA 00 SACCO KG 25 | 2 | KG | 50,00 | | 1,00000 | -10,00 | 45,00 | 4',
      header,
      'AB/39 | CIOCCOLATO 55% GR 300 | 2 | CFZ | 2,0 | 30/04/2028 | 24,47000 | | 48,94 | 10',
      'X42 | UOVA FRESCHE | 6 | KG | 6,0 | 25/12/2026 | 3,05000 | | 18,30 | 22',
    ]);
    expect(result?.lines).toHaveLength(3);
    expect(result?.lines[0]).toMatchObject({ code: '0009', description: 'FARINA 00 SACCO KG 25', quantity: 50, unit: 'kg',
      vatRate: 4, vatSource: 'code', printed: { amount: 45 }, cells: { packages: '2', price: '1,00000', discount: '-10,00', amount: '45,00', vat: '4' } });
    expect(result?.lines[0].cells).not.toHaveProperty('expiry');
    expect(result?.lines[1]).toMatchObject({ code: 'AB/39', description: 'CIOCCOLATO 55% GR 300', unit: null, unitSaid: 'CFZ',
      doubt: 'unit', vatRate: 10, vatSource: 'code', printed: { amount: 48.94 }, cells: { expiry: '30/04/2028' } });
    expect(result?.lines[2]).toMatchObject({ vatRate: 22, vatSource: 'code' });
  });
  it.each(['C.I.', 'C. I.', 'CI', 'Cod.Iva', 'Cod. IVA', 'Codice I.V.A.'])('con %s conserva i codici speciali senza attribuire aliquote', label => {
    const codes = ['4', '5', '10', '22', '0', '04', '7', 'E15', 'N6.4', 'NI', '10 + 22', '[illeggibile]'];
    const result = findItemTable(['Cod. Prodotto | Descrizione | Q.tà | U.M. | ' + label,
      ...codes.map(code => 'W4 | Burro | 1 | kg | ' + code)]);
    expect(result?.lines.map(l => l.cells?.vat)).toEqual(codes);
    expect(result?.lines.map(l => l.vatRate ?? null)).toEqual([4, 5, 10, 22, null, null, null, null, null, null, null, null]);
    expect(result?.lines.slice(4).every(l => l.vatSource === 'ambiguous')).toBe(true);
  });
  it('l’aliquota esplicita prevale sul codice interno e una doppia aliquota resta dubbia', () => {
    const dual = findItemTable(['Descrizione | Quantità | C.I. | Aliquota IVA', 'Burro | 1 kg | 10 | 4%', 'Latte | 1 l | 4 | N1']);
    expect(dual?.lines[0]).toMatchObject({ vatSource: 'explicit', vatRate: 4, cells: { vat: '4%' } });
    expect(dual?.lines[1].vatRate).toBeUndefined();
    const conflict = findItemTable(['Descrizione | Quantità | IVA | Aliq.', 'Burro | 1 kg | 10 | 4%']);
    expect(conflict?.lines[0].vatSource).toBe('ambiguous');
    expect(conflict?.lines[0].vatRate).toBeUndefined();
  });
});

describe('intestazione: ogni campo dalla sua etichetta', () => {
  const read = (lines: string[]) => readDdtFields(lines, null);

  it('codice cliente ≠ numero del documento; data del documento ≠ data del trasporto, in qualunque ordine', () => {
    const a = read(['Codice Cliente: 0000000009999 | Partita IVA: IT 00000000000 | Telefono: 0000-0000000 | Data Documento: 28/11/2026 | Numero Documento: 4417', 'N Colli 27 | Data e Ora del Trasporto 29/11/2026 05:00']);
    const b = read(['Data e Ora del Trasporto 29/11/2026 05:00 | N Colli 27', 'Numero Documento: 4417 | Data Documento: 28/11/2026 | Telefono: 0000-0000000 | Codice Cliente: 0000000009999']);
    for (const f of [a, b]) {
      expect([f.documentNumber, f.documentDate, f.transportDate, f.customerCode]).toEqual(['4417', '2026-11-28', '2026-11-29', '0000000009999']);
    }
  });

  it('forme comuni del numero e della data', () => {
    expect(read(['DDT n. 123 del 12/06/2026'])).toMatchObject({ documentNumber: '123', documentDate: '2026-06-12' });
    expect(read(['Documento di Trasporto N° 45/A', 'Data DDT: 03.12.2026'])).toMatchObject({ documentNumber: '45/A', documentDate: '2026-12-03' });
    expect(read(['N. Doc. 9001', 'Data emissione 01-12-26'])).toMatchObject({ documentNumber: '9001', documentDate: '2026-12-01' });
    expect(read(['Fattura n. FT-2026-0090 del 02/12/2026'])).toMatchObject({ documentNumber: 'FT-2026-0090', documentDate: '2026-12-02' });
  });

  it('un numero d\'ordine, un telefono o una scadenza non diventano numero o data del documento', () => {
    const f = read(['Vs. ordine n. 55 del 20/11/2026', 'Tel. 0744.12.10.26 - Fax 0744.12.10.27', 'Scadenza pagamento 31/12/2026']);
    expect([f.documentNumber, f.documentDate]).toEqual([null, null]);
    expect(headerWithoutOtherData(['Rif. ordine n. 55 del 20/11/2026', 'DDT 12 - Tel. 0744.12.10.26'], null)).toEqual(['', 'DDT 12 - ']);
  });

  it('totale del documento com\'è stampato; date valide soltanto', () => {
    expect(read(['Totale Documento 612,35']).total).toBe('612,35');
    expect(read(['Totale merce: EUR 1.089,40']).total).toBe('1.089,40');
    expect(datesIn('19.40.90 poi 03/12/2026 e 3/12/26')).toEqual(['2026-12-03']);
  });
});

describe('controllo aritmetico per riga: quantità × prezzo × sconto contro l\'importo', () => {
  const rows = [
    'A1 | FARINA 00 | 4 | KG | 40.0 | 31/10/2027 | 1.29000 | -10.00 | 46.44',
    'A2 | ZUCCHERO | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45',
    'A3 | CACAO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | | 78.00',
    'A4 | GELATINA | 1 | KG | 1.0 | 31/05/2028 | 16.00000 | -10.00 | 14.40',
  ];
  const check = (list: string[], header?: string) => table(list, header).lines.map((l) => [l.quantity, l.doubt, l.reconciled, l.arithmetic?.implied ?? null]);

  it('righe che tornano: nessun dubbio, e la riga risulta verificata dai suoi stessi numeri', () => {
    expect(check(rows)).toEqual([[40, null, true, null], [10, null, true, null], [10, null, true, null], [1, null, true, null]]);
  });

  it('quantità trascritta male (10 al posto di 1): la riga resta aperta, con la quantità che farebbe tornare i conti', () => {
    const wrong = rows.map((r) => r.replace('| KG | 1.0 | 31/05/2028', '| KG | 10.0 | 31/05/2028'));
    const lines = table(wrong).lines;
    expect([lines[3].quantity, lines[3].doubt, lines[3].reconciled]).toEqual([10, 'arithmetic', false]);
    expect(lines[3].arithmetic).toMatchObject({ expected: 144, amount: 14.4, implied: 1 });
    // Le altre righe non cambiano.
    expect(lines.slice(0, 3).map((l) => l.doubt)).toEqual([null, null, null]);
  });

  it('i conti non tornano e nessuna quantità plausibile li fa tornare (prezzo o sconto letti male): aperta, senza suggerimento', () => {
    const wrong = rows.map((r) => r.replace('1.10000 | -5.00 | 10.45', '1.10000 | -5.00 | 7.77'));
    const line = table(wrong).lines[1];
    expect([line.doubt, line.arithmetic?.implied]).toEqual(['arithmetic', null]);
  });

  it('arrotondamenti e prezzi a cinque decimali non aprono la riga', () => {
    expect(check(['B1 | UVETTA | 1 | KG | 10.0 | 31/10/2027 | 4.06500 | -10.00 | 36.45', ...rows])[0]).toEqual([10, null, true, null]);
  });

  it('se la formula non vale per la maggior parte delle righe (altro significato delle colonne) non si apre nulla', () => {
    // Importo lordo, prima dello sconto: il controllo non descrive questo documento.
    const gross = [
      'A1 | FARINA 00 | 4 | KG | 40.0 | 31/10/2027 | 1.29000 | -10.00 | 51.60',
      'A2 | ZUCCHERO | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 11.00',
      'A4 | GELATINA | 1 | KG | 1.0 | 31/05/2028 | 16.00000 | -10.00 | 16.00',
      'A3 | CACAO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | | 78.00',
    ];
    expect(table(gross).lines.map((l) => [l.doubt, l.reconciled])).toEqual([[null, false], [null, false], [null, false], [null, false]]);
  });

  it('celle omesse (non si sa quale fra prezzo, sconto e importo manca): nessun controllo, nessun dubbio inventato', () => {
    const omitted = ['A3 | CACAO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | 78.00', ...rows.slice(0, 2), rows[3]];
    expect(table(omitted).lines[0]).toMatchObject({ quantity: 10, doubt: null, reconciled: false, arithmetic: null });
  });

  it('unità di confezione: resta la domanda sull\'unità, non una seconda sul conto', () => {
    const lines = table([...rows, 'A5 | VANIGLIA | 1 | CFZ | 1.0 | 30/04/2028 | 18.50000 | | 16.65']).lines;
    expect(lines[4].doubt).toBe('unit');
  });

  it('sconti in cascata («10+5») e documento senza colonna dello sconto', () => {
    expect(check(['C1 | BURRO | 1 | KG | 10.0 | 31/01/2028 | 10.00000 | 10+5 | 85.50', ...rows])[0]).toEqual([10, null, true, null]);
    const header = 'Codice | Descrizione | U.M. | Quantità | Prezzo | Importo';
    const plain = ['D1 | BURRO | KG | 10.0 | 9.00 | 90.00', 'D2 | LATTE | LT | 12.0 | 1.00 | 12.00', 'D3 | PANNA | LT | 6.0 | 3.00 | 18.00', 'D4 | UOVA | KG | 50.0 | 2.00 | 10.00'];
    expect(table(plain, header).lines.map((l) => [l.doubt, l.arithmetic?.implied ?? null])).toEqual([[null, null], [null, null], [null, null], ['arithmetic', 5]]);
  });
});

describe('prezzo netto di riga: si tiene solo se l\'importo stampato è verificato dai numeri della riga', () => {
  const ROWS = [
    'A1 | FARINA 00 SACCO 10KG | 4 | KG | 40.0 | 31/10/2027 | 1.29000 | -10.00 | 46.44',
    'A2 | ZUCCHERO SEMOLATO | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45',
    'A3 | CACAO AMARO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | | 78.00',
    'A4 | GELATINA IN FOGLI | 1 | KG | 10.0 | 31/05/2028 | 16.00000 | -10.00 | 14.40',
    'A5 | PASTA VANIGLIA 250GR | 1 | CFZ | 1.0 | 30/04/2028 | 18.50000 | | 18.50',
  ];

  it('ogni riga verificabile porta ciò che è stampato: quantità, prezzo già scontato, importo', () => {
    const lines = table(ROWS).lines;
    expect(lines[0].printed).toEqual({ quantity: 40, net: 1.161, amount: 46.44 });
    expect(lines[2].printed).toEqual({ quantity: 10, net: 7.8, amount: 78 });
    // Anche la riga che non torna e quella con l'unità non convertibile: decide chi salva, con la quantità finale.
    expect(lines[3].printed).toEqual({ quantity: 10, net: 14.4, amount: 14.4 });
    expect(lines[4].printed).toEqual({ quantity: 1, net: 18.5, amount: 18.5 });
  });

  it('senza prezzi, o se il documento non segue la formula, non c\'è nulla da tenere', () => {
    expect(table(['A1 | FARINA | 4 | KG | 40.0 | | | |', 'A2 | ZUCCHERO | 1 | KG | 10.0 | | | |']).lines.every((l) => l.printed === null)).toBe(true);
    // Importi che non sono quantità × prezzo (es. prezzi lordi): nessuna riga torna, nessun prezzo.
    const gross = ['A1 | FARINA | 4 | KG | 40.0 | | 1.00 | | 48.80', 'A2 | ZUCCHERO | 1 | KG | 10.0 | | 1.00 | | 12.20', 'A3 | CACAO | 1 | KG | 10.0 | | 2.00 | | 24.40', 'A4 | SALE | 1 | KG | 5.0 | | 1.00 | | 6.10'];
    expect(table(gross).lines.every((l) => l.printed === null)).toBe(true);
  });

  it('prezzo per unità registrata = importo ÷ quantità, solo se la quantità registrata fa tornare i conti', () => {
    const [flour, , , jelly, vanilla] = table(ROWS).lines;
    expect(verifiedUnitPrice(flour.printed, 40, false)).toBe(1.161);
    // Quantità letta male (10) e confermata così: i conti non tornano, il prezzo resta vuoto.
    expect(verifiedUnitPrice(jelly.printed, 10, false)).toBeNull();
    // Scelta la quantità che fa tornare i conti (1): prezzo netto 14,40.
    expect(verifiedUnitPrice(jelly.printed, 1, false)).toBe(14.4);
    // Unità riscritta da chi ha il foglio (1 CFZ → 0,25 kg): l'importo era verificato su «1», il prezzo è per kg.
    expect(verifiedUnitPrice(vanilla.printed, 0.25, true)).toBe(74);
    // Quantità cambiata nella stessa unità a un valore che non torna: niente prezzo.
    expect(verifiedUnitPrice(flour.printed, 45, false)).toBeNull();
    expect(verifiedUnitPrice(null, 10, false)).toBeNull();
    expect(verifiedUnitPrice(flour.printed, 0, false)).toBeNull();
  });

  it('il prezzo salvato ridà l\'importo stampato al centesimo, anche con prezzi a cinque decimali', () => {
    const [line] = table(['B1 | BURRO | 5 | KG | 5.00 | | 9.19999 | -10.00 | 41.40', ...ROWS.slice(0, 3)]).lines;
    const price = verifiedUnitPrice(line.printed, 5, false)!;
    expect(price).toBe(8.28);
    expect(Math.round(5 * price * 100) / 100).toBe(41.4);
  });
});
