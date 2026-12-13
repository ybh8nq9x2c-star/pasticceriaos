// =============================================================================
// modules/goods-receipts/actions.ts
// Server Actions thin: FormData (null-safe via formField) → service → revalidate.
// Le stesse action servono entrambe le UI (bakery e supplier): i path da
// rinfrescare/redirigere dipendono dal mode del receipt.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage, DatabaseError } from '@/lib/errors';
import { parseUnitMismatch, unitMismatchText, stripRpcPrefix } from './receipt-errors';
import { formField, type ActionState } from '@/lib/utils';
import * as service from './service';
import * as documentReceiving from './document-receiving';
import type { ReceiptMode } from './types';

function basePath(mode: ReceiptMode): string {
  return mode === 'supplier' ? '/supplier/receipts' : '/receipts';
}

function revalidateReceipt(mode: ReceiptMode, receiptId?: string): void {
  const base = basePath(mode);
  revalidatePath(base);
  if (receiptId) revalidatePath(`${base}/${receiptId}`);
  // il completamento muove lo stock: rinfresca le superfici magazzino
  revalidatePath('/inventory');
  revalidatePath('/inventory/movements');
  revalidatePath('/inventory/batches');
  revalidatePath('/dashboard');
  revalidatePath('/orders');
}

export async function createReceiptAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  let receiptId: string;
  try {
    receiptId = await service.createReceipt({
      mode,
      supplierId: formField(formData, 'supplierId'),
      purchaseOrderId: formField(formData, 'purchaseOrderId'),
      ddtNumber: formField(formData, 'ddtNumber'),
      ddtDate: formField(formData, 'ddtDate'),
      notes: formField(formData, 'notes'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, receiptId);
  redirect(`${basePath(mode)}/${receiptId}`);
}

/**
 * Un tap dall'ordine al ricevimento: crea (o RIUSA, idempotente per ordine) il
 * ricevimento atteso con righe/fornitore precompilati e atterra sul dettaglio
 * con lo scanner attivo — niente form intermedio. Se l'ordine non è ricevibile,
 * ripiega su /receipts/new?order=… dove i messaggi onesti spiegano il perché.
 */
export async function openReceiptForOrderAction(orderId: string): Promise<void> {
  let receiptId: string;
  try {
    receiptId = await service.createReceipt({ mode: 'bakery', purchaseOrderId: orderId });
  } catch {
    redirect(`/receipts/new?order=${orderId}`);
  }
  revalidateReceipt('bakery', receiptId);
  redirect(`/receipts/${receiptId}`);
}

export async function importDdtAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const file = formData.get('file');
  let receiptId: string;
  let summary: string;
  try {
    if (!(file instanceof File) || file.size === 0) {
      return { status: 'error', error: 'Seleziona il PDF del DDT da importare.' };
    }
    const result = await service.importDdt(
      { mode, supplierId: formField(formData, 'supplierId') },
      file,
    );
    receiptId = result.receiptId;
    summary = result.duplicate
      ? `gia=${result.duplicate.reason}${result.duplicate.linesAdded ? '&righe=1' : ''}`
      : `acquired=pdf&read=${result.parsed.lines.length}`;
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, receiptId);
  redirect(`${basePath(mode)}/${receiptId}?${summary}`);
}

/**
 * V2 — capture-first: «Scatta DDT» (foto) o «Carica PDF» sulla stessa bozza,
 * libera o dell'ordine indicato. Atterra sul dettaglio con la ricevuta di
 * acquisizione; l'esito di archiviazione si legge dal documento (non dall'URL).
 */
export async function acquireDocumentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const kind = formField(formData, 'kind') === 'pdf' ? 'pdf' : 'photo';
  const file = formData.get('file');
  let target: string;
  try {
    if (!(file instanceof File) || file.size === 0) {
      return {
        status: 'error',
        error: kind === 'pdf' ? 'Scegli il PDF del DDT.' : 'Scatta o scegli la foto del DDT.',
      };
    }
    const result = await service.acquireDocument(
      {
        mode,
        kind,
        supplierId: formField(formData, 'supplierId'),
        purchaseOrderId: formField(formData, 'purchaseOrderId'),
      },
      file,
    );
    // 091 — DDT già acquisito: si atterra sul ricevimento di allora, con l'avviso (nessuna nuova bozza).
    const params = result.duplicate
      ? new URLSearchParams({ gia: result.duplicate.reason, ...(result.duplicate.linesAdded ? { righe: '1' } : {}) })
      : new URLSearchParams({ acquired: result.kind });
    if (!result.duplicate && result.linesRead !== null) params.set('read', String(result.linesRead));
    target = `${basePath(mode)}/${result.receiptId}?${params.toString()}`;
    revalidateReceipt(mode, result.receiptId);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  redirect(target);
}

/** V2 — «Riallega il file» / «Allega foto del DDT» su un ricevimento esistente. */
export async function attachReceiptDocumentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const receiptId = formField(formData, 'receiptId') ?? '';
  const file = formData.get('file');
  try {
    if (!(file instanceof File) || file.size === 0) {
      return { status: 'error', error: 'Scatta o scegli il file del DDT.' };
    }
    await service.attachReceiptDocument({ receiptId }, file);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, receiptId);
  revalidatePath('/documents');
  return { status: 'success', message: 'Documento archiviato e collegato al ricevimento.' };
}

