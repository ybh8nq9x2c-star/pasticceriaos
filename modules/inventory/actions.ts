// =============================================================================
// modules/inventory/actions.ts
// Server Actions per inventory.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage, logSystemError, systemErrorKind } from '@/lib/errors';
import { formField, type ActionState } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';
import * as service from './service';

export async function reconcileLotsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const product = formField(form, 'product');
    const res = await service.reconcileLots({
      product, expected: formField(form, 'expected'), reason: formField(form, 'reason'),
      requestKey: formField(form, 'requestKey'),
      lots: form.getAll('batchId').map((id) => ({
        id, expected: form.get(`expected-${id}`), counted: form.get(`counted-${id}`),
      })),
      addition: form.has('lot') ? {
        lot: form.get('lot'), expiry: form.get('expiry'), quantity: form.get('quantity'),
      } : undefined,
    });
    for (const path of ['/inventory/lotti', '/inventory/batches', '/inventory',
      `/inventory/scheda/materia/${product}`, `/ingredients/${product}`, '/production']) revalidatePath(path);
    return {
      status: 'success',
      message: [
        res.replayed ? 'Conteggio già registrato.' : 'Conteggio dei lotti registrato.',
        `Giacenza invariata di ${formatQuantityFull(res.balance)} ${res.unit}.`,
        res.untracked > 0 ? `Restano ${formatQuantityFull(res.untracked)} ${res.unit} senza lotto.` : '',
      ].join(' ').trim(),
    };
  } catch (error) {
    if (systemErrorKind(error)) {
      logSystemError('reconcileLotsAction', error);
      return { status: 'error', error: 'Esito non disponibile. Riprova con gli stessi dati o ricontrolla i lotti.' };
    }
    return { status: 'error', error: getErrorMessage(error) };
  }
}

// NB: tutti i campi testuali passano da formField (null-safe): un campo
// assente nel form deve arrivare a Zod come undefined, mai come null (BUG-02).

