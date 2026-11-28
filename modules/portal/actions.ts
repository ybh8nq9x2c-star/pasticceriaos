// =============================================================================
// modules/portal/actions.ts
// Server Actions del portale fornitore. L'auth è il token verificato, non la
// sessione Supabase. Thin: validazione minima -> service.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';

export async function portalConfirmOrderAction(
  token: string,
  orderId: string,
): Promise<ActionState> {
  try {
    await service.portalConfirmOrder(token, orderId);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath(`/portal/${token}/orders/${orderId}`);
  revalidatePath(`/portal/${token}/orders`);
  return { status: 'success', message: 'Ordine confermato. La pasticceria è stata avvisata.' };
}

export async function portalReportIssueAction(
  token: string,
  orderId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.portalReportIssue(token, orderId, String(formData.get('message') ?? ''));
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  return { status: 'success', message: 'Segnalazione inviata alla pasticceria.' };
}

export async function portalUploadDocumentAction(
  token: string,
  orderId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    // P6: valori grezzi; la validazione di dominio è lo schema Zod nel service.
    const file = formData.get('file');
    await service.portalUploadDocument(token, orderId, {
      file: file instanceof File ? file : null,
      documentType: formData.get('documentType'),
      documentNumber: formData.get('documentNumber')?.toString() ?? null,
      documentDate: formData.get('documentDate')?.toString() ?? '',
      totalAmount: formData.get('totalAmount')?.toString() ?? null,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath(`/portal/${token}/orders/${orderId}`);
  return { status: 'success', message: 'Documento inviato alla pasticceria.' };
}
