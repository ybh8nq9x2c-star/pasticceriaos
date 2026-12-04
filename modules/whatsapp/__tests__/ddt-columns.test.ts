// DDT a colonne esplicite (caso del 3 dicembre 2026, riprodotto su fixture sintetica).
// Le prime prove usano solo l'interfaccia che esisteva prima della correzione: sul codice
// di prima falliscono (colli letti come quantità, riga CFZ persa, numero non riconosciuto).
import { describe, expect, it } from 'vitest';
import { assessSource, documentSummary, excerpt, openFields, readDocument, sourceCoverage } from '../reading';
import { CATALOG } from './fixtures';
import { COLUMNS_HEADER, COLUMNS_ISSUES, COLUMNS_ROWS, COLUMNS_ROWS_EXPLICIT, PROVIDER_ISSUES, SLOGAN_CUT, ddtColumns, misread, type FixtureIssue } from './ddt-columns.fixture';

describe('DDT a colonne: quantità, righe e intestazione', () => {
  const reading = readDocument(ddtColumns(), COLUMNS_ISSUES, CATALOG);

  it('4 colli, U.M. KG, quantità 40.0 → 40 kg: né i colli né il «10KG» del nome sostituiscono la quantità', () => {
    const farina = reading.lines[0];
    expect([farina.description, farina.quantity, farina.unit]).toEqual(['FARINA 00 SACCO 10KG', 40, 'kg']);
    // 4 dicembre 2026: la lettura non collega più per contenimento («FARINA 00 SACCO 10KG» contiene
    // «Farina 00» ma non è detto che sia quell'ingrediente): il collegamento è una scelta visibile
    // (goods-receipts/item-links). Prima questa riga asseriva 'i-farina'.
    expect(farina.ingredientProductId).toBeNull();
    expect(farina.code).toBe('ABC123');
  });

  it('tutte le 15 righe restano, nell\'ordine del documento, con la quantità della colonna Quantità', () => {
    expect(reading.lines).toHaveLength(COLUMNS_ROWS.length);
    expect(reading.lines.map((l) => l.quantity)).toEqual([40, 10, 12, 5, 10, 1, 10, 1, 10, 1, 1, 10, 1, 10, 1]);
    expect(reading.lines[2]).toMatchObject({ description: 'LATTE INTERO UHT 1LX6', quantity: 12, unit: 'l', ingredientProductId: null, code: '1002003' });
    // Riga senza la cella Scadenza (8 celle su 9): la quantità resta quella della sua colonna.
    expect(reading.lines[3]).toMatchObject({ description: 'BURRO PANETTO CONFEZIONE DA 1', quantity: 5, unit: 'kg' });
    // Riga con 10 colli e 10.0 kg: non diventa «pezzi».
    expect(reading.lines[11]).toMatchObject({ quantity: 10, unit: 'kg' });
  });

  it('unità CFZ: la riga resta, la quantità letta resta, nessuna conversione a pezzi o chili', () => {
    const vaniglia = reading.lines[7];
    expect(vaniglia.description).toBe('PASTA VANIGLIA BARATTOLO 250GR');
    expect(vaniglia.quantity).toBe(1);
    expect(vaniglia.unit).toBeNull();
  });

  it('numero e data del documento dalle loro etichette: non il codice cliente, non la data del trasporto', () => {
    expect(reading.number).toBe('4417');
    expect(reading.date).toBe('2026-11-28');
  });
});

const cutAt = (where: string, zone?: FixtureIssue['zone']): FixtureIssue[] => [{ where, kind: 'fonte_tagliata', ...(zone ? { zone } : {}) }];
const zones = (text: string, issues: FixtureIssue[]) => readDocument(text, issues, CATALOG).source.cuts.map((c) => c.zone);

