// =============================================================================
// modules/fiscal/fatturapa.ts — lettura di una fattura elettronica (FatturaPA). PURO.
//
// Formato ordinario (tracciato 1.2: FPR12 fra privati, FPA12 verso la PA), come da
// «Specifiche tecniche» dell'Agenzia delle Entrate (allegato A, versione 1.9).
// Si leggono i dati così come sono scritti: nessun importo ricalcolato, nessuna
// aliquota dedotta. Ciò che non si sa leggere si RIFIUTA con un messaggio chiaro:
//   • fattura semplificata (FSM10): tracciato diverso, non ancora letto;
//   • file senza corpo o senza righe.
// Un file può contenere più fatture (lotto): `bodies` le elenca tutte.
// =============================================================================

import { XmlError, child, children, decodeXmlBytes, parseXml, textAt, type XmlNode } from './xml';
import { extractP7mContent, looksLikeP7m } from './p7m';

export class EInvoiceError extends Error {
  constructor(message: string) { super(message); this.name = 'EInvoiceError'; }
}

export interface EInvoiceParty {
  vatCountry: string | null;
  vatNumber: string | null;
  fiscalCode: string | null;
  name: string | null;
}

export interface EInvoiceLine {
  number: number | null;
  description: string;
  /** Quantità com'è scritta; null = il fornitore non l'ha indicata (servizi, spese). */
  quantity: number | null;
  unitSaid: string | null;
  /** Prezzo unitario com'è scritto (fino a 8 decimali), al netto di IVA e PRIMA degli sconti di riga. */
  unitPrice: number;
  /** PrezzoTotale della riga in centesimi, dopo sconti e maggiorazioni: può essere negativo. */
  totalCents: number;
  vatRate: number;
  vatNature: string | null;
  /** Codice articolo del fornitore (primo CodiceArticolo), se c'è. */
  code: string | null;
  /** SC sconto · PR premio · AB abbuono · AC spesa accessoria; null = cessione normale. */
  kind: string | null;
  hasDiscount: boolean;
}

export interface EInvoiceSummary {
  vatRate: number;
  vatNature: string | null;
  taxableCents: number;
  taxCents: number;
  roundingCents: number;
  exigibility: 'I' | 'D' | 'S' | null;
}

export interface EInvoiceBody {
  /** TD01 fattura, TD04 nota di credito, TD24 fattura differita… com'è scritto. */
  docType: string;
  date: string;
  number: string;
  currency: string;
  totalCents: number | null;
  roundingCents: number;
  stampDutyCents: number | null;
  withholdingCents: number | null;
  causale: string | null;
  lines: EInvoiceLine[];
  summary: EInvoiceSummary[];
  /** DDT citati (fattura differita): numero e data. */
  ddt: { number: string; date: string | null }[];
  dueDate: string | null;
}

export interface EInvoiceFile {
  format: string | null;
  supplier: EInvoiceParty;
  customer: EInvoiceParty;
  bodies: EInvoiceBody[];
  /** true se il file era una busta firmata .p7m: il contenuto è stato estratto, la firma non verificata. */
  signed: boolean;
}

/** «1234.50» → 123450 centesimi, senza passare dalla virgola mobile. Oltre 2 decimali si arrotonda. */
export function decimalToCents(raw: string): number {
  const m = /^\s*(-?)(\d+)(?:\.(\d+))?\s*$/.exec(raw);
  if (!m) throw new EInvoiceError(`Importo non leggibile: «${raw}».`);
  const frac = (m[3] ?? '').padEnd(3, '0');
  let cents = Number(m[2]) * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  return m[1] === '-' ? -cents : cents;
}

function decimal(raw: string | null, what: string): number {
  if (raw === null || !/^-?\d+(\.\d+)?$/.test(raw)) throw new EInvoiceError(`${what} mancante o non leggibile nella fattura.`);
  return Number(raw);
}

function party(node: XmlNode | null): EInvoiceParty {
  const anag = child(node, 'DatiAnagrafici');
  const name = textAt(anag, 'Anagrafica', 'Denominazione')
    ?? ([textAt(anag, 'Anagrafica', 'Nome'), textAt(anag, 'Anagrafica', 'Cognome')].filter(Boolean).join(' ') || null);
  return {
    vatCountry: textAt(anag, 'IdFiscaleIVA', 'IdPaese'),
    vatNumber: textAt(anag, 'IdFiscaleIVA', 'IdCodice'),
    fiscalCode: textAt(anag, 'CodiceFiscale'),
    name,
  };
}

const isoDate = (raw: string | null): string | null => (raw && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null);