export async function recordMovementAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.recordMovement({
      ingredientProductId: formField(formData, 'ingredientProductId'),
      movementType:        formField(formData, 'movementType'),
      requestKey:          formField(formData, 'requestKey') || undefined,
      quantityDelta:       formField(formData, 'quantityDelta'),
      unit:                formField(formData, 'unit'),
      notes:               formField(formData, 'notes'),
      referenceType:       formField(formData, 'referenceType'),
      referenceId:         formField(formData, 'referenceId'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/inventory');
  revalidatePath(`/inventory/scheda/materia/${formField(formData, 'ingredientProductId')}`);
  revalidatePath(`/ingredients/${formField(formData, 'ingredientProductId')}`);
  revalidatePath('/inventory/lotti');
  return { status: 'success', message: 'Movimento registrato.' };
}

/** Sola lettura. Un errore non equivale a un ingrediente privo di lotti. */
export async function loadStockExitLotsAction(ingredientId: string) {
  try {
    return { status: 'ready' as const, ...await service.getOpenBatches(ingredientId) };
  } catch (error) {
    if (systemErrorKind(error)) {
      logSystemError('loadStockExitLotsAction', error);
      return { status: 'error' as const, error: 'I lotti e le giacenze non sono disponibili. Riprova.' };
    }
    return { status: 'error' as const, error: getErrorMessage(error) };
  }
}

/**
 * R4 (092) — scarto o reso di una materia prima: registro e lotti nella stessa transazione.
 * Il messaggio dice da quali lotti è uscita la merce e quanta non aveva un lotto.
 */
export async function recordStockExitAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const exit = await service.recordStockExit({
      ingredientProductId: formField(formData, 'ingredientProductId'),
      kind:                formField(formData, 'movementType'),
      quantity:            formField(formData, 'quantityDelta'),
      unit:                formField(formData, 'unit'),
      batchId:             formField(formData, 'batchId') || undefined,
      notes:               formField(formData, 'notes'),
      requestKey:          formField(formData, 'requestKey') || undefined,
    });
    revalidatePath('/inventory');
    revalidatePath(`/inventory/scheda/materia/${formField(formData, 'ingredientProductId')}`);
    revalidatePath(`/ingredients/${formField(formData, 'ingredientProductId')}`);
    revalidatePath('/inventory/batches');
    revalidatePath('/inventory/lotti');
    // Per intero: uno scarto di 0,0004 kg e il saldo che lascia non si leggono «0».
    const n = (v: number) => formatQuantityFull(v);
    const lots = exit.lots.map((l) => `lotto ${l.lotNumber ?? 'senza numero'} (scad. ${l.expiryDate.split('-').reverse().join('/')}) ${n(l.quantity)} ${l.unit}`);
    return {
      status: 'success',
      message: [
        `${formField(formData, 'movementType') === 'return_to_supplier' ? 'Reso' : 'Scarto'} registrato: ${n(exit.quantity)} ${exit.unit}${exit.replayed ? ' (già registrato prima: non ripetuto)' : ''}.`,
        lots.length > 0 ? `Usciti da: ${lots.join(' · ')}.` : null,
        exit.untrackedQuantity > 0 ? `${n(exit.untrackedQuantity)} ${exit.unit} senza lotto: nel registro la quantità c'era, nei lotti no.` : null,
        `Adesso in magazzino: ${n(exit.qtyAfter)} ${exit.unit}.`,
      ].filter(Boolean).join(' '),
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function adjustStockAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const res = await service.adjustStockToCount({
      ingredientProductId: formField(formData, 'ingredientProductId'),
      countedQuantity:     formField(formData, 'countedQuantity'),
      unit:                formField(formData, 'unit'),
      expectedQuantity:    formField(formData, 'expectedQuantity') || undefined,
      requestKey:          formField(formData, 'requestKey') || undefined,
    });
    revalidatePath('/inventory');
    revalidatePath(`/inventory/scheda/materia/${formField(formData, 'ingredientProductId')}`);
    revalidatePath('/inventory/lotti');
    revalidatePath(`/ingredients/${formField(formData, 'ingredientProductId')}`);
    revalidatePath('/dashboard');
    return {
      status: 'success',
      message: `Stock allineato a ${res.newQuantity} ${res.unit}.`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function recordInitialStockAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.recordInitialStock({
      ingredientProductId: formField(formData, 'ingredientProductId'),
      quantity:            formField(formData, 'quantity'),
      unit:                formField(formData, 'unit'),
      notes:               formField(formData, 'notes'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/inventory');
  return { status: 'success', message: 'Stock iniziale registrato.' };
}

export async function recordBatchAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.recordBatch({
      ingredientProductId: formField(formData, 'ingredientProductId'),
      purchaseOrderId:     formField(formData, 'purchaseOrderId'),
      lotNumber:           formField(formData, 'lotNumber'),
      expiryDate:          formField(formData, 'expiryDate'),
      quantity:            formField(formData, 'quantity'),
      unit:                formField(formData, 'unit'),
      notes:               formField(formData, 'notes'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  const orderId = formField(formData, 'purchaseOrderId');
  if (orderId) revalidatePath(`/orders/${orderId}`);
  revalidatePath('/inventory/batches');
  revalidatePath('/dashboard');
  return { status: 'success', message: 'Lotto registrato.' };
}

export async function updateThresholdAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const id = formField(formData, 'ingredientProductId');
    await service.updateThreshold({
      ingredientProductId: id,
      minThreshold:        formField(formData, 'minThreshold'),
      expectedThreshold:   formField(formData, 'expectedThreshold'),
    });
    for (const path of [`/ingredients/${id}`, '/inventory', '/dashboard', '/dashboard/dettaglio']) {
      revalidatePath(path);
    }
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  return { status: 'success', message: 'Soglia minima aggiornata.' };
}

/** P0-3 — Invenduto/scarto prodotti finiti (dal blocco rimanenze teoriche). */
export async function recordFinishedGoodsWasteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.recordFinishedGoodsWaste({
      recipeId: formField(formData, 'recipeId'),
      quantity: formField(formData, 'quantity'),
      reason:   formField(formData, 'reason'),
      note:     formField(formData, 'note'),
      // 092: identità di questo scarto. Se la risposta si perde, riprovare non scarica due volte.
      requestKey: formField(formData, 'requestKey') || undefined,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/dashboard');
  revalidatePath('/sales');
  revalidatePath('/analytics');
  revalidatePath('/analytics');
  return { status: 'success', message: 'Invenduto registrato: rimanenza aggiornata.' };
}

/**
 * V7 — chiusura banco multi-prodotto: una conferma, esito per riga (072).
 * Le righe arrivano come JSON nel campo `lines` (form client); niente redirect:
 * il form mostra l'esito accanto a ogni riga e la riprova delle sole fallite.
 */
export type CloseCounterState =
  | { status: 'idle' }
  /** `unchanged`: certo che il banco non è cambiato (false = esito non noto, si dice di controllare). */
  | { status: 'error'; error: string; unchanged: boolean }
  | Awaited<ReturnType<typeof service.closeCounterFromForm>>;

const COUNTER_CLOSE_REJECTED =
  'Chiusura non registrata per un problema tecnico del gestionale. I conteggi restano qui: riprova tra qualche minuto e, se si ripete, avvisa chi gestisce BakeryOs.';
const COUNTER_CLOSE_UNKNOWN =
  'Il gestionale non ha dato un esito: la chiusura potrebbe non essere stata registrata. I conteggi restano qui; controlla il Banco prima di riprovare.';

export async function closeCounterAction(formData: FormData): Promise<CloseCounterState> {
  let lines: unknown;
  try {
    lines = JSON.parse(formField(formData, 'lines') || '[]');
  } catch {
    return { status: 'error', error: 'Righe della chiusura non valide.', unchanged: true };
  }
  try {
    const result = await service.closeCounterFromForm({
      lines, day: formField(formData, 'day'), confirmed: formField(formData, 'confirmed'),
    });
    if (result.status === 'confirm') return result;
    revalidatePath('/dashboard');
    revalidatePath('/banco');
    revalidatePath('/banco/chiusura');
    revalidatePath('/inventory');
    revalidatePath('/sales');
    revalidatePath('/analytics');
    return result;
  } catch (err) {
    // Il testo tecnico del database (es. «permission denied for function …») resta nel log del server.
    const kind = systemErrorKind(err);
    if (kind === null) return { status: 'error', error: getErrorMessage(err), unchanged: true };
    logSystemError('closeCounter', err);
    return kind === 'rejected'
      ? { status: 'error', error: COUNTER_CLOSE_REJECTED, unchanged: true }
      : { status: 'error', error: COUNTER_CLOSE_UNKNOWN, unchanged: false };
  }
}