describe(`dove cade il taglio segnalato: qualità della fonte, per ciò che serve all'operazione`, () => {
  it('slogan interrotto, tabella e dati completi: non blocca e non rende parziale la lettura', () => {
    const r = readDocument(ddtColumns(), COLUMNS_ISSUES, CATALOG);
    expect(r.source).toMatchObject({ blocking: false, numberCut: false, dateCut: false });
    expect(r.source.cuts).toEqual([{ where: `intestazione '${SLOGAN_CUT}'`, zone: 'elsewhere' }]);
    expect([r.cut, r.coverage]).toEqual([false, 'complete']);
    expect(sourceCoverage(ddtColumns(), COLUMNS_ISSUES)).toBe('complete');
    // Il destinatario oscurato è un campo illeggibile, non un foglio tagliato e non una riga articolo.
    expect(r.lines.some((l) => /destinatario|luogo/i.test(l.description))).toBe(false);
  });

  it('la regola non dipende dal testo dello slogan né dal fornitore: vale la posizione nel foglio', () => {
    const other = ddtColumns({ supplier: 'BIANCHI LATTICINI' }).replace(SLOGAN_CUT, 'Dal 1950 la freschezza che fa la diff...');
    expect(zones(other, cutAt('riga in alto «Dal 1950 la freschezza che fa la diff...»'))).toEqual(['elsewhere']);
    // Lo stesso avviso su una riga della tabella o sul numero NON viene ignorato. Su una riga già letta,
    // con il piede del documento trascritto sotto la tabella, è un dubbio su quella riga (criterio del
    // 3 dicembre sera); se dopo l'ultima riga la trascrizione finisce, resta un taglio della tabella.
    expect(zones(ddtColumns(), cutAt("riga 'GRANELLA NOCCIOLE KG.10' tagliata"))).toEqual(['row']);
    expect(zones(ddtColumns({ footer: false }), cutAt("riga 'GRANELLA NOCCIOLE KG.10' tagliata"))).toEqual(['table']);
    expect(zones(ddtColumns(), cutAt("intestazione 'Numero Documento: 4417'"))).toEqual(['number']);
  });

  it(`numero o data realmente tagliati nell'intestazione: il campo resta aperto, il resto si usa`, () => {
    const number = readDocument(ddtColumns({ number: '44' }), cutAt("intestazione: 'Numero Documento: 44' tagliato dal bordo destro"), CATALOG);
    expect([number.number, number.numberOpen, number.date, number.source.blocking, number.coverage]).toEqual([null, true, '2026-11-28', false, 'complete']);
    expect(openFields(number)).toContain('il numero del documento non si legge per intero nella foto');
    const date = readDocument(ddtColumns({ date: '28/11' }), cutAt("intestazione 'Data Documento: 28/11'"), CATALOG);
    expect([date.number, date.date, date.source.dateCut, date.source.blocking]).toEqual(['4417', null, true, false]);
    expect(openFields(date)).toContain('la data del documento non si legge per intero nella foto');
    // Senza il testo del punto, ma detto a parole.
    expect(zones(ddtColumns(), cutAt('il numero del documento è tagliato sul margine'))).toEqual(['number']);
    expect(zones(ddtColumns(), cutAt('data del documento tagliata'))).toEqual(['date']);
    // La data del trasporto tagliata non apre la data del documento.
    expect(readDocument(ddtColumns(), cutAt('data del trasporto tagliata'), CATALOG).date).toBe('2026-11-28');
  });

  it(`fondo della tabella fuori dall'immagine: copertura incompleta, anche con un totale leggibile altrove`, () => {
    const bottom = readDocument(ddtColumns({ rows: COLUMNS_ROWS.slice(0, 9), footer: false }), cutAt('fondo della tabella fuori dall\'immagine'), CATALOG);
    expect([bottom.source.cuts[0].zone, bottom.cut, bottom.coverage, bottom.lines.length]).toEqual(['table', true, 'partial', 9]);
    expect(zones(ddtColumns(), cutAt('bordo inferiore del foglio'))).toEqual(['table']);
    expect(zones(ddtColumns(), cutAt('ultima riga tagliata', 'tabella'))).toEqual(['table']);
    // Un totale presente non prova che la tabella sia completa.
    expect(readDocument(ddtColumns({ rows: COLUMNS_ROWS.slice(0, 9) }), cutAt('righe in fondo alla tabella'), CATALOG)).toMatchObject({ total: '612,35', coverage: 'partial' });
  });

  it('un taglio che non si sa collocare resta incerto: decide chi scrive', () => {
    expect(zones(ddtColumns(), cutAt('bordo destro'))).toEqual(['unknown']);
    expect(zones(ddtColumns(), cutAt('la foto sembra tagliata'))).toEqual(['unknown']);
    expect(zones(ddtColumns(), cutAt('intestazione', 'intestazione'))).toEqual(['unknown']);
    expect(sourceCoverage(ddtColumns(), cutAt('bordo destro'))).toBe('partial');
  });

  it('un punto dell\'intestazione con delle cifre, fuori dalla tabella: conta solo se numero o data non sono stati letti altrove', () => {
    const where = cutAt("'Rif. interno 77/B del magazzino'");
    const before = ['Rif. interno 77/B del magazzino 3'];
    // Numero e data letti, interi, dalle loro etichette: quel punto non nasconde nulla che serva.
    expect(zones(ddtColumns({ before }), where)).toEqual(['elsewhere']);
    // Il numero non si è letto: potrebbe essere lì. Resta aperto e si chiede, senza fermare tutto.
    const open = readDocument(ddtColumns({ before, number: null }), where, CATALOG);
    expect([open.source.cuts[0].zone, open.numberOpen, open.source.blocking, open.coverage]).toEqual(['number', true, false, 'complete']);
    // Un taglio sul totale: il totale non si mostra, il resto non cambia.
    const total = readDocument(ddtColumns(), cutAt("'Totale Documento 612'"), CATALOG);
    expect([total.source.cuts[0].zone, total.total, total.coverage]).toEqual(['total', null, 'complete']);
  });

  it('ciò che sta attorno al foglio e le aree coperte non sono un foglio tagliato', () => {
    expect(zones(ddtColumns(), cutAt('sfondo: testo di una finestra dietro il documento'))).toEqual(['surroundings']);
    expect(zones(ddtColumns(), cutAt('oggetti sul tavolo', 'fuori_dal_documento'))).toEqual(['surroundings']);
    expect(zones(ddtColumns(), cutAt('area coperta in verde sul destinatario'))).toEqual(['elsewhere']);
    // «sfondo» detto insieme a righe della tabella non basta a escludere il taglio.
    expect(zones(ddtColumns(), cutAt('sfondo e ultime righe della tabella'))).toEqual(['table']);
    // Foglio di lavoro (non è un documento commerciale): ogni riga è un dato.
    expect(assessSource('Piano\nBrioche 40\nCornetti', cutAt('sfondo: tastiera in alto')).blocking).toBe(false);
    expect(assessSource('Piano\nBrioche 40\nCornetti', cutAt('bordo inferiore')).blocking).toBe(true);
    expect(assessSource('Piano\nBrioche 40\nCornetti', cutAt("riga 'Cornetti'")).blocking).toBe(true);
  });
});

