// =============================================================================
// modules/fiscal/monthly.ts — riepilogo IVA mensile. PURO e testato.
//
// Trasforma le righe grezze di `vat_monthly` (108) nel riepilogo che leggono il
// sito, il grafico in Analisi e l'agente: UN solo calcolo, le stesse cifre.
//
// Regole:
//   • IVA sulle vendite: scorporo del totale del mese per aliquota (DPR 633/1972,
//     art. 27: corrispettivi ÷ (100 + aliquota) × 100, al centesimo). In
//     forfettario le vendite non hanno IVA: nessuno scorporo.
//   • IVA sugli acquisti: solo fatture e note di credito (segno meno), mese della
//     data del documento, importi del riepilogo IVA del documento quando c'è.
//     Le operazioni in inversione contabile (natura N6) hanno imposta zero nel
//     documento: restano fuori e sono dichiarate.
//   • È una STIMA GESTIONALE, non la liquidazione: non applica detraibilità
//     parziale, pro rata, ventilazione dei corrispettivi, liquidazione
//     trimestrale, né il momento di registrazione della fattura. Chi legge lo sa
//     da `VAT_ESTIMATE_NOTE`, sempre accanto alle cifre.
// Tutto in centesimi interi.
// =============================================================================

import { scorporo, toCents, vatRateLabel } from './vat';
import { vatKeyLabel } from './document-vat';

export interface VatMonthlyRow {
  month: string; side: string; vatRate: number | null; vatNature: string | null;
  gross: number | null; taxable: number | null; tax: number | null; items: number; recipeRateGross: number;
}

export type VatSummaryRegime = 'ordinario' | 'forfettario' | null;

export interface MonthlySalesRate {
  vatRate: number; grossCents: number; taxableCents: number; vatCents: number; lines: number;
  /** Parte dell'importo la cui aliquota viene dalla ricetta (la cassa non l'ha comunicata). */
  recipeRateGrossCents: number;
}
export interface MonthlyPurchaseRate { vatRate: number; vatNature: string | null; taxableCents: number; vatCents: number; documents: number }

export interface MonthlyVat {
  /** Primo giorno del mese, YYYY-MM-01. */
  month: string;
  sales: {
    byRate: MonthlySalesRate[];
    grossCents: number; taxableCents: number; vatCents: number;
    /** Righe di scontrino fuori dal conto: senza aliquota o senza importo. */
    missingLines: number; missingGrossCents: number;
    receipts: number;
    /** Somma dei totali degli scontrini; null se nessuno scontrino ha un totale. */
    receiptsTotalCents: number | null;
    recipeRateGrossCents: number;
  };
  purchases: {
    byRate: MonthlyPurchaseRate[];
    taxableCents: number; vatCents: number;
    /** Imponibile in inversione contabile (N6): imposta da integrare, non compresa. */
    reverseChargeTaxableCents: number;
    missingLines: number; missingTaxableCents: number;
    documents: number; mismatchDocuments: number;
  };
  /** IVA vendite − IVA acquisti. Solo in regime ordinario; null altrimenti. */
  balanceCents: number | null;
}

export const VAT_ESTIMATE_NOTE =
  'Stima gestionale, non è la liquidazione IVA: conta le vendite registrate e le fatture d’acquisto presenti in Documenti (anche non ancora verificate), nel mese della loro data. Detraibilità, registrazione e versamento li stabilisce il commercialista.';

const c = (v: number | null) => (v === null ? 0 : toCents(Number(v)));

