// DDT SINTETICO a colonne esplicite, con la STRUTTURA del documento reale segnalato il
// 3 dicembre 2026 (intestazione lunga con recapiti e dati bancari, slogan interrotto,
// destinatario oscurato, riga «chiave: valore» con codice cliente / data / numero,
// tabella Codice · Descrizione · Colli · U.M. · Quantità · Scadenza · Prezzo · Sconto ·
// Importo con celle vuote omesse dal trascrittore, totale, data del trasporto, piede).
// Ogni dato è inventato: nessun nome, numero, importo o recapito del documento vero.
import { businessToday } from '@/lib/business-calendar';

export type FixtureIssue = { where: string; kind: 'inaudibile' | 'illeggibile' | 'associazione_incerta' | 'fonte_tagliata'; zone?: 'tabella' | 'intestazione' | 'piede' | 'fuori_dal_documento' };

export const COLUMNS_HEADER = 'Codice | Descrizione della merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconto | Importo';

/** 15 righe. Il trascrittore omette le celle vuote: 9, 8 o 7 celle come nell'evento reale. */
export const COLUMNS_ROWS = [
  'ABC123 | FARINA 00 SACCO 10KG | 4 | KG | 40.0 | 31/10/2027 | 1.29000 | -10.00 | 46.44',
  'ZUC0055 | ZUCCHERO SEMOLATO - SACCO KG10 | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45',
  '1002003 | LATTE INTERO UHT 1LX6 | 6 | LT | 12.0 | 15/03/2027 | 1.05000 | -10.00 | 11.34',
  '5501 | BURRO PANETTO CONFEZIONE DA 1 | 5 | KG | 5.00 | 9.20000 | -10.00 | 41.40',
  'MND10 | MANDORLE PELATE SACCHETTO KG.10 | 1 | KG | 10.0 | 30/09/2027 | 11.50000 | -5.00 | 109.25',
  '7788A | LIEVITO SECCO 1X1.BARATTOLO | 1 | KG | 1.0 | 31/12/2027 | 14.00000 | -10.00 | 12.60',
  'CACAO1 | CACAO AMARO 22/24 KG.10 SACCO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | 78.00',
  'VAN0250 | PASTA VANIGLIA BARATTOLO 250GR | 1 | CFZ | 1.0 | 30/04/2028 | 18.50000 | 18.50',
  'NOCC10 | GRANELLA NOCCIOLE KG.10 | 1 | KG | 10.0 | 31/08/2027 | 9.90000 | -10.00 | 89.10',
  '77 | GELATINA IN FOGLI KG. 1 | 1 | KG | 1.0 | 31/05/2028 | 16.00000 | -10.00 | 14.40',
  '300412 | AMARENE IN SCIROPPO KG.1 | 1 | KG | 1.0 | 30/11/2027 | 12.00000 | -10.00 | 10.80',
  '2SEMOLA02008 | SEMOLA RIMACINATA SACCO 10KG | 10 | KG | 10.0 | 0.95000 | -10.00 | 8.55',
  'U2B4410 | UOVA FRESCHE CAT. A GR.63 CT.180 | 1 | n | 1.00 | 31.00000 | 31.00',
  'GL25KG | GLUCOSIO SCIROPPO FUSTO KG.10 | 1 | KG | 10.0 | 28/02/2028 | 2.40000 | -10.00 | 21.60',
  '660912 | SALE FINO 10/12 SACCHETTO KG 1 | 1 | KG | 1.0 | 31/12/2029 | 0.60000 | 0.60',
];

export const SLOGAN_CUT = 'Al Fianco della Vostra Arte Bian...';

/**
 * Le stesse 15 righe come le ha restituite il provider reale con il prompt esteso (3 dicembre 2026,
 * sera): le celle vuote RESTANO («| |»), quindi ogni cella sta sotto la sua colonna.
 */
