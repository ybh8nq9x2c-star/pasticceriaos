// =============================================================================
// modules/documents/invoice-prices.ts — «Applica i N prezzi della fattura».
// Modulo PURO e testato (`__tests__/invoice-prices.test.ts`). ADR 007, decisione 2.
//
// Dalla 069 la verifica di una fattura NON scrive più il prezzo degli
// ingredienti: lo PROPONE, riga per riga, con il prima/dopo nell'unità del
// prodotto. L'utente applica; ogni applicazione è un evento `invoice` del
// registro prezzi con source_id = riga del documento (RPC record_ingredient_price,
// che ricontrolla fattura verificata, ingrediente, prezzo e unità).
// La conversione di unità la fa il DB; qui la stessa regola serve solo al
// prima/dopo e a non proporre ciò che il DB rifiuterebbe (P0212).
// =============================================================================

import { unitConversionFactor } from '@/lib/units';
import type { DocumentStatus, DocumentType, UnitOfMeasure } from '@/lib/database.types';

export interface InvoiceLineInput {
  id: string;
  ingredientProductId: string | null;
  description: string;
  unitPrice: number | null;
  unit: UnitOfMeasure;
}

export interface IngredientPriceHead {
  name: string;
  unit: UnitOfMeasure;
  provisional?: boolean;
  /** Prezzo corrente (proiezione), per unità del prodotto. */
  unitPrice: number | null;
}

export type InvoicePriceStatus =
  | 'apply'          // proposto: cambia (o inserisce) il prezzo
  | 'same'           // il prezzo corrente è già questo
  | 'applied'        // questa riga è già stata applicata (evento esistente)
  | 'superseded'     // un'altra riga successiva dello stesso ingrediente vale come proposta
  | 'unconvertible'  // unità della fattura non convertibile in quella del prodotto
  | 'late';          // fattura più vecchia del prezzo corrente: non lo cambia da sola (091)

export interface InvoicePriceRow {
  lineId: string;
  ingredientProductId: string;
  ingredientName: string;
  description: string;
  /** Come scritto in fattura. */
  invoicePrice: number;
  invoiceUnit: UnitOfMeasure;
  productUnit: UnitOfMeasure;
  before: number | null;
  beforeProvisional?: boolean;
  /** Prezzo che risulterà nell'unità del prodotto; null se non convertibile. */
  after: number | null;
  status: InvoicePriceStatus;
  /** Data di validità del prezzo corrente, quando la riga è `late`. */
  currentPriceDate?: string | null;
}

export interface InvoicePriceProposal {
  /** La proposta esiste solo per una fattura verificata. */
  eligible: boolean;
  rows: InvoicePriceRow[];
  /** Righe da applicare (status 'apply'). */
  toApply: number;
  /** Righe di una fattura più vecchia del prezzo corrente (status 'late'): si applicano solo su richiesta. */
  late: number;
}

/**
 * Precisione del registro prezzi: numeric(18,8). L'anteprima usa la stessa
 * scala, altrimenti €0,45/kg su un prodotto in grammi (0,00045 €/g) verrebbe
 * mostrato come 0,0005 e una variazione piccola (0,45 → 0,46 €/kg) sparirebbe.
 */
export function roundPrice(n: number): number {
  return Math.round(n * 1e8) / 1e8;
}
/** Due prezzi sono lo stesso prezzo: differenza sotto l'ultima cifra conservata, relativa alla grandezza. */
function samePrice(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-8, Math.abs(b) * 1e-6);
}

export function isPriceProposalEligible(documentType: DocumentType, status: DocumentStatus): boolean {
  return documentType === 'invoice' && status === 'matched';
}

export function proposeInvoicePrices(params: {
  documentType: DocumentType;
  documentStatus: DocumentStatus;
  lines: ReadonlyArray<InvoiceLineInput>;
  ingredients: ReadonlyMap<string, IngredientPriceHead>;
  /** Righe del documento già applicate (eventi `invoice` esistenti). */
  appliedLineIds: ReadonlySet<string>;
  /** Data della fattura (AAAA-MM-GG). Con `headDates` attiva la regola delle fatture tardive. */
  documentDate?: string | null;
  /** Data di validità del prezzo corrente per ingrediente (ingredient_price_head_dates). */
  headDates?: ReadonlyMap<string, string>;
}): InvoicePriceProposal {
  if (!isPriceProposalEligible(params.documentType, params.documentStatus)) {
    return { eligible: false, rows: [], toApply: 0, late: 0 };
  }

  const candidates = params.lines.filter(
    (l): l is InvoiceLineInput & { ingredientProductId: string; unitPrice: number } =>
      l.ingredientProductId !== null && l.unitPrice !== null && params.ingredients.has(l.ingredientProductId),
  );
  // Più righe dello stesso ingrediente: vale l'ULTIMA in ordine di documento.
  const lastLineFor = new Map<string, string>();
  for (const l of candidates) lastLineFor.set(l.ingredientProductId, l.id);

  const rows: InvoicePriceRow[] = candidates.map((l) => {
    const ing = params.ingredients.get(l.ingredientProductId)!;
    const f = unitConversionFactor(l.unit, ing.unit);
    const after = f === null || f === 0 ? null : roundPrice(l.unitPrice / f);
    const head = params.headDates?.get(l.ingredientProductId) ?? null;
    let status: InvoicePriceStatus;
    if (params.appliedLineIds.has(l.id)) status = 'applied';
    else if (after === null) status = 'unconvertible';
    else if (lastLineFor.get(l.ingredientProductId) !== l.id) status = 'superseded';
    // Anche a importo invariato, confermare una fattura sostituisce la fonte provvisoria.
    else if (!ing.provisional && ing.unitPrice !== null && samePrice(ing.unitPrice, after)) status = 'same';
    // Fattura tardiva: il prezzo corrente vale da una data successiva a quella della fattura.
    else if (params.documentDate && head && params.documentDate < head) status = 'late';
    else status = 'apply';
    return {
      lineId: l.id,
      ingredientProductId: l.ingredientProductId,
      ingredientName: ing.name,
      description: l.description,
      invoicePrice: l.unitPrice,
      invoiceUnit: l.unit,
      productUnit: ing.unit,
      before: ing.unitPrice,
      ...(ing.provisional && { beforeProvisional: true }),
      after,
      status,
      currentPriceDate: status === 'late' ? head : null,
    };
  });

  return {
    eligible: true, rows,
    toApply: rows.filter((r) => r.status === 'apply').length,
    late: rows.filter((r) => r.status === 'late').length,
  };
}

export function applyPricesLabel(n: number): string {
  return n === 1 ? 'Applica il prezzo della fattura' : `Applica i ${n} prezzi della fattura`;
}
