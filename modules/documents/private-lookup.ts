import type { DocumentStatus, DocumentType } from '@/lib/database.types';
import { DatabaseError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';

type FileMatch = {
  id: string; document_type: DocumentType; document_status: DocumentStatus;
  document_number: string | null; document_date: string; purchase_order_id: string | null;
  storage_path: string | null; content_sha256: string; marketplace_order_id: string | null;
};

/** Sempre con la sessione originale, anche per la chat e il portale fornitore. */
export async function documentByDigest(org: string, digest: string, uploader: string | null = null) {
  const client = await createClient();
  const { data, error } = await client.rpc('document_file_lookup' as never, {
    p_org: org, p_digest: digest, p_uploader: uploader,
  } as never);
  if (error) throw new DatabaseError('Ricerca del documento non riuscita.');
  return data as unknown as FileMatch | null;
}

export async function receiptMatches(org: string, number: string, scope: 'documents' | 'receipts' | { supplier: string; date: string }) {
  const client = await createClient();
  const exact = typeof scope === 'object' ? scope : null;
  const { data, error } = await client.rpc('receipt_reference_lookup' as never, {
    p_org: org, p_number: number.trim(), p_supplier: exact?.supplier ?? null,
    p_date: exact?.date ?? null, p_receipts: scope === 'receipts',
  } as never);
  if (error) throw new DatabaseError('Ricerca della consegna non riuscita.');
  return (data as unknown as string[]).map(id => ({ id }));
}
