// =============================================================================
// modules/ordering/actions.ts
// Server Actions per purchase orders.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';
import {
  summarizeBulkSend,
  type BulkSendItemOutcome,
  type BulkSendItemResult,
  type BulkSendResult,
} from './bulk-send';
import { dispatchState } from './status-display';

export type { BulkSendItemOutcome, BulkSendItemResult, BulkSendResult } from './bulk-send';

export async function createOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let orderId: string;
  try {
    const rawItems = formData.get('lineItems');
    const lineItems = rawItems ? JSON.parse(rawItems as string) : [];

    const order = await service.createOrder({
      supplierId:   formData.get('supplierId'),
      orderDate:    formData.get('orderDate'),
      expectedDate: formData.get('expectedDate'),
      notes:        formData.get('notes'),
      lineItems,
    });
    orderId = order.id;
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  // Il task NON si spezza: la bozza appena creata porta al SUO dettaglio, dove
  // c'è la CTA "Invia ordine". Mai rimbalzare sulla lista.
  revalidatePath('/orders');
  redirect(`/orders/${orderId}?flash=${encodeURIComponent('Bozza creata — ora invia l\'ordine')}`);
}

// Esito channel-aware: le bozze verso fornitori connessi NON si inviano via
// email — si convertono in ordini condivisi. Dirlo QUI, alla creazione, evita
// di scoprirlo davanti a un invio bloccato.
function convertNote(connectedDrafts: number): string {
  if (connectedDrafts === 0) return '';
  return connectedDrafts === 1
    ? ' 1 è verso un fornitore connesso: aprila e usa “Crea ordine condiviso”.'
    : ` ${connectedDrafts} sono verso fornitori connessi: aprile e usa “Crea ordine condiviso”.`;
}