describe('campi aperti e righe non riconosciute: problemi puntuali, non righe sparite', () => {
  const withRow = (index: number, row: string) => COLUMNS_ROWS.map((r, i) => (i === index ? row : r));

  it('quantità illeggibile su una riga di 15: le altre restano, una sola voce aperta, nessuno zero', () => {
    const r = readDocument(ddtColumns({ rows: withRow(5, '7788A | LIEVITO SECCO 1X1.BARATTOLO | 1 | KG | [illeggibile] | 31/12/2027 | 14.00000 | -10.00 | 12.60') }), COLUMNS_ISSUES, CATALOG);
    expect(r.lines).toHaveLength(15);
    expect(r.lines[5]).toMatchObject({ description: 'LIEVITO SECCO 1X1.BARATTOLO', quantity: null, unit: 'kg', doubt: 'unreadable' });
    expect(r.lines.filter((l) => l.quantity === null)).toHaveLength(1);
    expect(r.lines.some((l) => l.quantity === 0)).toBe(false);
    expect(openFields(r)).toEqual(['in 1 riga la quantità non si legge', '1 riga con un\'unità che non converto da solo (CFZ)']);
  });

  it('ordine delle colonne diverso e unità CFZ: stessa associazione, nessuna conversione a pezzi', () => {
    const header = 'Descrizione | Quantità | U.M. | Colli | Codice';
    const rows = ['FARINA 00 SACCO 10KG | 40,0 | KG | 4 | ABC123', 'PASTA VANIGLIA BARATTOLO 250GR | 2 | CFZ | 1 | VAN0250'];
    const r = readDocument(ddtColumns({ header, rows }), [], CATALOG);
    expect(r.lines.map((l) => [l.description, l.quantity, l.unit, l.unitSaid])).toEqual([['FARINA 00 SACCO 10KG', 40, 'kg', null], ['PASTA VANIGLIA BARATTOLO 250GR', 2, null, 'CFZ']]);
  });

  it('codice cliente, numero, data del documento e data del trasporto: stesso esito con la trascrizione in un altro ordine', () => {
    const moved = ddtColumns({ before: ['N Colli 27 | Data e Ora del Trasporto 29/11/2026 05:00', 'Codice Cliente: 4417000 | Tel. 28.11.20.26'] });
    for (const text of [ddtColumns(), moved]) {
      const r = readDocument(text, [], CATALOG);
      expect([r.number, r.date, r.transportDate, r.total]).toEqual(['4417', '2026-11-28', '2026-11-29', '612,35']);
    }
    // Solo la data del trasporto sul foglio: la data del documento resta da chiedere.
    expect(readDocument(ddtColumns({ date: null }), [], CATALOG).date).toBeNull();
  });

  it(`trascrizione completa ma colonne che l'elaborazione non sa leggere: errore nostro, distinto dalla foto`, () => {
    const rows = ['FARINA 00 | sacchi 4 | 40', 'ZUCCHERO | sacchi 1 | 10'];
    const r = readDocument(ddtColumns({ header: 'Merce | Imballo | Peso consegnato', rows }), [], CATALOG);
    expect([r.lines.length, r.rows, r.cut, r.coverage]).toEqual([0, 'unparsed', false, 'complete']);
    expect(documentSummary(r, 'Molino Verdi')[0]).toMatch(/non sono riuscito a ricostruire le righe degli articoli\. La foto si legge: è un limite della mia elaborazione, quindi non serve rimandarla\./);
  });

  it('tabella omessa dalla trascrizione senza alcun avviso: nessun documento completo dedotto', () => {
    const r = readDocument(ddtColumns({ header: '', rows: [] }), [], CATALOG);
    expect([r.lines.length, r.rows, r.number]).toEqual([0, 'absent', '4417']);
    expect(documentSummary(r, 'Molino Verdi')[0]).toMatch(/nella lettura non ci sono le righe degli articoli\. Se sul foglio ci sono, rimandami la foto con la tabella intera/);
    // Intestazioni della tabella lette, righe no: stessa cosa.
    expect(readDocument(ddtColumns({ rows: [] }), [], CATALOG).rows).toBe('absent');
  });
});