export function buildMonthlyVat(rows: readonly VatMonthlyRow[], months: readonly string[], regime: VatSummaryRegime): MonthlyVat[] {
  return months.map((month) => {
    const of = (side: string) => rows.filter((r) => r.month === month && r.side === side);
    const salesCarryVat = regime !== 'forfettario';

    const salesByRate: MonthlySalesRate[] = of('sales').map((r) => {
      const grossCents = c(r.gross);
      const rate = r.vatRate as number;
      const split = salesCarryVat ? scorporo(grossCents, rate) : { taxableCents: grossCents, vatCents: 0 };
      return { vatRate: rate, grossCents, taxableCents: split.taxableCents, vatCents: split.vatCents, lines: r.items, recipeRateGrossCents: c(r.recipeRateGross) };
    }).sort((a, b) => a.vatRate - b.vatRate);
    const missing = of('sales_missing')[0];
    const receipts = of('sales_receipts')[0];

    const purchasesByRate: MonthlyPurchaseRate[] = [];
    for (const r of of('purchases')) {
      const same = purchasesByRate.find((p) => p.vatRate === r.vatRate && p.vatNature === r.vatNature);
      if (same) { same.taxableCents += c(r.taxable); same.vatCents += c(r.tax); same.documents += r.items; }
      else purchasesByRate.push({ vatRate: r.vatRate as number, vatNature: r.vatNature, taxableCents: c(r.taxable), vatCents: c(r.tax), documents: r.items });
    }
    purchasesByRate.sort((a, b) => a.vatRate - b.vatRate || (a.vatNature ?? '').localeCompare(b.vatNature ?? ''));
    const pMissing = of('purchases_missing')[0];

    const salesVat = salesByRate.reduce((s, r) => s + r.vatCents, 0);
    const purchaseVat = purchasesByRate.reduce((s, r) => s + r.vatCents, 0);
    return {
      month,
      sales: {
        byRate: salesByRate,
        grossCents: salesByRate.reduce((s, r) => s + r.grossCents, 0),
        taxableCents: salesByRate.reduce((s, r) => s + r.taxableCents, 0),
        vatCents: salesVat,
        missingLines: missing?.items ?? 0, missingGrossCents: c(missing?.gross ?? null),
        receipts: receipts?.items ?? 0,
        receiptsTotalCents: receipts && receipts.gross !== null ? c(receipts.gross) : null,
        recipeRateGrossCents: salesByRate.reduce((s, r) => s + r.recipeRateGrossCents, 0),
      },
      purchases: {
        byRate: purchasesByRate,
        taxableCents: purchasesByRate.reduce((s, r) => s + r.taxableCents, 0),
        vatCents: purchaseVat,
        reverseChargeTaxableCents: purchasesByRate.filter((r) => r.vatNature?.startsWith('N6')).reduce((s, r) => s + r.taxableCents, 0),
        missingLines: pMissing?.items ?? 0, missingTaxableCents: c(pMissing?.taxable ?? null),
        documents: of('purchases_docs')[0]?.items ?? 0,
        mismatchDocuments: of('purchases_mismatch')[0]?.items ?? 0,
      },
      balanceCents: regime === 'ordinario' ? salesVat - purchaseVat : null,
    };
  });
}