function body(node: XmlNode, index: number): EInvoiceBody {
  const general = child(child(node, 'DatiGenerali'), 'DatiGeneraliDocumento');
  const docType = textAt(general, 'TipoDocumento');
  const date = isoDate(textAt(general, 'Data'));
  const number = textAt(general, 'Numero');
  if (!docType || !date || !number) throw new EInvoiceError(`Fattura ${index + 1} del file: mancano tipo, data o numero del documento.`);

  const goods = child(node, 'DatiBeniServizi');
  const lines: EInvoiceLine[] = children(goods, 'DettaglioLinee').map((l) => {
    const description = textAt(l, 'Descrizione') ?? '';
    const rate = decimal(textAt(l, 'AliquotaIVA'), `Aliquota IVA della riga «${description.slice(0, 40)}»`);
    const quantity = textAt(l, 'Quantita');
    return {
      number: textAt(l, 'NumeroLinea') ? Number(textAt(l, 'NumeroLinea')) : null,
      description,
      quantity: quantity === null ? null : decimal(quantity, 'Quantità'),
      unitSaid: textAt(l, 'UnitaMisura'),
      unitPrice: decimal(textAt(l, 'PrezzoUnitario'), `Prezzo unitario della riga «${description.slice(0, 40)}»`),
      totalCents: decimalToCents(textAt(l, 'PrezzoTotale') ?? ''),
      vatRate: rate,
      vatNature: textAt(l, 'Natura'),
      code: textAt(child(l, 'CodiceArticolo'), 'CodiceValore'),
      kind: textAt(l, 'TipoCessionePrestazione'),
      hasDiscount: children(l, 'ScontoMaggiorazione').length > 0,
    };
  });
  if (lines.length === 0) throw new EInvoiceError(`Fattura n. ${number}: non contiene righe.`);

  const summary: EInvoiceSummary[] = children(goods, 'DatiRiepilogo').map((r) => {
    const ex = textAt(r, 'EsigibilitaIVA');
    return {
      vatRate: decimal(textAt(r, 'AliquotaIVA'), 'Aliquota IVA del riepilogo'),
      vatNature: textAt(r, 'Natura'),
      taxableCents: decimalToCents(textAt(r, 'ImponibileImporto') ?? ''),
      taxCents: decimalToCents(textAt(r, 'Imposta') ?? ''),
      roundingCents: textAt(r, 'Arrotondamento') ? decimalToCents(textAt(r, 'Arrotondamento') as string) : 0,
      exigibility: ex === 'I' || ex === 'D' || ex === 'S' ? ex : null,
    };
  });
  if (summary.length === 0) throw new EInvoiceError(`Fattura n. ${number}: manca il riepilogo IVA.`);

  const stamp = child(general, 'DatiBollo');
  const withholding = children(general, 'DatiRitenuta').map((w) => textAt(w, 'ImportoRitenuta')).filter((v): v is string => v !== null);
  const total = textAt(general, 'ImportoTotaleDocumento');
  const rounding = textAt(general, 'Arrotondamento');
  const causale = children(general, 'Causale').map((c) => c.text.trim()).filter(Boolean).join(' ') || null;
  const dueDates = children(child(node, 'DatiPagamento'), 'DettaglioPagamento').map((p) => isoDate(textAt(p, 'DataScadenzaPagamento'))).filter((d): d is string => d !== null).sort();

  return {
    docType, date, number,
    currency: textAt(general, 'Divisa') ?? 'EUR',
    totalCents: total === null ? null : decimalToCents(total),
    roundingCents: rounding === null ? 0 : decimalToCents(rounding),
    stampDutyCents: stamp && textAt(stamp, 'ImportoBollo') ? decimalToCents(textAt(stamp, 'ImportoBollo') as string) : stamp ? 200 : null,
    withholdingCents: withholding.length > 0 ? withholding.reduce((s, v) => s + decimalToCents(v), 0) : null,
    causale,
    lines, summary,
    ddt: children(child(node, 'DatiGenerali'), 'DatiDDT').map((d) => ({ number: textAt(d, 'NumeroDDT') ?? '', date: isoDate(textAt(d, 'DataDDT')) })).filter((d) => d.number !== ''),
    dueDate: dueDates[0] ?? null,
  };
}

/** Legge i byte di un file .xml o .xml.p7m. Lancia EInvoiceError con un messaggio per l'utente. */
export function readEInvoice(bytes: Uint8Array, fileName = ''): EInvoiceFile {
  let signed = false;
  let xmlBytes = bytes;
  try {
    if (looksLikeP7m(fileName, bytes)) { xmlBytes = extractP7mContent(bytes); signed = true; }
  } catch (err) {
    throw new EInvoiceError(err instanceof Error ? err.message : 'Il file firmato non si apre.');
  }
  let root: XmlNode;
  try {
    root = parseXml(decodeXmlBytes(xmlBytes));
  } catch (err) {
    if (err instanceof XmlError) throw new EInvoiceError(`Il file non è un XML leggibile: ${err.message}`);
    throw err;
  }
  if (root.name === 'FatturaElettronicaSemplificata') {
    throw new EInvoiceError('È una fattura semplificata: questo tracciato non è ancora letto. Registrala a mano dal documento.');
  }
  if (root.name !== 'FatturaElettronica') {
    throw new EInvoiceError('Il file non è una fattura elettronica (manca l’elemento FatturaElettronica).');
  }
  const header = child(root, 'FatturaElettronicaHeader');
  const bodies = children(root, 'FatturaElettronicaBody');
  if (!header || bodies.length === 0) throw new EInvoiceError('La fattura elettronica è incompleta: manca l’intestazione o il corpo.');
  return {
    format: root.attrs.versione ?? textAt(header, 'DatiTrasmissione', 'FormatoTrasmissione'),
    supplier: party(child(header, 'CedentePrestatore')),
    customer: party(child(header, 'CessionarioCommittente')),
    bodies: bodies.map(body),
    signed,
  };
}

/** Tipi documento che riducono l'acquisto (note di credito). */
export const CREDIT_NOTE_TYPES: readonly string[] = ['TD04', 'TD08'];
/** Tipi documento emessi da chi compra per integrare l'IVA (autofatture/integrazioni): non sono acquisti da registrare qui. */
export const SELF_INVOICE_TYPES: readonly string[] = ['TD16', 'TD17', 'TD18', 'TD19', 'TD20', 'TD21', 'TD22', 'TD23', 'TD26', 'TD27', 'TD28', 'TD29'];

export const EINVOICE_TYPE_LABELS: Record<string, string> = {
  TD01: 'Fattura', TD02: 'Acconto su fattura', TD03: 'Acconto su parcella', TD04: 'Nota di credito', TD05: 'Nota di debito',
  TD06: 'Parcella', TD24: 'Fattura differita', TD25: 'Fattura differita (triangolare)',
};