export const COLUMNS_ROWS_EXPLICIT = [
  'ABC123 | FARINA 00 SACCO 10KG | 4 | KG | 40.0 | 31/10/2027 | 1.29000 | -10.00 | 46.44',
  'ZUC0055 | ZUCCHERO SEMOLATO - SACCO KG10 | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45',
  '1002003 | LATTE INTERO UHT 1LX6 | 6 | LT | 12.0 | 15/03/2027 | 1.05000 | -10.00 | 11.34',
  '5501 | BURRO PANETTO CONFEZIONE DA 1 | 5 | KG | 5.00 | | 9.20000 | -10.00 | 41.40',
  'MND10 | MANDORLE PELATE SACCHETTO KG.10 | 1 | KG | 10.0 | 30/09/2027 | 11.50000 | -5.00 | 109.25',
  '7788A | LIEVITO SECCO 1X1.BARATTOLO | 1 | KG | 1.0 | 31/12/2027 | 14.00000 | -10.00 | 12.60',
  'CACAO1 | CACAO AMARO 22/24 KG.10 SACCO | 1 | KG | 10.0 | 31/01/2028 | 7.80000 | | 78.00',
  'VAN0250 | PASTA VANIGLIA BARATTOLO 250GR | 1 | CFZ | 1.0 | 30/04/2028 | 18.50000 | | 18.50',
  'NOCC10 | GRANELLA NOCCIOLE KG.10 | 1 | KG | 10.0 | 31/08/2027 | 9.90000 | -10.00 | 89.10',
  '77 | GELATINA IN FOGLI KG. 1 | 1 | KG | 1.0 | 31/05/2028 | 16.00000 | -10.00 | 14.40',
  '300412 | AMARENE IN SCIROPPO KG.1 | 1 | KG | 1.0 | 30/11/2027 | 12.00000 | -10.00 | 10.80',
  '2SEMOLA02008 | SEMOLA RIMACINATA SACCO 10KG | 10 | KG | 10.0 | | 0.95000 | -10.00 | 8.55',
  'U2B4410 | UOVA FRESCHE CAT. A GR.63 CT.180 | 1 | n | 1.00 | | 31.00000 | | 31.00',
  'GL25KG | GLUCOSIO SCIROPPO FUSTO KG.10 | 1 | KG | 10.0 | 28/02/2028 | 2.40000 | -10.00 | 21.60',
  '660912 | SALE FINO 10/12 SACCHETTO KG 1 | 1 | KG | 1.0 | 31/12/2029 | 0.60000 | | 0.60',
];

/** Una riga con la quantità trascritta male: 10.0 al posto di 1.0 (prezzo, sconto e importo dicono 1). */
export const misread = (rows: readonly string[], code: string, from: string, to: string): string[] =>
  rows.map((r) => (r.startsWith(`${code} |`) ? r.replace(`| ${from} |`, `| ${to} |`) : r));

export interface ColumnsDdt {
  supplier?: string;
  number?: string | null;
  date?: string | null;
  transport?: string | null;
  header?: string;
  rows?: string[];
  total?: string | null;
  /** false = la trascrizione finisce con l'ultima riga letta: niente totale né piede. */
  footer?: boolean;
  /** Righe da mettere prima della riga «chiave: valore» (per provare l'ordine della trascrizione). */
  before?: string[];
}

/** Il trasporto è nel piede del foglio. Per un foglio tagliato fa fede il giorno del DDT. */
export function columnsDeliveredToday(o: ColumnsDdt = {}): string {
  const date = businessToday().split('-').reverse().join('/');
  return ddtColumns({ ...(o.footer === false ? { date } : { transport: date }), ...o });
}

