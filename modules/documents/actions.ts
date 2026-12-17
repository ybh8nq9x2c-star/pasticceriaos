// =============================================================================
// modules/documents/actions.ts
// Server Actions thin: FormData -> Zod (nel service) -> revalidate.
// =============================================================================

'use server';

import { ZodError } from 'zod';
import { vatCheckHeadline } from '@/modules/fiscal/document-vat';
import { setOperatorVatSummary } from './vat';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getErrorMessage, systemErrorKind } from '@/lib/errors';
import { documentDetailHref } from '@/lib/documents-links';
import { formField, type ActionState } from '@/lib/utils';
import { applyDdtPrices } from './ddt-prices';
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
    const sameAs = formData.get('sameAs');
    const outcome = await service.acquireDocument(
      {
        ...(sameAs === 'correction' || sameAs === 'distinct' ? { sameAs } : {}),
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
    documentId = outcome.documentId;
  } catch (err) {
    // 091: stessa identità di un documento già in archivio → il form chiede se è una correzione o un documento distinto.
    if (err instanceof service.DocumentTwinError) {
      return { status: 'error', error: err.message, fieldErrors: { sameAs: [err.twinId] } };
    }
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/documents');
  revalidatePath('/orders');
  revalidatePath('/dashboard');
  redirect(documentDetailHref(documentId, formField(formData, 'ritorno') ?? '/documents'));
}

/** 091: «Ho controllato le righe sul documento» — le righe copiate dall'ordine diventano una dichiarazione dell'operatore. */
export async function confirmCopiedLinesAction(documentId: string): Promise<ActionState> {
  try {
    const result = await service.confirmCopiedLines(documentId);
    revalidatePath(`/documents/${documentId}`);
    revalidatePath('/documents');
    revalidatePath('/dashboard');
    return {
      status: 'success',
      message: !result ? 'Righe confermate.'
        : result.status === 'matched' ? 'Righe confermate: il documento corrisponde all\'ordine.'
        : result.status === 'anomaly' ? `Righe confermate: ${result.anomaliesCount} differenze da controllare.`
        : 'Righe confermate.',
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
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
          : result.status === 'unverified'
            ? `Nessuna differenza, ma il documento non è verificato: ${result.limit === 'order_copy' ? 'le righe sono copiate dall\'ordine. Controllale sul documento e confermale.' : result.limit === 'received_differs' ? 'i DDT non coincidono con il ricevuto a magazzino. Registra l\'arrivo: il confronto si aggiorna da solo.' : 'la lettura è parziale.'}`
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

export type SupplierDocumentActionState =
  | { status: 'idle' }
  | { status: 'success'; message: string; documentId: string; reused: boolean }
  | { status: 'error'; error: string };

/** Fornitore: invia DDT o fattura col file originale. Nessun redirect: l'esito resta sul dettaglio ordine. */
export async function supplierUploadDocumentAction(
  _prev: SupplierDocumentActionState,
  formData: FormData,
): Promise<SupplierDocumentActionState> {
  const orderId = formData.get('marketplaceOrderId');
  try {
    const file = formData.get('file');
    const r = await service.supplierUploadDocument({
      // formField: campo assente → undefined (lo schema non accetta null).
      marketplaceOrderId: formField(formData, 'marketplaceOrderId'),
      documentType:       formField(formData, 'documentType'),
      documentNumber:     formField(formData, 'documentNumber'),
      documentDate:       formField(formData, 'documentDate'),
      totalAmount:        formField(formData, 'totalAmount'),
      notes:              formField(formData, 'notes'),
    }, file instanceof File ? file : null);
    if (typeof orderId === 'string') revalidatePath(`/supplier/orders/${orderId}`);
    revalidatePath('/supplier/orders');
    return {
      status: 'success',
      documentId: r.documentId,
      reused: r.reused,
      message: r.reused
        ? 'Questo file era già arrivato alla pasticceria: nessun secondo documento.'
        : r.fileStored
          ? 'Inviato. La pasticceria lo trova sull\'ordine e fra i suoi documenti.'
          : 'Riferimenti inviati alla pasticceria (senza file).',
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** ADR 007: applica i prezzi proposti da una fattura verificata (eventi `invoice`). */
export async function applyInvoicePricesAction(
  documentId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const lineIds = formData.getAll('lineId').map(String);
    // 091: una fattura più vecchia del prezzo corrente si applica solo se chiesto in modo esplicito.
    const allowLate = formData.get('allowLate') === '1';
    const result = await service.applyInvoicePrices(documentId, lineIds.length > 0 ? lineIds : undefined, { allowLate });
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
    const lateNote = result.late.length > 0
      ? ` ${result.late.length === 1 ? '1 prezzo non è stato cambiato' : `${result.late.length} prezzi non sono stati cambiati`}: la fattura è più vecchia del prezzo corrente.`
      : '';
    return {
      status: 'success',
      message: (result.applied === 0 ? 'Nessun prezzo applicato.'
        : result.applied === 1
          ? 'Prezzo applicato: l\'ingrediente ora dice «da fattura».'
          : `${result.applied} prezzi applicati: gli ingredienti ora dicono «da fattura».`) + lateNote,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** 106 — Riepilogo IVA scritto a mano sul documento (fattura o nota di credito non importata da XML). */
export async function setDocumentVatSummaryAction(documentId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const rows: { vatRate: string; taxable: string; tax: string }[] = [];
    for (let i = 0; i < 8; i++) {
      const vatRate = String(formData.get(`vatRate-${i}`) ?? '').trim();
      const taxable = String(formData.get(`taxable-${i}`) ?? '').trim();
      const tax = String(formData.get(`tax-${i}`) ?? '').trim();
      if (vatRate === '' && taxable === '' && tax === '') continue;
      rows.push({ vatRate, taxable, tax });
    }
    const check = await setOperatorVatSummary(documentId, rows);
    revalidatePath(`/documents/${documentId}`);
    revalidatePath('/analytics');
    return { status: 'success', message: rows.length === 0 ? 'Riepilogo IVA tolto: il documento resta fuori dal riepilogo del mese.' : check ? vatCheckHeadline(check) : 'Riepilogo IVA salvato.' };
  } catch (err) {
    return { status: 'error', error: err instanceof ZodError ? err.issues[0]?.message ?? 'Dati non validi.' : getErrorMessage(err) };
  }
}

export async function applyDdtPricesAction(
  documentId: string, fingerprint: string, requestKey: string,
): Promise<ActionState> {
  try {
    const result = await applyDdtPrices(documentId, fingerprint, requestKey);
    revalidatePath(`/documents/${documentId}`);
    revalidatePath('/ingredients', 'layout');
    revalidatePath('/recipes', 'layout');
    revalidatePath('/dashboard');
    const count = result.applied === 1 ? '1 prezzo provvisorio' : `${result.applied} prezzi provvisori`;
    return { status: 'success', message: `Hai registrato ${count} da questo DDT. Giacenze invariate.` };
  } catch (error) {
    revalidatePath(`/documents/${documentId}`);
    const technical = systemErrorKind(error);
    return { status: 'error', error: technical === 'unknown'
      ? 'Non ho potuto verificare il salvataggio. Riapri il DDT e controlla i prezzi.'
      : technical === 'rejected' ? 'Prezzi non aggiornati. Riprova tra poco.' : getErrorMessage(error) };
  }
}
