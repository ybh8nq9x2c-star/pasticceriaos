// =============================================================================
// modules/documents/actions.ts
// Server Actions thin: FormData -> Zod (nel service) -> revalidate.
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';

export async function createDocumentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let documentId: string;
  try {
    const rawLines = formData.get('lines');
    const lines = rawLines ? JSON.parse(rawLines as string) : [];
    const file = formData.get('file');
    documentId = await service.createDocument(
      {
        supplierId:      formData.get('supplierId'),
        purchaseOrderId: formData.get('purchaseOrderId'),
        documentType:    formData.get('documentType'),
        documentNumber:  formData.get('documentNumber'),
        documentDate:    formData.get('documentDate'),
        dueDate:         formData.get('dueDate'),
        totalAmount:     formData.get('totalAmount') as string | null,
        notes:           formData.get('notes'),
        lines,
      },
      file instanceof File ? file : null,
    );
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/documents');
  revalidatePath('/dashboard');
  redirect(`/documents/${documentId}`);
}

export async function runMatchingAction(
  documentId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const purchaseOrderId = (formData.get('purchaseOrderId') as string) || undefined;
    const result = await service.matchDocumentToOrder(documentId, purchaseOrderId);
    revalidatePath(`/documents/${documentId}`);
    revalidatePath('/documents');
    revalidatePath('/dashboard');
    // P1-F: mostra il VALORE prodotto dalla verifica. ADR 007: i prezzi della
    // fattura sono PROPOSTI, non scritti: l'utente li applica dal documento.
    const priceNote =
      result.pricesToApply > 0
        ? ` ${result.pricesToApply === 1 ? 'C\'è 1 prezzo' : `Ci sono ${result.pricesToApply} prezzi`} della fattura da applicare agli ingredienti: controlla il prima/dopo qui sotto.`
        : '';
    return {
      status: 'success',
      message:
        result.status === 'matched'
          ? `Documento verificato: nessuna anomalia.${priceNote}`
          : `Verifica eseguita: ${result.anomaliesCount} differenze da controllare.`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function resolveAnomalyAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.resolveAnomaly({ anomalyId: formData.get('anomalyId') });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/documents');
  revalidatePath('/dashboard');
  return { status: 'success', message: 'Anomalia risolta.' };
}

export async function archiveDocumentAction(documentId: string): Promise<ActionState> {
  try {
    await service.archiveDocument(documentId);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/documents');
  return { status: 'success', message: 'Documento archiviato.' };
}

export async function supplierUploadDocumentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.supplierUploadDocument({
      marketplaceOrderId: formData.get('marketplaceOrderId'),
      documentType:       formData.get('documentType'),
      documentNumber:     formData.get('documentNumber'),
      documentDate:       formData.get('documentDate'),
      totalAmount:        formData.get('totalAmount') as string | null,
      notes:              formData.get('notes'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/supplier/orders');
  return { status: 'success', message: 'Documento inviato al cliente.' };
}

/** ADR 007: applica i prezzi proposti da una fattura verificata (eventi `invoice`). */
export async function applyInvoicePricesAction(
  documentId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const lineIds = formData.getAll('lineId').map(String);
    const result = await service.applyInvoicePrices(documentId, lineIds.length > 0 ? lineIds : undefined);
    revalidatePath(`/documents/${documentId}`);
    revalidatePath('/ingredients');
    revalidatePath('/recipes');
    revalidatePath('/analytics');
    if (result.failed.length > 0) {
      return {
        status: 'error',
        error: `Applicati ${result.applied}. Non applicati: ${result.failed.map((f) => `${f.name} (${f.reason})`).join('; ')}. Riprova: quelli già applicati non si duplicano.`,
      };
    }
    return {
      status: 'success',
      message: result.applied === 1
        ? 'Prezzo applicato: l\'ingrediente ora dice «da fattura».'
        : `${result.applied} prezzi applicati: gli ingredienti ora dicono «da fattura».`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}