/** Primi giorni degli ultimi `count` mesi fino a quello di `today` (YYYY-MM-DD), dal più vecchio. */
export function lastMonths(today: string, count: number): string[] {
  const [y, m] = today.split('-').map(Number);
  const out: string[] = [];
  for (let k = count - 1; k >= 0; k--) {
    const d = new Date(Date.UTC(y, m - 1 - k, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`);
  }
  return out;
}

const MONTHS_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
export function monthName(month: string, withYear = true): string {
  const [y, m] = month.split('-').map(Number);
  return withYear ? `${MONTHS_IT[m - 1]} ${y}` : MONTHS_IT[m - 1];
}

export const euroCents = (cents: number): string =>
  `${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Avvisi di completezza del mese: ciò che è rimasto FUORI dalle cifre. Stesse frasi nel sito e in chat. */
export function monthlyVatWarnings(m: MonthlyVat, regime: VatSummaryRegime): string[] {
  const out: string[] = [];
  if (m.sales.missingLines > 0 && regime !== 'forfettario') {
    out.push(`${m.sales.missingLines} ${m.sales.missingLines === 1 ? 'riga di scontrino non è compresa' : 'righe di scontrino non sono comprese'}: manca l’aliquota o l’importo${m.sales.missingGrossCents > 0 ? ` (${euroCents(m.sales.missingGrossCents)})` : ''}.`);
  }
  if (m.sales.recipeRateGrossCents > 0 && regime !== 'forfettario') {
    out.push(`Per ${euroCents(m.sales.recipeRateGrossCents)} di vendite l’aliquota è quella della ricetta, non della cassa: se lo stesso prodotto si vende con aliquote diverse (asporto e consumo sul posto) la cifra può differire.`);
  }
  if (m.purchases.missingLines > 0) {
    out.push(`${m.purchases.missingLines} ${m.purchases.missingLines === 1 ? 'riga di fattura non è compresa' : 'righe di fattura non sono comprese'}: manca l’aliquota${m.purchases.missingTaxableCents !== 0 ? ` (${euroCents(m.purchases.missingTaxableCents)} di imponibile)` : ''}.`);
  }
  if (m.purchases.mismatchDocuments > 0) {
    out.push(`${m.purchases.mismatchDocuments} ${m.purchases.mismatchDocuments === 1 ? 'fattura ha' : 'fatture hanno'} un’IVA che non torna: ${m.purchases.mismatchDocuments === 1 ? 'va controllata' : 'vanno controllate'} in Documenti.`);
  }
  if (m.purchases.reverseChargeTaxableCents !== 0) {
    out.push(`${euroCents(m.purchases.reverseChargeTaxableCents)} di acquisti in inversione contabile: l’IVA va integrata da te e non è compresa.`);
  }
  return out;
}

/** Il mese in parole, per l'agente (chat e pannello del sito). */
export function monthlyVatText(m: MonthlyVat, regime: VatSummaryRegime): string[] {
  const title = `IVA di ${monthName(m.month)}`;
  if (regime === null) {
    return [`${title}: il regime IVA non è indicato, quindi non posso dire se le tue vendite hanno IVA. Si sceglie dal sito, in Impostazioni → Dati fiscali.`];
  }
  const lines: string[] = [];
  const purchaseRates = m.purchases.byRate.filter((r) => r.vatCents !== 0 || r.taxableCents !== 0)
    .map((r) => `• ${vatKeyLabel(r.vatRate, r.vatNature)}: imponibile ${euroCents(r.taxableCents)}, IVA ${euroCents(r.vatCents)}`);
  if (regime === 'forfettario') {
    lines.push(`${title} (regime forfettario): le vendite non hanno IVA.`);
    lines.push(m.purchases.documents === 0
      ? 'IVA pagata sugli acquisti: nessuna fattura d’acquisto archiviata con data in questo mese.'
      : `IVA pagata sugli acquisti, che per te è un costo: ${euroCents(m.purchases.vatCents)} su ${m.purchases.documents} ${m.purchases.documents === 1 ? 'fattura' : 'fatture'}.`);
    lines.push(...purchaseRates);
  } else {
    lines.push(`${title} (regime ordinario), stima:`);
    lines.push(m.sales.byRate.length === 0
      ? '• IVA sulle vendite: nessuna vendita con aliquota e importo in questo mese.'
      : `• IVA sulle vendite: ${euroCents(m.sales.vatCents)} (${m.sales.byRate.map((r) => `${vatRateLabel(r.vatRate)}: ${euroCents(r.vatCents)} su ${euroCents(r.grossCents)} IVA inclusa`).join('; ')}).`);
    lines.push(m.purchases.documents === 0
      ? '• IVA sulle fatture d’acquisto: nessuna fattura archiviata con data in questo mese.'
      : `• IVA sulle fatture d’acquisto: ${euroCents(m.purchases.vatCents)} su ${m.purchases.documents} ${m.purchases.documents === 1 ? 'fattura' : 'fatture'}.`);
    lines.push(...purchaseRates.map((l) => `  ${l}`));
    const balance = m.balanceCents as number;
    lines.push(balance >= 0
      ? `• Differenza: ${euroCents(balance)} in più sulle vendite.`
      : `• Differenza: ${euroCents(-balance)} in più sugli acquisti.`);
  }
  lines.push(...monthlyVatWarnings(m, regime));
  lines.push(VAT_ESTIMATE_NOTE);
  return lines;
}