/** V2 — «Tutta la riga»: l'atteso della riga va in bozza (nessun movimento). */
export async function fillWholeLineAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  try {
    await service.fillWholeLine({ lineId: formField(formData, 'lineId') });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, formField(formData, 'receiptId'));
  return { status: 'success', message: 'Tutta la riga in bozza.' };
}

/** V2 — «Segna tutto arrivato»: riempie la bozza, NON contabilizza. */
export async function fillAllExpectedAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const receiptId = formField(formData, 'receiptId') ?? '';
  try {
    const n = await service.fillAllExpected(receiptId);
    revalidateReceipt(mode, receiptId);
    return {
      status: 'success',
      message: `${n} rig${n === 1 ? 'a' : 'he'} in bozza come attese. Controlla e conferma per aggiornare il magazzino.`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** 4C — «Le altre righe arrivate come sul DDT»: riempie la bozza dal documento, NON contabilizza. */
export async function fillAsDocumentedAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const receiptId = formField(formData, 'receiptId') ?? '';
  try {
    const n = await service.fillAsDocumented(receiptId);
    revalidateReceipt(mode, receiptId);
    return {
      status: 'success',
      message: n === 0
        ? 'Nessuna riga da segnare come sul DDT: restano le differenze da controllare.'
        : `${n} rig${n === 1 ? 'a' : 'he'} in bozza come sul DDT. Il magazzino cambia solo con «Conferma e aggiorna magazzino».`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function registerScanAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState & { outcome?: service.ScanOutcome }> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  try {
    const outcome = await service.registerScan({
      receiptId: formField(formData, 'receiptId'),
      code: formField(formData, 'code'),
      qty: formField(formData, 'qty') || '1',
      lotNumber: formField(formData, 'lotNumber'),
      expiryDate: formField(formData, 'expiryDate'),
      gs1Raw: formField(formData, 'gs1Raw'),
      scanKey: formField(formData, 'scanKey'),
    });
    revalidateReceipt(mode, formField(formData, 'receiptId'));
    return {
      status: 'success',
      message:
        outcome.replayed
          ? 'Questa scansione era già registrata: non l\'ho contata due volte.'
          : outcome.status !== 'matched'
          ? 'Codice non riconosciuto: associa il prodotto dalla riga creata.'
          : outcome.link === 'new_lot_same_line'
            ? `${outcome.productName}: nuovo lotto per la stessa consegna${outcome.lotNumber ? ` (${outcome.lotNumber})` : ' · lotto mancante'}. Aggiunto alla stessa riga d'ordine, in bozza.`
            : outcome.link === 'attach_to_expected'
              ? `${outcome.productName}: lotto ${outcome.lotNumber} sulla riga attesa, in bozza.`
              : `${outcome.productName}: aggiunto in bozza.`,
      outcome,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function addManualLineAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  try {
    await service.addManualLine({
      receiptId: formField(formData, 'receiptId'),
      productId: formField(formData, 'productId'),
      rawProductName: formField(formData, 'rawProductName'),
      barcode: formField(formData, 'barcode'),
      sku: formField(formData, 'sku'),
      qtyExpected: formField(formData, 'qtyExpected'),
      qtyReceived: formField(formData, 'qtyReceived') || '0',
      unit: formField(formData, 'unit'),
      lotNumber: formField(formData, 'lotNumber'),
      expiryDate: formField(formData, 'expiryDate'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, formField(formData, 'receiptId'));
  return { status: 'success', message: 'Riga aggiunta.' };
}

export async function updateLineAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  try {
    await service.updateLine({
      lineId: formField(formData, 'lineId'),
      qtyReceived: formField(formData, 'qtyReceived'),
      qtyArrived: formField(formData, 'qtyArrived'),
      seenPosted: formField(formData, 'seenPosted'),
      lotNumber: formField(formData, 'lotNumber'),
      expiryDate: formField(formData, 'expiryDate'),
      discrepancyReason: formField(formData, 'discrepancyReason'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, formField(formData, 'receiptId'));
  return { status: 'success', message: 'Riga aggiornata.' };
}

export async function resolveLineProductAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  try {
    await service.resolveLineProduct({
      lineId: formField(formData, 'lineId'),
      productId: formField(formData, 'productId'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, formField(formData, 'receiptId'));
  return { status: 'success', message: 'Prodotto associato.' };
}

export async function createProductFromLineAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  try {
    await service.createProductFromLine({
      lineId: formField(formData, 'lineId'),
      name: formField(formData, 'name'),
      unit: formField(formData, 'unit'),
      barcode: formField(formData, 'barcode'),
      sku: formField(formData, 'sku'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, formField(formData, 'receiptId'));
  return { status: 'success', message: 'Prodotto creato e associato.' };
}

/**
 * U1.4: errore del completamento reso in linguaggio utente. Per P0212 (unità
 * incompatibile) restituisce anche la riga da correggere in fieldErrors.line,
 * così la barra può portare l'operatore sulla riga.
 */
function completeErrorState(err: unknown): ActionState {
  if (err instanceof service.ReceiptRepeatError) {
    return { status: 'error', error: err.message, fieldErrors: { repeatReview: [err.review] } };
  }
  const raw = getErrorMessage(err);
  const pgCode = err instanceof DatabaseError ? err.pgCode : undefined;
  if (pgCode === 'P0296') {
    return { status: 'error', error: raw, fieldErrors: { reviewLines: ['required'] } };
  }
  if (pgCode === 'P0212') {
    const m = parseUnitMismatch(raw);
    if (m) return { status: 'error', error: unitMismatchText(m), fieldErrors: { line: [m.rawName] } };
  }
  return { status: 'error', error: stripRpcPrefix(raw) };
}

export async function completeReceiptAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const receiptId = formField(formData, 'receiptId') ?? '';
  try {
    const status = await service.completeReceipt(receiptId, formField(formData, 'repeatReview') || undefined);
    revalidateReceipt(mode, receiptId);
    return {
      status: 'success',
      message:
        status === 'completed'
          ? 'Ricevimento completato: magazzino aggiornato.'
          : status === 'partial'
            ? 'Carico parziale registrato: restano righe da ricevere.'
            : 'Carico registrato con discrepanze: rivedi le righe segnalate.',
    };
  } catch (err) {
    return completeErrorState(err);
  }
}

/** "Ricevuto tutto" 1-tap: riempie ricevuto=atteso sulle righe matchate e completa. */
export async function receiveAllAndCompleteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const receiptId = formField(formData, 'receiptId') ?? '';
  try {
    const status = await service.receiveAllAndComplete(receiptId, formField(formData, 'repeatReview') || undefined);
    revalidateReceipt(mode, receiptId);
    return {
      status: 'success',
      message:
        status === 'completed'
          ? 'Ricevuto tutto: magazzino aggiornato.'
          : 'Carico registrato: alcune righe restano da associare a un prodotto.',
    };
  } catch (err) {
    return completeErrorState(err);
  }
}

/**
 * SPRINT 1 MOBILE — "Ricevuto" 1-tap dalla lista ordini: ricezione totale (o del
 * residuo) via engine. Argomento semplice (niente FormData): chiamata da sheet.
 */
export async function receiveOrderInFullAction(orderId: string, review?: string): Promise<ActionState> {
  try {
    const status = await service.receiveOrderInFull(orderId, review);
    revalidateReceipt('bakery');
    return {
      status: 'success',
      message:
        status === 'completed'
          ? 'Ordine ricevuto: magazzino aggiornato.'
          : 'Carico registrato: controlla il ricevimento per le righe rimaste aperte.',
    };
  } catch (err) {
    return completeErrorState(err);
  }
}

export async function cancelReceiptAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const mode = (formField(formData, 'mode') === 'supplier' ? 'supplier' : 'bakery') as ReceiptMode;
  const receiptId = formField(formData, 'receiptId') ?? '';
  try {
    await service.cancelReceipt(receiptId);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt(mode, receiptId);
  redirect(basePath(mode));
}

// ── 100 · Pratica del DDT da una foto: il fornitore si aggiunge o si collega dall'app ──
/**
 * «Aggiungi fornitore» dalla pratica: crea il fornitore (owner e baker, ADR 016) e lo collega alla pratica
 * sotto lock; poi si torna alla pratica, dove la chat e l'app riprendono dalla riga in corso.
 */
export async function addPracticeSupplierAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const receiptId = formField(formData, 'receiptId') ?? '';
  try {
    await documentReceiving.addPracticeSupplier({
      receiptId, name: formField(formData, 'name'), email: formField(formData, 'email'),
      phone: formField(formData, 'phone') ?? '', notes: formField(formData, 'notes') ?? '',
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/suppliers');
  revalidateReceipt('bakery', receiptId);
  redirect(`/receipts/${receiptId}?fornitore=aggiunto#pratica`);
}

/** «Collega a un fornitore esistente»: chi arriva secondo con un altro fornitore trova la pratica già collegata. */
export async function linkPracticeSupplierAction(receiptId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await documentReceiving.setReceiptSupplier(receiptId, formField(formData, 'supplierId') ?? '');
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidateReceipt('bakery', receiptId);
  return { status: 'success', message: 'Pratica collegata al fornitore.' };
}
