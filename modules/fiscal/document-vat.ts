// =============================================================================
// modules/fiscal/document-vat.ts — quadratura IVA di un documento. PURO e testato.
//
// Confronta righe, riepilogo IVA e totale con le stesse regole e tolleranze dei
// controlli del Sistema di Interscambio sulla fattura elettronica:
//   • imposta = imponibile × aliquota / 100, tolleranza 1 centesimo (controllo 00421);
//   • imponibile = somma dei totali di riga della stessa aliquota/natura (più
//     l'arrotondamento dichiarato), tolleranza 1 euro (controllo 00422);
//   • totale documento = somma di imponibili e imposte (più arrotondamento),
//     tolleranza 1 centesimo — controllo nostro, il SdI non lo fa.
// Se qualcosa non torna NON si corregge e NON si sceglie: l'esito elenca le
// differenze e chi lo legge (sito o agente) le chiede a una persona.
// Tutto in centesimi interi.
// =============================================================================

import { vatOn } from './vat';

export interface VatLine { totalCents: number | null; vatRate: number | null; vatNature: string | null }
export interface VatSummaryRow {
  vatRate: number; vatNature: string | null; taxableCents: number; taxCents: number;
  /** Arrotondamento dichiarato nel riepilogo (FatturaPA 2.2.2.4), se c'è. */
  roundingCents?: number;
}
export type VatIssueKind = 'line_without_rate' | 'line_without_total' | 'tax' | 'taxable' | 'rate_without_summary' | 'total';
export interface VatIssue { kind: VatIssueKind; vatRate: number | null; vatNature: string | null; expectedCents: number | null; actualCents: number | null; count?: number }
export interface VatCheck {
  /** ok = tutto torna · mismatch = una differenza oltre la tolleranza · incomplete = manca un dato per controllare. */
  status: 'ok' | 'mismatch' | 'incomplete';
  issues: VatIssue[];
  /** Riepilogo usato: quello del documento, o quello ricavato dalle righe se il documento non lo riporta. */
  summary: VatSummaryRow[];
  summaryFrom: 'document' | 'lines' | 'none';
}

export const TAX_TOLERANCE_CENTS = 1;
export const TAXABLE_TOLERANCE_CENTS = 100;
export const TOTAL_TOLERANCE_CENTS = 1;

const keyOf = (rate: number, nature: string | null) => `${rate.toFixed(2)}|${nature ?? ''}`;

/** Riepilogo ricavato dalle sole righe con aliquota e totale. */
export function summaryFromLines(lines: readonly VatLine[]): VatSummaryRow[] {
  const map = new Map<string, VatSummaryRow>();
  for (const l of lines) {
    if (l.vatRate === null || l.totalCents === null) continue;
    const k = keyOf(l.vatRate, l.vatNature);
    const row = map.get(k) ?? { vatRate: l.vatRate, vatNature: l.vatNature, taxableCents: 0, taxCents: 0 };
    row.taxableCents += l.totalCents;
    map.set(k, row);
  }
  return [...map.values()].map((r) => ({ ...r, taxCents: vatOn(r.taxableCents, r.vatRate) }))
    .sort((a, b) => a.vatRate - b.vatRate || (a.vatNature ?? '').localeCompare(b.vatNature ?? ''));
}

