// =============================================================================
// modules/goods-receipts/document-line.ts — ciò che una riga di ricevimento
// dice del DOCUMENTO da cui viene (094). PURO: lo usano la pagina del
// ricevimento e le prove. Stessi fatti del riepilogo in chat, stesse parole:
//   • che cosa riporta il documento (quantità e unità com'erano scritte);
//   • da dove viene la quantità ricevuta (come da DDT / detta da chi ha ricevuto);
//   • perché una riga è rimasta aperta;
//   • se la riga non ha ancora un ingrediente («Da collegare»).
// Il documento dimostra ciò che riporta; ciò che è arrivato lo dichiara chi riceve.
// =============================================================================
import type { ReceiptLineView } from './types';

type Line = Pick<ReceiptLineView, 'productId' | 'qtyDocumented' | 'documentUnit' | 'openReason' | 'receivedBasis' | 'qtyReceived' | 'qtyPosted'>;

export interface DocumentLineFacts {
  /** «Sul DDT: 40 KG», se il documento riporta una quantità. */
  documented: string | null;
  /** Provenienza della quantità ricevuta, se ce n'è una. */
  basis: string | null;
  /** Motivo per cui la riga è rimasta aperta. */
  open: string | null;
  /** La riga non ha un ingrediente: non può essere caricata finché non si collega. */
  unlinked: boolean;
}

const number = (value: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 4 }).format(value);

export const BASIS_LABELS: Record<NonNullable<ReceiptLineView['receivedBasis']>, string> = {
  as_document: 'ricevuto come da DDT',
  stated: 'quantità dichiarata da chi ha ricevuto',
};

export function documentLineFacts(line: Line, invoice = false): DocumentLineFacts {
  const received = Math.max(line.qtyReceived, line.qtyPosted) > 0;
  return {
    documented: line.qtyDocumented !== null ? `${invoice ? 'In fattura' : 'Sul DDT:'} ${number(line.qtyDocumented)}${line.documentUnit ? ` ${line.documentUnit}` : ''}` : null,
    basis: received && line.receivedBasis ? invoice && line.receivedBasis === 'as_document' ? 'ricevuto come da fattura' : BASIS_LABELS[line.receivedBasis] : null,
    open: line.openReason?.trim() || null,
    unlinked: line.productId === null,
  };
}
