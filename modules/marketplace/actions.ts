// =============================================================================
// modules/marketplace/actions.ts
// Server actions: FormData -> service -> ActionState / redirect.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage } from '@/lib/errors';
import type { SharedReceiptOrder } from './receiving';
import { formField, type ActionState } from '@/lib/utils';
import { formatUnitPrice } from '@/lib/price-format';
import * as service from './service';
import { CatalogPriceConflictError, OrderPricesChangedError, OrderStatusMovedError } from './errors';
import { ORDER_STATUS_LABELS } from './types';

const UUID_RE = /^[0-9a-f-]{36}$/i;

export async function generateKeyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const { plaintext } = await service.generateSupplierKey({ label: formData.get('label') });
    revalidatePath('/supplier/keys');
    // plaintext is shown ONCE here; it is never stored or retrievable again.
    return { status: 'success', message: plaintext };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function revokeKeyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await service.revokeSupplierKey({ keyId: formData.get('keyId') });
    revalidatePath('/supplier/keys');
    return { status: 'success', message: 'Chiave revocata.' };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function connectSupplierAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await service.connectSupplier({ key: formData.get('key') });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/marketplace/suppliers');
  return { status: 'success', message: 'Fornitore collegato.' };
}

export async function revokeConnectionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await service.revokeConnection({ connectionId: formData.get('connectionId') });
    revalidatePath('/marketplace/suppliers');
    revalidatePath('/supplier/customers');
    return { status: 'success', message: 'Connessione revocata.' };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function upsertCatalogItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = formField(formData, 'id') || undefined;
    // formField: null-safe (campo assente → undefined, mai null). Vedi BUG-01.
    await service.upsertCatalogItem({
      name: formField(formData, 'name'), sku: formField(formData, 'sku'),
      unit: formField(formData, 'unit'), unitPrice: formField(formData, 'unitPrice'),
    }, id);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/supplier/catalog');
  redirect('/supplier/catalog');
}

export async function deactivateCatalogItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await service.deactivateCatalogItem(formData.get('id') as string);
    revalidatePath('/supplier/catalog');
    return { status: 'success', message: 'Prodotto nascosto ai clienti.' };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** UX-26: rende di nuovo visibile ai clienti un articolo nascosto. */
