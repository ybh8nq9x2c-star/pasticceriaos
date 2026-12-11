// =============================================================================
// modules/identity/fiscal-regime.ts — regime IVA e cosa cambia nei conti.
// Modulo PURO e testato (`__tests__/fiscal-regime.test.ts`).
//
// Il regime si sceglie con la forma giuridica (registrazione o impostazioni) e
// il resto dell'app lo legge da qui, mai dalla colonna: `fiscalPolicy()` dice
// se le vendite portano IVA e se l'IVA sugli acquisti è un costo.
//
// Regola di compatibilità: il forfettario è delle persone fisiche, non delle
// società. Lo stesso elenco è nel vincolo della migration 104: se cambi uno,
// cambia l'altro. Sono regole fiscali generali: chi decide il regime della
// singola attività è il commercialista, l'app non lo deduce.
// =============================================================================

import type { LegalForm } from './vat';

export const VAT_REGIMES = ['ordinario', 'forfettario'] as const;
export type VatRegime = (typeof VAT_REGIMES)[number];

export const VAT_REGIME_LABELS: Record<VatRegime, string> = {
  ordinario: 'Ordinario (anche contabilità semplificata)',
  forfettario: 'Forfettario',
};

/** Etichetta breve, per le righe di stato. */
export const VAT_REGIME_SHORT: Record<VatRegime, string> = {
  ordinario: 'Ordinario',
  forfettario: 'Forfettario',
};

export const VAT_REGIME_HINTS: Record<VatRegime, string> = {
  ordinario: 'Applichi l’IVA sulle vendite e detrai quella degli acquisti.',
  forfettario: 'Non applichi l’IVA sulle vendite e non detrai quella degli acquisti.',
};

/** Forme giuridiche che non possono stare nel forfettario (vincolo DB 104). */
export const FORFETTARIO_EXCLUDED_FORMS: readonly LegalForm[] = [
  'srl', 'srls', 'spa', 'sas', 'snc', 'sapa', 'cooperativa',
];

export function normalizeVatRegime(raw: string | null | undefined): VatRegime | null {
  if (!raw) return null;
  return (VAT_REGIMES as readonly string[]).includes(raw) ? (raw as VatRegime) : null;
}

/** Regimi selezionabili per una forma giuridica (forma non indicata = tutti). */
export function allowedVatRegimes(legalForm: LegalForm | null): VatRegime[] {
  if (legalForm && FORFETTARIO_EXCLUDED_FORMS.includes(legalForm)) return ['ordinario'];
  return [...VAT_REGIMES];
}

export function isVatRegimeAllowed(regime: VatRegime | null, legalForm: LegalForm | null): boolean {
  return regime === null || allowedVatRegimes(legalForm).includes(regime);
}

/** Perché un regime non è ammesso (null se lo è): il messaggio per l'utente. */
export function vatRegimeConflict(regime: VatRegime | null, legalForm: LegalForm | null): string | null {
  if (isVatRegimeAllowed(regime, legalForm)) return null;
  return 'Il regime forfettario è per le persone fisiche: una società è in regime ordinario.';
}

/**
 * Regime che vale per i conti. Una società senza regime indicato è comunque in
 * ordinario (è l'unico che può avere); altrimenti quello scelto, o nessuno.
 */
export function effectiveVatRegime(regime: VatRegime | null, legalForm: LegalForm | null): VatRegime | null {
  if (regime) return regime;
  const allowed = allowedVatRegimes(legalForm);
  return allowed.length === 1 ? allowed[0] : null;
}

export interface FiscalPolicy {
  /** Regime che vale per i conti (null = non indicato). */
  regime: VatRegime | null;
  /** false = regime non indicato: i conti seguono l'ordinario e l'app lo chiede. */
  configured: boolean;
  /** Le vendite portano IVA: il ricavo vero è l'imponibile, non il prezzo in vetrina. */
  salesCarryVat: boolean;
  /** L'IVA sugli acquisti si detrae: i costi si leggono al netto IVA. */
  purchaseVatDeductible: boolean;
  /** Il prezzo di vendita è sempre quello in vetrina (105): resta per chi lo legge. */
  sellPriceBasis: 'shelf';
  /** Una riga per l'utente: cosa vuol dire il regime nei conti. */
  summary: string;
}

/**
 * Cosa cambia nei conti, dal regime e dalla forma giuridica. Senza regime si
 * resta al comportamento di oggi (tutto al netto IVA, come in ordinario).
 */
export function fiscalPolicy(regime: VatRegime | null, legalForm: LegalForm | null): FiscalPolicy {
  const effective = effectiveVatRegime(regime, legalForm);
  if (effective === 'forfettario') {
    return {
      regime: effective,
      configured: true,
      salesCarryVat: false,
      purchaseVatDeductible: false,
      sellPriceBasis: 'shelf',
      summary: 'Forfettario: le vendite non hanno IVA e l’IVA sugli acquisti è un costo.',
    };
  }
  return {
    regime: effective,
    configured: effective !== null,
    salesCarryVat: true,
    purchaseVatDeductible: true,
    sellPriceBasis: 'shelf',
    summary: effective === 'ordinario'
      ? 'Ordinario: costi e ricavi si confrontano al netto IVA.'
      : 'Regime IVA non indicato: i conti si fanno al netto IVA, come in regime ordinario.',
  };
}

/**
 * Etichetta breve del prezzo di vendita nei form della ricetta. Dalla 105 il
 * prezzo è SEMPRE quello in vetrina: in ordinario lo scorporo lo fa l'aliquota
 * della ricetta, non chi scrive il prezzo.
 */
export function sellPriceHint(policy: FiscalPolicy): string {
  return policy.configured && policy.salesCarryVat ? 'prezzo in vetrina, IVA inclusa' : 'prezzo in vetrina';
}

/** Nota generale sul margine (elenchi e classifiche): la scheda di una ricetta usa `marginBasisNote`. */
export function marginVatNote(policy: FiscalPolicy): string {
  if (!policy.configured) {
    return 'Regime IVA non indicato: il margine confronta il prezzo di vendita così com’è con i costi IVA esclusa. Scegli il regime in Impostazioni → Dati fiscali.';
  }
  if (policy.salesCarryVat) {
    return 'Margine sul prezzo senza IVA: il prezzo in vetrina è scorporato con l’aliquota della ricetta (senza aliquota il margine non si calcola). Costi IVA esclusa.';
  }
  return 'Forfettario: nessuna IVA sulle vendite; il costo comprende l’IVA pagata sugli ingredienti (se manca un’aliquota il margine non si calcola).';
}

// ── Frasi per l'agente (chat e pannello del sito): ogni cifra dice la sua base ──

/** Base del valore degli scontrini: sono prezzi al banco, IVA compresa se c'è. */
export function salesValueBasis(policy: FiscalPolicy): string {
  if (!policy.salesCarryVat) return 'senza IVA (regime forfettario)';
  return policy.configured ? 'IVA inclusa' : 'IVA inclusa se la applichi (regime IVA non indicato)';
}

/** Base della spesa per acquisti: prezzi d'ordine, sempre IVA esclusa (ADR 007). */
export function purchaseSpendBasis(policy: FiscalPolicy): string {
  return policy.purchaseVatDeductible
    ? 'IVA esclusa'
    : 'IVA esclusa: in forfettario l’IVA pagata ai fornitori è un costo in più, non compreso qui';
}
