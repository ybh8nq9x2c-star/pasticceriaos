// =============================================================================
// modules/customers/actions.ts
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';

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
  revalidatePath('/inventory/ritiri');
  revalidatePath('/customers');
  revalidatePath('/dashboard');
  revalidatePath('/banco');
  revalidatePath('/production');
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
  revalidatePath('/inventory/ritiri');
  revalidatePath('/customers');
  revalidatePath('/customers/' + orderId);
  revalidatePath('/banco');
  revalidatePath('/production');
  revalidatePath('/dashboard');
  if (formData.get('status') === 'delivered') redirect('/customers?consegnata=1');
  return { status: 'success', message: 'Stato aggiornato.' };
}