export function ddtColumns(o: ColumnsDdt = {}): string {
  const number = o.number === undefined ? '4417' : o.number;
  const date = o.date === undefined ? '28/11/2026' : o.date;
  const transport = o.transport === undefined ? '29/11/2026 05:00' : o.transport;
  const total = o.total === undefined ? '612,35' : o.total;
  const keyed = [
    'Codice Cliente: 0000000009999', 'Partita IVA o Codice Fiscale: IT 00000000000', 'Telefono: 0000-0000000',
    ...(date ? [`Data Documento: ${date}`] : []), ...(number ? [`Numero Documento: ${number}`] : []),
  ].join(' | ');
  return [
    o.supplier ?? 'MOLINO VERDI S.R.L.',
    'Via dei Mulini 12 - 00000 Città Sintetica (XX)',
    'P. IVA 00000000000 - SDI: XXXX0XX',
    'E-mail: ordini@molino-verdi.example.test',
    'Tel. 0000.00.00.00 - 000.00.00.000',
    'IBAN: IT00X0000000000000000000000 - Banca Sintetica di Prova Uno',
    'IBAN: IT00Y000000000000000000000 - Banca Sintetica Seconda Due',
    'Farine di una volta per chi lavora!',
    SLOGAN_CUT,
    'Documento di Trasporto',
    'Destinatario: [campo oscurato]',
    'Luogo... [campo oscurato]',
    '0000000000017',
    '0000000000024',
    ...(o.before ?? []),
    keyed,
    'Pagamento: 30 giorni fine mese | Causale del trasporto: Vendita | Pag. 1',
    '',
    o.header ?? COLUMNS_HEADER,
    ...(o.rows ?? COLUMNS_ROWS),
    ...(o.footer === false ? [] : [
      '',
      ...(total ? [`Totale Documento ${total}`] : []),
      '',
      'Trasporto a mezzo ______ Vettore',
      `N Colli 27 | Peso Netto | Peso Lordo | ${transport ? `Data e Ora del Trasporto ${transport}` : 'Data e Ora del Trasporto'} | Aspetto esterno dei beni`,
      'Firma conducente',
      'Annotazioni',
      'Firma destinatario',
      'Vettore | Data e ora del ritiro | Firma vettore',
      '',
      'Contributo ambientale assolto ove dovuto',
      'Informativa sintetica sul trattamento dei dati: i dati sono trattati ai sensi della normativa vigente, Sede 1, Via e n. civ.',
      '',
      '[Timbro e firma a penna: sigla, non leggibile, in basso a destra]',
    ]),
  ].join('\n');
}

/**
 * Gli avvisi del provider reale con il prompt esteso, riscritti sui dati sintetici: «fonte tagliata»
 * usata per celle VUOTE (scadenze non stampate, pesi del piede, un campo dell'intestazione), con la
 * zona «tabella» anche per il piede. Nessuno di questi punti può nascondere righe.
 */
export const PROVIDER_ISSUES: FixtureIssue[] = [
  { where: 'Destinazione: indirizzo coperto dalla cancellazione', kind: 'illeggibile', zone: 'intestazione' },
  { where: 'campo Pag subito dopo Causale del trasporto: Vendita, potrebbe mancare contenuto', kind: 'fonte_tagliata', zone: 'intestazione' },
  { where: 'celle vuote Peso Netto e Peso Lordo (riga N Colli 27), possibile contenuto mancante', kind: 'fonte_tagliata', zone: 'tabella' },
  { where: 'scadenza riga codice 5501 (BURRO PANETTO CONFEZIONE DA 1) non riportata, cella apparentemente vuota', kind: 'fonte_tagliata', zone: 'tabella' },
  { where: 'scadenza riga codice 2SEMOLA02008 (SEMOLA RIMACINATA SACCO 10KG) non riportata, cella apparentemente vuota', kind: 'fonte_tagliata', zone: 'tabella' },
];

/** Gli avvisi dell'evento reale, riscritti sui dati sintetici: destinatario oscurato, righe con celle omesse, slogan interrotto. */
export const COLUMNS_ISSUES: FixtureIssue[] = [
  { where: 'Destinazione / indirizzo destinatario', kind: 'illeggibile' },
  { where: 'riga 5501, quantità e scadenza', kind: 'associazione_incerta' },
  { where: 'riga 2SEMOLA02008, scadenza', kind: 'associazione_incerta' },
  { where: `intestazione '${SLOGAN_CUT}'`, kind: 'fonte_tagliata' },
];