export function checkDocumentVat(input: {
  lines: readonly VatLine[];
  /** Riepilogo scritto sul documento; vuoto = il documento non lo riporta (o non è stato letto). */
  summary: readonly VatSummaryRow[];
  totalCents: number | null;
  /** Arrotondamento del totale documento (FatturaPA 2.1.1.10), se c'è. */
  documentRoundingCents?: number;
}): VatCheck {
  const issues: VatIssue[] = [];
  const noRate = input.lines.filter((l) => l.vatRate === null).length;
  const noTotal = input.lines.filter((l) => l.vatRate !== null && l.totalCents === null).length;
  const fromLines = summaryFromLines(input.lines);
  const hasDocumentSummary = input.summary.length > 0;
  // Con il riepilogo scritto sul documento, quello fa fede: righe senza aliquota o importo (una
  // fattura fotografata, di cui non si salvano i prezzi) tolgono solo il confronto riga per riga.
  if (!hasDocumentSummary) {
    if (noRate > 0) issues.push({ kind: 'line_without_rate', vatRate: null, vatNature: null, expectedCents: null, actualCents: null, count: noRate });
    if (noTotal > 0) issues.push({ kind: 'line_without_total', vatRate: null, vatNature: null, expectedCents: null, actualCents: null, count: noTotal });
  }
  const summary = hasDocumentSummary ? [...input.summary] : fromLines;
  const linesComplete = noRate === 0 && noTotal === 0;

  if (hasDocumentSummary) {
    const byKey = new Map(fromLines.map((r) => [keyOf(r.vatRate, r.vatNature), r]));
    for (const row of input.summary) {
      const expectedTax = vatOn(row.taxableCents, row.vatRate);
      if (Math.abs(expectedTax - row.taxCents) > TAX_TOLERANCE_CENTS) {
        issues.push({ kind: 'tax', vatRate: row.vatRate, vatNature: row.vatNature, expectedCents: expectedTax, actualCents: row.taxCents });
      }
      // L'imponibile si confronta con le righe solo se tutte le righe hanno aliquota e totale.
      if (linesComplete && input.lines.length > 0) {
        const sum = (byKey.get(keyOf(row.vatRate, row.vatNature))?.taxableCents ?? 0) + (row.roundingCents ?? 0);
        if (Math.abs(sum - row.taxableCents) > TAXABLE_TOLERANCE_CENTS) {
          issues.push({ kind: 'taxable', vatRate: row.vatRate, vatNature: row.vatNature, expectedCents: sum, actualCents: row.taxableCents });
        }
      }
    }
    if (linesComplete) {
      const inSummary = new Set(input.summary.map((r) => keyOf(r.vatRate, r.vatNature)));
      for (const r of fromLines) {
        if (!inSummary.has(keyOf(r.vatRate, r.vatNature)) && r.taxableCents !== 0) {
          issues.push({ kind: 'rate_without_summary', vatRate: r.vatRate, vatNature: r.vatNature, expectedCents: r.taxableCents, actualCents: null });
        }
      }
    }
  }

  if (input.totalCents !== null && (hasDocumentSummary || linesComplete) && summary.length > 0) {
    const computed = summary.reduce((s, r) => s + r.taxableCents + r.taxCents, 0) + (input.documentRoundingCents ?? 0);
    if (Math.abs(computed - input.totalCents) > TOTAL_TOLERANCE_CENTS) {
      issues.push({ kind: 'total', vatRate: null, vatNature: null, expectedCents: computed, actualCents: input.totalCents });
    }
  }

  const mismatch = issues.some((i) => i.kind === 'tax' || i.kind === 'taxable' || i.kind === 'rate_without_summary' || i.kind === 'total');
  const incomplete = issues.some((i) => i.kind === 'line_without_rate' || i.kind === 'line_without_total')
    || (!hasDocumentSummary && input.lines.length === 0);
  return {
    status: mismatch ? 'mismatch' : incomplete ? 'incomplete' : 'ok',
    issues,
    summary,
    summaryFrom: hasDocumentSummary ? 'document' : summary.length > 0 ? 'lines' : 'none',
  };
}

const eur = (cents: number) => `${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const NATURE_LABELS: Record<string, string> = {
  N1: 'escluse dalla base imponibile', N2: 'non soggette', N3: 'non imponibili', N4: 'esenti', N5: 'regime del margine',
  N6: 'inversione contabile', N7: 'IVA assolta in altro Stato UE',
};
export function vatKeyLabel(rate: number | null, nature: string | null): string {
  if (rate === null) return 'IVA non indicata';
  if (rate === 0) return nature ? `senza IVA (${nature} — ${NATURE_LABELS[nature.slice(0, 2)] ?? 'natura'})` : 'IVA allo 0%';
  return `IVA al ${String(rate).replace('.', ',')}%`;
}

/** Una frase per differenza: la stessa nel sito e in chat. */
export function vatIssueText(i: VatIssue): string {
  const key = vatKeyLabel(i.vatRate, i.vatNature);
  switch (i.kind) {
    case 'line_without_rate':
      return `${i.count} ${i.count === 1 ? 'riga non ha' : 'righe non hanno'} l’aliquota IVA.`;
    case 'line_without_total':
      return `${i.count} ${i.count === 1 ? 'riga non ha' : 'righe non hanno'} l’importo.`;
    case 'tax':
      return `${key}: l’imposta scritta è ${eur(i.actualCents as number)}, ma sull’imponibile dovrebbe essere ${eur(i.expectedCents as number)}.`;
    case 'taxable':
      return `${key}: le righe sommano ${eur(i.expectedCents as number)}, ma il riepilogo indica un imponibile di ${eur(i.actualCents as number)}.`;
    case 'rate_without_summary':
      return `${key}: ci sono righe per ${eur(i.expectedCents as number)} ma il riepilogo IVA non ha questa aliquota.`;
    case 'total':
      return `Totale: imponibili e imposte sommano ${eur(i.expectedCents as number)}, ma il totale del documento è ${eur(i.actualCents as number)}.`;
  }
}

export function vatCheckHeadline(check: Pick<VatCheck, 'status'>): string {
  return check.status === 'ok' ? 'L’IVA del documento torna.'
    : check.status === 'mismatch' ? 'L’IVA del documento non torna: va controllata sul documento.'
    : 'L’IVA del documento non si può controllare del tutto: manca un dato.';
}

/** L'esito com'è salvato su commercial_documents.vat_check. */
export interface StoredVatCheck { status: VatCheck['status']; issues: VatIssue[]; summaryFrom: VatCheck['summaryFrom'] }

export function parseStoredVatCheck(raw: unknown): StoredVatCheck | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<StoredVatCheck>;
  if (v.status !== 'ok' && v.status !== 'mismatch' && v.status !== 'incomplete') return null;
  return { status: v.status, issues: Array.isArray(v.issues) ? v.issues : [], summaryFrom: v.summaryFrom ?? 'none' };
}