/** A1: genera bozze d'ordine reali, una per fornitore, dalle shortage del piano. */
export async function createDraftsFromShortageAction(planId: string): Promise<ActionState> {
  try {
    const result = await service.createDraftOrdersFromShortage(planId);
    revalidatePath('/orders');
    revalidatePath(`/production/${planId}`);

    const created = result.createdOrderIds.length;
    const skipped = result.skippedIngredients.length;

    // BUG-05: zero bozze NON è un successo. Messaggio actionable, mai "✓ 0".
    if (created === 0) {
      return {
        status: 'error',
        error:
          skipped > 0
            ? `Nessuna bozza creata: ${skipped} ingredient${skipped === 1 ? 'e è' : 'i sono'} senza fornitore ` +
              `(${result.skippedIngredients.join(', ')}). Assegna un fornitore dalla scheda di ogni ingrediente e riprova.`
            : 'Nessuna bozza creata: il piano non ha shortage da riordinare.',
      };
    }

    const skippedNote =
      skipped > 0
        ? ` Attenzione: ${skipped} ingredienti senza fornitore esclusi (${result.skippedIngredients.join(', ')}).`
        : '';
    return {
      status: 'success',
      message: `${created} bozz${created === 1 ? 'a' : 'e'} ordine create.${skippedNote}${convertNote(result.connectedDrafts)}`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** P1-A — bozze per fornitore dalle scorte sotto soglia (dal magazzino). */
export async function createDraftsFromLowStockAction(): Promise<ActionState> {
  try {
    const result = await service.createDraftOrdersFromLowStock();
    revalidatePath('/orders');
    revalidatePath('/inventory');

    const created = result.createdOrderIds.length;
    const skipped = result.skippedIngredients.length;

    if (created === 0) {
      return {
        status: 'error',
        error:
          skipped > 0
            ? `Nessuna bozza creata: ${skipped} ingredient${skipped === 1 ? 'e è' : 'i sono'} senza fornitore ` +
              `(${result.skippedIngredients.join(', ')}). Assegna un fornitore e riprova.`
            : 'Nessuna bozza creata: le scorte sotto soglia sono già coperte.',
      };
    }

    const skippedNote =
      skipped > 0
        ? ` Attenzione: ${skipped} ingredienti senza fornitore esclusi (${result.skippedIngredients.join(', ')}).`
        : '';
    return {
      status: 'success',
      message: `${created} bozz${created === 1 ? 'a' : 'e'} ordine create, una per fornitore.${skippedNote}${convertNote(result.connectedDrafts)}`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function updateOrderAction(
  id: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const rawItems = formData.get('lineItems');
    const lineItems = rawItems ? JSON.parse(rawItems as string) : undefined;

    await service.updateOrder(id, {
      supplierId:   formData.get('supplierId'),
      orderDate:    formData.get('orderDate'),
      expectedDate: formData.get('expectedDate'),
      notes:        formData.get('notes'),
      ...(lineItems !== undefined ? { lineItems } : {}),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/orders');
  revalidatePath(`/orders/${id}`);
  return { status: 'success', message: 'Ordine aggiornato.' };
}

export async function changeOrderStatusAction(
  id: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.changeOrderStatus(id, {
      status: formData.get('status'),
      notes:  formData.get('notes') ?? undefined,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/orders');
  revalidatePath(`/orders/${id}`);
  return { status: 'success', message: 'Stato ordine aggiornato.' };
}

// ---------------------------------------------------------------------------
// Invio massivo bozze (P1) — MAI un invio cieco: il chiamante conferma prima,
// noi eseguiamo ordine-per-ordine e riportiamo l'esito ONESTO di ciascuno.
// "delivered" = davvero recapitato; "pending"/"failed"/"manual" = l'ordine è
// salvato come inviato ma l'email non è attestata (esiti distinti, stesso
// lessico del badge); "error" = non è stato nemmeno elaborato
// (resta bozza). Il riepilogo (mai gonfiato) è calcolato da summarizeBulkSend.
// ---------------------------------------------------------------------------

export async function sendOrdersBulkAction(orderIds: string[]): Promise<BulkSendResult> {
  const results: BulkSendItemResult[] = [];

  for (const id of orderIds) {
    try {
      const order = await service.changeOrderStatus(id, { status: 'sent' });
      // dispatch_outcome rende onesto l'esito: solo 'delivered' è un invio vero.
      const outcome: BulkSendItemOutcome = dispatchState(order.dispatchOutcome);
      results.push({ orderId: id, outcome });
    } catch (err) {
      results.push({ orderId: id, outcome: 'error', error: getErrorMessage(err) });
    }
  }

  revalidatePath('/orders');

  return { results, ...summarizeBulkSend(results) };
}

/** ADR 004 — «Riprova invio» dal dettaglio di un ordine con invio fallito. */
export async function retryOrderDispatchAction(id: string): Promise<ActionState> {
  let msg: string;
  try {
    const { order, resent } = await service.retryOrderDispatch(id);
    if (!resent) {
      msg = 'Un invio è già in corso: attendi l\'esito prima di riprovare.';
    } else if (order.dispatchOutcome === 'delivered') {
      msg = 'Email inviata: il nuovo tentativo è arrivato al fornitore.';
    } else if (order.dispatchOutcome === 'failed') {
      revalidatePath(`/orders/${id}`);
      return { status: 'error', error: 'Anche il nuovo invio non è riuscito. L\'ordine resta salvato: invialo tu al fornitore.' };
    } else {
      msg = 'Ordine salvato · invio da verificare: ricarica tra qualche minuto.';
    }
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/orders');
  revalidatePath(`/orders/${id}`);
  revalidatePath('/dashboard');
  return { status: 'success', message: msg };
}

export async function cancelOrderAction(
  id: string,
  notes?: string,
): Promise<ActionState> {
  try {
    await service.cancelOrder(id, notes);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/orders');
  revalidatePath(`/orders/${id}`);
  return { status: 'success', message: 'Ordine cancellato.' };
}
