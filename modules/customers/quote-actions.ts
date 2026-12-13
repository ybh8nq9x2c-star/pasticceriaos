'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage } from '@/lib/errors';
import { formField } from '@/lib/utils';
import type { QuoteState } from './quote-types';
import { completeOrderPrices, decideQuote, getOrderAccount, planOrder, recordPayment, saveQuote } from './quote-service';
import { assignItemRecipe } from './service';

function refresh() {
  for (const path of ['/customers','/customers/quotes','/production','/dashboard','/banco','/inventory/ritiri']) {
    revalidatePath(path);
  }
}

export async function saveQuoteAction(_prev: QuoteState, data: FormData): Promise<QuoteState> {
  const field = (name: string) => formField(data, name);
  let result;
  try {
    const photo = data.get('photo');
    result = await saveQuote({
      id: field('id') || undefined, revision: field('revision') || undefined,
      customerName: field('customerName'), customerPhone: field('customerPhone'), customerEmail: field('customerEmail'),
      pickupDate: field('pickupDate'), pickupTime: field('pickupTime'), notes: field('notes'),
      depositRequested: field('depositRequested') || 0, requestKey: field('requestKey'),
      items: JSON.parse(field('items') || '[]'), removePhoto: field('removePhoto') === 'on',
    }, photo instanceof File ? photo : undefined);
  } catch (error) {
    return { error: error instanceof SyntaxError ? 'Controlla gli articoli del preventivo.' : getErrorMessage(error) };
  }
  refresh();
  revalidatePath('/customers/quotes/' + result.id);
  redirect('/customers/quotes/' + result.id + '?salvato=1');
}

export async function decideQuoteAction(_prev: QuoteState, data: FormData): Promise<QuoteState> {
  const choice = formField(data, 'accept');
  if (choice !== 'true' && choice !== 'false') return { error: 'Scegli se accettare o rifiutare il preventivo.' };
  let result;
  try {
    result = await decideQuote({
      id: formField(data, 'id'), revision: formField(data, 'revision'),
      accept: choice === 'true', requestKey: formField(data, 'requestKey'),
    });
  } catch (error) { return { error: getErrorMessage(error) }; }
  refresh();
  revalidatePath('/customers/quotes/' + result.id);
  if (result.orderId) redirect('/customers/' + result.orderId + '?accettato=1');
  redirect('/customers/quotes/' + result.id + '?rifiutato=1');
}

export async function completePricesAction(_prev: QuoteState, data: FormData): Promise<QuoteState> {
  let result;
  try {
    result = await completeOrderPrices({
      orderId: formField(data, 'orderId'), requestKey: formField(data, 'requestKey'),
      items: JSON.parse(formField(data, 'items') || '[]'),
    });
  } catch (error) {
    return { error: error instanceof SyntaxError ? 'Controlla i prezzi degli articoli.' : getErrorMessage(error) };
  }
  refresh();
  revalidatePath('/customers/' + result.id);
  revalidatePath('/sales/new');
  redirect('/customers/' + result.id + '?prezzi=1');
}

export async function recordPaymentAction(_prev: QuoteState, data: FormData): Promise<QuoteState> {
  const orderId = formField(data, 'orderId');
  const kind = formField(data, 'kind');
  try {
    await recordPayment({
      orderId, kind, amount: formField(data, 'amount'), expectedPaid: formField(data, 'expectedPaid'),
      requestKey: formField(data, 'requestKey'),
    });
  } catch (error) { return { error: getErrorMessage(error) }; }
  refresh();
  revalidatePath('/customers/' + orderId);
  revalidatePath('/sales/new');
  redirect('/customers/' + orderId + '?movimento=' + kind);
}

export async function linkOrderRecipeAction(_prev: QuoteState, data: FormData): Promise<QuoteState> {
  const orderId = formField(data, 'orderId');
  const itemId = formField(data, 'itemId');
  const recipeId = formField(data, 'recipeId');
  if (!orderId || !itemId || !recipeId) return { error: 'Seleziona la ricetta da collegare.' };
  try {
    const { order } = await getOrderAccount(orderId);
    if (!order.items.some(row => row.id === itemId) || ['delivered', 'cancelled'].includes(order.status)) {
      return { error: 'Riapri la prenotazione e controlla che la voce sia ancora disponibile.' };
    }
    await assignItemRecipe(itemId, recipeId);
  } catch (error) { return { error: getErrorMessage(error) }; }
  refresh();
  revalidatePath('/customers/' + orderId);
  redirect('/customers/' + orderId + '?ricetta=1');
}

export async function planOrderAction(_prev: QuoteState, data: FormData): Promise<QuoteState> {
  let result;
  try {
    result = await planOrder({ orderId: formField(data, 'orderId'), requestKey: formField(data, 'requestKey') });
  } catch (error) { return { error: getErrorMessage(error) }; }
  refresh();
  revalidatePath('/customers/' + result.orderId);
  redirect('/customers/' + result.orderId + '?piano=' + result.planStatus + (result.planId ? '&planId=' + result.planId : ''));
}
