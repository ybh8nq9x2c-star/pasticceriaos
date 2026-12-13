// =============================================================================
// modules/customers/actions.ts
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';
import { getSalesRegime } from '@/modules/sales/analytics';

export async function createCustomerOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let created: { id: string; replayed: boolean };
  try {
    const rawItems = formData.get('items');
    const items = rawItems ? JSON.parse(rawItems as string) : [];
    created = await service.createCustomerOrder({
      customerName:  formData.get('customerName'),
      customerPhone: formData.get('customerPhone'),
      customerEmail: formData.get('customerEmail'),
      pickupDate:    formData.get('pickupDate'),
      pickupTime:    formData.get('pickupTime'),
      notes:         formData.get('notes'),
      depositPaid:   formData.get('depositPaid') as string | null,
      items,
      requestKey:    (formData.get('requestKey') as string | null) ?? undefined,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/customers');
  revalidatePath('/dashboard');
  // V5: la lista mostra la ricevuta della prenotazione appena registrata.
  redirect(`/customers?creata=${created.id}${created.replayed ? '&gia=1' : ''}`);
}

export async function changeCustomerOrderStatusAction(
  orderId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.changeCustomerOrderStatus(orderId, { status: formData.get('status') });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/customers');
  revalidatePath('/customers/' + orderId);
  revalidatePath('/banco');
  revalidatePath('/production');
  revalidatePath('/dashboard');
  return { status: 'success', message: 'Stato aggiornato.' };
}

/**
 * P0-C — "Consegnato" chiude il ritiro E propone subito la vendita.
 * Segna delivered (stessa validazione di sempre) poi porta al form vendita
 * PRECOMPILATO dalle righe della prenotazione: il banco scala solo quando
 * l'operatore conferma la vendita — mai stock implicito, tutto auditabile
 * (la vendita nasce dal form, con nota che cita l'ordine).
 */
export async function deliverAndProposeSaleAction(orderId: string): Promise<ActionState> {
  let regime: 'manual' | 'pos';
  try {
    // Letto PRIMA di scrivere: se il regime non si legge, il ritiro non cambia stato a metà.
    regime = (await getSalesRegime()).regime;
    await service.changeCustomerOrderStatus(orderId, { status: 'delivered' });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/customers');
  revalidatePath('/customers/' + orderId);
  revalidatePath('/banco');
  revalidatePath('/dashboard');
  // Regime POS (ADR 015): la vendita è lo scontrino battuto in cassa. «Consegnato» chiude il
  // ritiro e basta: nessun secondo form, nessun secondo scarico del banco.
  if (regime === 'pos') redirect('/customers?consegnata=1');
  redirect(`/sales/new?ordine=${orderId}`);
}