export async function reactivateCatalogItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await service.setCatalogItemVisibility(formData.get('id') as string, true);
    revalidatePath('/supplier/catalog');
    return { status: 'success', message: 'Prodotto di nuovo visibile ai clienti.' };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** Esito del cambio prezzo: oltre al messaggio, il prezzo in vigore (anche quando un collega l'ha cambiato). */
export type CatalogPriceActionState =
  | { status: 'idle' }
  | { status: 'success'; message: string; unitPrice: number | null; unchanged: boolean }
  | { status: 'error'; error: string; currentPrice?: number | null };

/** Fornitore: cambia SOLO il prezzo di un articolo esistente. Nessun redirect: la pagina resta dov'è. */
export async function updateCatalogPriceAction(_prev: CatalogPriceActionState, formData: FormData): Promise<CatalogPriceActionState> {
  try {
    const r = await service.updateCatalogItemPrice({
      id: formField(formData, 'id'),
      unitPrice: formField(formData, 'unitPrice'),
      seenPrice: formField(formData, 'seenPrice'),
    });
    revalidatePath('/supplier/catalog');
    const inForce = r.unitPrice === null ? 'nessun prezzo indicato' : formatUnitPrice(r.unitPrice, r.unit);
    return {
      status: 'success',
      unitPrice: r.unitPrice,
      unchanged: r.unchanged,
      message: r.unchanged
        ? `${r.name}: il prezzo era già questo. In vigore: ${inForce}.`
        : `${r.name}: in vigore ${inForce}. Vale per i nuovi ordini; quelli già inviati restano al prezzo di prima.`,
    };
  } catch (err) {
    if (err instanceof CatalogPriceConflictError) {
      revalidatePath('/supplier/catalog');
      return { status: 'error', error: err.message, currentPrice: err.currentPrice };
    }
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** Customer places an order (create draft + submit). `lines` is JSON. */
export async function placeOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let orderId: string;
  try {
    const rawLines = formData.get('lines');
    const lines = rawLines ? JSON.parse(rawLines as string) : [];
    orderId = await service.placeOrder({
      connectionId: formData.get('connectionId'),
      notes: formData.get('notes'),
      idempotencyKey: formData.get('idempotencyKey'),
      lines,
    });
  } catch (err) {
    if (err instanceof OrderPricesChangedError) {
      return { status: 'error', error: err.message, code: 'prices_changed' };
    }
    return { status: 'error', error: getErrorMessage(err) };
  }

  // Conversione bozza → ordine condiviso: la bozza PO email d'origine viene
  // ANNULLATA (con nota tracciabile) solo DOPO il place riuscito. L'ordine
  // condiviso resta valido anche se l'annullo fallisce (es. bozza inviata nel
  // frattempo), ma l'errore NON si ignora più (D12, 086): fino alla 086 falliva
  // sempre sul vincolo sent_at e la bozza restava aperta in silenzio. Ora si
  // registra e il dettaglio lo dice, con il link alla bozza da chiudere a mano.
  const fromDraftId = formData.get('fromDraftId');
  let draftLeftOpen: string | null = null;
  if (typeof fromDraftId === 'string' && fromDraftId) {
    try {
      const { cancelOrder } = await import('@/modules/ordering/service');
      await cancelOrder(fromDraftId, `Convertita in ordine condiviso ${orderId.slice(0, 8)}.`);
    } catch (err) {
      console.error('[marketplace] bozza d\'origine non annullata dopo la conversione', {
        draftId: fromDraftId, orderId, error: getErrorMessage(err),
      });
      if (UUID_RE.test(fromDraftId)) draftLeftOpen = fromDraftId;
    }
    revalidatePath('/orders');
    revalidatePath(`/orders/${fromDraftId}`);
  }

  revalidatePath('/marketplace/orders');
  // V5: ?inviato=<connessione> → il dettaglio chiude la bozza del carrello su
  // questo dispositivo (solo dopo l'esito positivo).
  // D12: ?bozza=<id> → il dettaglio avvisa che la bozza d'origine è rimasta aperta.
  const conn = formData.get('connectionId');
  const query = new URLSearchParams();
  if (typeof conn === 'string' && UUID_RE.test(conn)) query.set('inviato', conn);
  if (draftLeftOpen) query.set('bozza', draftLeftOpen);
  const qs = query.toString();
  redirect(`/marketplace/orders/${orderId}${qs ? `?${qs}` : ''}`);
}

export type SharedReceiptState =
  | { status: 'idle' }
  | { status: 'review'; order: SharedReceiptOrder; links: Record<string, string> }
  | { status: 'linked'; receiptId: string }
  | { status: 'error'; error: string };

/** Prepara o riprende la bozza. Un carico già registrato si collega senza aprire un altro ricevimento. */
export async function prepareSharedReceiptAction(
  _prev: SharedReceiptState,
  formData: FormData,
): Promise<SharedReceiptState> {
  const orderId = formField(formData, 'orderId') ?? '';
  const intent = formField(formData, 'intent');
  const fields = (prefix: string): Record<string, string> => Object.fromEntries(
    [...formData.entries()].flatMap(([key, value]) =>
      key.startsWith(prefix) && typeof value === 'string' ? [[key.slice(prefix.length), value] as const] : []),
  );
  const links = fields('product:');
  let receiptId: string;
  try {
    const { prepareSharedReceipt, sharedReceiptOrder } = await import('./receiving');
    if (intent === 'review') {
      return { status: 'review', order: await sharedReceiptOrder(orderId, links), links };
    }
    const choice = formField(formData, 'choice');
    const linkReceiptId = intent === 'choose' && choice !== 'distinct' ? choice : undefined;
    if (intent !== 'open' && (intent !== 'choose' || !choice)) {
      return { status: 'error', error: 'Scegli come gestire il carico già registrato.' };
    }
    const versions = fields('version:');
    const purchaseOrderId = await prepareSharedReceipt(orderId, links, {
      linkReceiptId,
      distinctReceiptIds: intent === 'choose' && choice === 'distinct' ? Object.keys(versions) : undefined,
      versions,
    });
    revalidatePath(`/marketplace/orders/${orderId}`);
    revalidatePath('/marketplace/orders');
    revalidatePath(`/orders/${purchaseOrderId}`);
    revalidatePath('/orders');
    revalidatePath('/dashboard');
    revalidatePath('/receipts/new');
    revalidatePath('/receipts');
    if (linkReceiptId) {
      revalidatePath(`/receipts/${linkReceiptId}`);
      return { status: 'linked', receiptId: linkReceiptId };
    }
    const { createReceipt } = await import('@/modules/goods-receipts/service');
    receiptId = await createReceipt({ mode: 'bakery', purchaseOrderId });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  redirect(`/receipts/${receiptId}`);
}

/** Either side advances the order; the trigger + service enforce who may do what. */
export async function changeOrderStatusAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orderId = formField(formData, 'orderId') ?? '';
  const revalidateOrder = (customerOrgId?: string) => {
    revalidatePath(`/marketplace/orders/${orderId}`);
    revalidatePath(`/supplier/orders/${orderId}`);
    revalidatePath('/supplier');
    revalidatePath('/supplier/orders');
    revalidatePath('/supplier/customers');
    if (customerOrgId) revalidatePath(`/supplier/customers/${customerOrgId}`);
    revalidatePath('/marketplace/orders');
  };
  try {
    const change = await service.changeOrderStatus({
      orderId, toStatus: formField(formData, 'toStatus'), note: formField(formData, 'note'),
    });
    revalidateOrder(change.customerOrgId);
    return {
      status: 'success',
      message: change.alreadyDone
        ? `L'ordine era già «${ORDER_STATUS_LABELS[change.status].toLowerCase()}»: niente da rifare.`
        : `Fatto: ora è «${ORDER_STATUS_LABELS[change.status].toLowerCase()}».`,
    };
  } catch (err) {
    if (err instanceof OrderStatusMovedError) {
      revalidateOrder();
      return { status: 'error', error: err.message, code: 'status_moved' };
    }
    return { status: 'error', error: getErrorMessage(err) };
  }
}
