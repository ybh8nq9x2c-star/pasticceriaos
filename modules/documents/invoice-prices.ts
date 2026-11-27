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
  /** Prezzo corrente (proiezione), per unità del prodotto. */
  unitPrice: number | null;
}

export type InvoicePriceStatus =
  | 'apply'          // proposto: cambia (o inserisce) il prezzo
  | 'same'           // il prezzo corrente è già questo
  | 'applied'        // questa riga è già stata applicata (evento esistente)
  | 'superseded'     // un'altra riga successiva dello stesso ingrediente vale come proposta
  | 'unconvertible'; // unità della fattura non convertibile in quella del prodotto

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
  /** Prezzo che risulterà nell'unità del prodotto; null se non convertibile. */
  after: number | null;
  status: InvoicePriceStatus;
}

export interface InvoicePriceProposal {
  /** La proposta esiste solo per una fattura verificata. */
  eligible: boolean;
  rows: InvoicePriceRow[];
  /** Righe da applicare (status 'apply'). */
  toApply: number;
}

const EPS = 0.00005;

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
}): InvoicePriceProposal {
  if (!isPriceProposalEligible(params.documentType, params.documentStatus)) {
    return { eligible: false, rows: [], toApply: 0 };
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
    const after = f === null || f === 0 ? null : Math.round((l.unitPrice / f) * 10000) / 10000;
    let status: InvoicePriceStatus;
    if (params.appliedLineIds.has(l.id)) status = 'applied';
    else if (after === null) status = 'unconvertible';
    else if (lastLineFor.get(l.ingredientProductId) !== l.id) status = 'superseded';
    else if (ing.unitPrice !== null && Math.abs(ing.unitPrice - after) <= EPS) status = 'same';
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
      after,
      status,
    };
  });

  return { eligible: true, rows, toApply: rows.filter((r) => r.status === 'apply').length };
}

export function applyPricesLabel(n: number): string {
  return n === 1 ? 'Applica il prezzo della fattura' : `Applica i ${n} prezzi della fattura`;
}