describe(`riepilogo operativo al posto dell'intestazione troncata`, () => {
  it('trascrizione oltre 600 caratteri: tipo, fornitore, numero, data, righe, totale; niente recapiti, banche o pubblicità', () => {
    const text = ddtColumns();
    expect(text.length).toBeGreaterThan(600);
    const r = readDocument(text, COLUMNS_ISSUES, CATALOG);
    const summary = documentSummary(r, 'Molino Verdi').join('\n');
    expect(summary).toMatch(/^Ho riconosciuto il DDT n\. 4417 di Molino Verdi, del 28\/11\/2026\. Ci sono 15 righe da verificare e il totale indicato è 612,35 euro\./);
    expect(summary).toMatch(/Da completare: 1 riga con un'unità che non converto da solo \(CFZ\)\. Te lo chiedo prima di salvare\./);
    expect(summary).not.toMatch(/IBAN|IT00|Tel\.|example\.test|Al Fianco|Farine di una volta/);
    expect(summary.length).toBeLessThan(400);
  });

  it('il numero di righe è quello riconosciuto; senza numero, data o totale la frase non li inventa', () => {
    const r = readDocument(ddtColumns({ number: null, date: null, total: null, rows: COLUMNS_ROWS.slice(0, 1) }), [], CATALOG);
    expect(documentSummary(r, null)).toEqual(['Ho riconosciuto un DDT. C\'è 1 riga da verificare.', 'Da completare: la data del documento non si legge. Te lo chiedo prima di salvare.']);
  });

  it('un estratto è dichiarato come tale: righe intere, senza recapiti e coordinate bancarie', () => {
    const short = excerpt('Piano\nBrioche 40');
    expect(short).toEqual({ text: 'Piano\nBrioche 40', more: false });
    const long = excerpt(ddtColumns());
    expect(long.more).toBe(true);
    expect(long.text).not.toMatch(/IBAN|Tel\.|@|P\. IVA/);
    expect(long.text.split('\n').every((line) => ddtColumns().includes(line))).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(280);
    expect(COLUMNS_HEADER).toMatch(/Colli/);
  });
});

describe('provider reale con il prompt esteso (3 dicembre 2026, sera): celle vuote segnalate come «fonte tagliata»', () => {
  const text = ddtColumns({ rows: COLUMNS_ROWS_EXPLICIT });

  it('celle vuote di righe lette, del piede e dell\'intestazione: nessun blocco, lettura completa, 15 righe', () => {
    const reading = readDocument(text, PROVIDER_ISSUES, CATALOG);
    expect(reading.source.cuts.map((c) => c.zone)).toEqual(['elsewhere', 'elsewhere', 'row', 'row']);
    expect([reading.cut, reading.coverage, reading.lines.length]).toEqual([false, 'complete', 15]);
    expect([reading.number, reading.date]).toEqual(['4417', '2026-11-28']);
    // Una scadenza non stampata non apre la quantità della riga.
    expect(reading.lines.filter((l) => l.doubt !== null).map((l) => l.doubt)).toEqual(['unit']);
    expect(sourceCoverage(text, PROVIDER_ISSUES)).toBe('complete');
  });

  it('la zona «tabella» detta dal trascrittore non basta: conta dove cade ciò che cita', () => {
    const footer: FixtureIssue[] = [{ where: 'celle vuote Peso Netto e Peso Lordo', kind: 'fonte_tagliata', zone: 'tabella' }];
    expect(assessSource(text, footer).blocking).toBe(false);
    // Senza nulla che lo collochi, «tabella» resta un taglio della tabella.
    const vague: FixtureIssue[] = [{ where: 'parte destra non visibile', kind: 'fonte_tagliata', zone: 'tabella' }];
    expect(assessSource(text, vague)).toMatchObject({ blocking: true, cuts: [{ zone: 'table' }] });
  });

  it('un taglio su una riga letta, a tabella chiusa dal piede: dubbio su quella riga, non sul documento', () => {
    const onRow: FixtureIssue[] = [{ where: 'riga codice NOCC10 (GRANELLA NOCCIOLE KG.10) tagliata dal bordo destro', kind: 'fonte_tagliata', zone: 'tabella' }];
    // I numeri della riga tornano fra loro: la riga è intera, non si chiede nulla.
    const whole = readDocument(text, onRow, CATALOG);
    expect([whole.cut, whole.coverage, whole.lines[8].doubt]).toEqual([false, 'complete', null]);
    // Senza prezzi non c'è modo di verificarla: la quantità letta va confermata.
    const header = 'Codice | Descrizione della merce o servizio | Colli | U.M. | Quantità | Scadenza';
    const bare = ddtColumns({ header, rows: COLUMNS_ROWS_EXPLICIT.map((r) => r.split('|').slice(0, 6).map((c) => c.trim()).join(' | ')) });
    const unsure = readDocument(bare, onRow, CATALOG);
    expect([unsure.cut, unsure.lines[8].quantity, unsure.lines[8].doubt]).toEqual([false, 10, 'cut']);
    expect(openFields(unsure)).toContain('1 riga che la foto potrebbe tagliare');
  });

  it('la stessa segnalazione, se dopo l\'ultima riga la trascrizione finisce, resta un taglio della tabella', () => {
    const open = ddtColumns({ rows: COLUMNS_ROWS_EXPLICIT.slice(0, 9), footer: false });
    const onRow: FixtureIssue[] = [{ where: 'riga codice NOCC10 (GRANELLA NOCCIOLE KG.10) tagliata dal bordo inferiore', kind: 'fonte_tagliata', zone: 'tabella' }];
    expect(readDocument(open, onRow, CATALOG)).toMatchObject({ cut: true, coverage: 'partial' });
  });

  it('parole generiche del foglio non collocano un taglio: «documento di trasporto tagliato a destra» resta incerto', () => {
    const vague: FixtureIssue[] = [{ where: 'documento di trasporto tagliato sul bordo destro', kind: 'fonte_tagliata' }];
    expect(assessSource(text, vague)).toMatchObject({ blocking: true, cuts: [{ zone: 'unknown' }] });
  });

  it('numero del documento tagliato, citato senza virgolette: resta aperto quel campo', () => {
    const cut: FixtureIssue[] = [{ where: 'Numero Documento 44 tagliato dal bordo destro', kind: 'fonte_tagliata', zone: 'intestazione' }];
    const reading = readDocument(ddtColumns({ number: '44', rows: COLUMNS_ROWS_EXPLICIT }), cut, CATALOG);
    expect([reading.number, reading.numberOpen, reading.cut]).toEqual([null, true, false]);
  });
});

describe('quantità trascritta male: i numeri della riga non tornano fra loro', () => {
  const rows = misread(misread(COLUMNS_ROWS_EXPLICIT, '77', '1.0', '10.0'), '660912', '1.0', '10.0');
  const reading = readDocument(ddtColumns({ rows }), PROVIDER_ISSUES, CATALOG);

  it('le righe restano 15; quelle che non tornano sono aperte, con il valore letto e quello che torna', () => {
    expect(reading.lines).toHaveLength(15);
    const open = reading.lines.filter((l) => l.doubt === 'arithmetic');
    expect(open.map((l) => [l.description, l.quantity, l.check?.implied])).toEqual([['GELATINA IN FOGLI KG. 1', 10, 1], ['SALE FINO 10/12 SACCHETTO KG 1', 10, 1]]);
    expect(reading.lines[9].check).toMatchObject({ expected: 144, amount: 14.4 });
  });

  it('il riepilogo lo dice in una voce, senza elencare celle', () => {
    expect(openFields(reading)).toContain('2 righe in cui quantità, prezzo e importo non tornano fra loro');
    expect(documentSummary(reading, 'Molino Verdi').join('\n')).toMatch(/Da completare: .*2 righe in cui quantità, prezzo e importo non tornano fra loro/);
  });
});
