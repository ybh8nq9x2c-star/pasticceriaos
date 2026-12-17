import { intakeDate, isExpired, suggestedPack } from './ddt-checks';
import { canInitialize, canReviewInitialStock, sheetOf, type PracticeState } from './practice-state';
import type { ReceiptDetail } from './types';

export type ManualDdtAdvice = { kind: 'practice' | 'arrival'; message: string } | null;

/** Solo le pratiche con righe lette hanno un pannello in cui scegliere come registrare la merce. */
export function needsManualDdtCheck(receipt: Pick<ReceiptDetail, 'mode' | 'purchaseOrderId'> & {
  sourceDocument: Pick<NonNullable<ReceiptDetail['sourceDocument']>, 'documentType'> | null;
  lines: ReadonlyArray<Pick<ReceiptDetail['lines'][number], 'documentPosition'>>;
}): boolean {
  return receipt.mode === 'bakery' && !receipt.purchaseOrderId && receipt.sourceDocument?.documentType === 'delivery_note'
    && receipt.lines.some(l => l.documentPosition != null);
}

/** La barra conferma tutte le quantità in bozza come arrivo. Non deve scavalcare la scelta nella pratica. */
export function manualDdtAdvice(p: PracticeState, today: string): ManualDdtAdvice {
  const date = intakeDate(p);
  const old = !!date && date < today;
  const ambiguous = p.lines.some(l => {
    const sheet = sheetOf(l);
    if (!sheet || l.packSize || l.qtyPosted) return false;
    return suggestedPack(sheet.description, sheet.unit ?? sheet.unitSaid, sheet.quantity) !== null
      || (!sheet.unit && !!sheet.unitSaid && sheet.quantity !== null && !l.qtyReceived);
  });
  const expired = p.lines.some(l => isExpired(l.expiry, today));
  if (!old && !ambiguous && !expired) return null;

  // Con più lotti, una lettura parziale o righe manuali aggiuntive si può
  // comunque confermare l'arrivo riga per riga. La pratica non copre tutto.
  const supported = p.supplierId && p.document?.lines.length === p.lines.length;
  if (supported && (ambiguous ? canReviewInitialStock(p) : old && canInitialize(p))) {
    return { kind: 'practice', message: ambiguous
      ? 'Verifica nella pratica del DDT se la quantità indica confezioni o singoli pezzi.'
      : 'Scegli nella pratica del DDT se registrare la consegna o le giacenze iniziali.' };
  }
  return { kind: 'arrival', message: [
    old && 'Questo DDT riguarda una consegna precedente.',
    ambiguous && 'Controlla quanti pezzi contiene ogni confezione.',
    expired && 'Controlla le scadenze superate.',
    'La conferma somma al magazzino le quantità inserite come nuovo arrivo. Verifica di non averle già registrate.',
  ].filter(Boolean).join(' ') };
}
