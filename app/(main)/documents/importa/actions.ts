'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import { importEInvoice, previewEInvoice, type EInvoiceImportOutcome, type EInvoicePreview } from '@/modules/documents/einvoice';

export type InvoiceSupplier = { id: string; name: string };

export type EInvoicePreviewState =
  | { status: 'idle' }
  | { status: 'error'; error: string }
  | { status: 'preview'; preview: EInvoicePreview; suppliers: InvoiceSupplier[] };

export type EInvoiceImportState =
  | { status: 'idle' }
  | { status: 'error'; error: string }
  | { status: 'done'; outcome: EInvoiceImportOutcome };

export async function previewEInvoiceAction(formData: FormData): Promise<EInvoicePreviewState> {
  try {
    const file = formData.get('file');
    if (!(file instanceof File)) return { status: 'error', error: 'Scegli il file XML della fattura.' };
    const { suppliers, ...preview } = await previewEInvoice(file);
    const canImport = preview.bodies.some(body => !body.blocked && body.twin !== 'same_file');
    return { status: 'preview', preview, suppliers: canImport ? suppliers : [] };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function importEInvoiceAction(formData: FormData): Promise<EInvoiceImportState> {
  try {
    const file = formData.get('file');
    const supplierId = String(formData.get('supplierId') ?? '');
    if (!(file instanceof File)) return { status: 'error', error: 'Scegli il file XML della fattura.' };
    if (!/^[0-9a-f-]{36}$/i.test(supplierId)) return { status: 'error', error: 'Scegli il fornitore della fattura.' };
    const outcome = await importEInvoice(file, supplierId);
    revalidatePath('/documents');
    revalidatePath('/analytics');
    return { status: 'done', outcome };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}
