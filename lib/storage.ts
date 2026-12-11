// =============================================================================
// lib/storage.ts
// Upload/lettura documenti commerciali su Supabase Storage.
// Lato bakery usa il client UTENTE: le policy storage (031) vincolano la
// cartella alla propria org via current_organization_id(). Il portale
// fornitore usa il client admin nel proprio service (filtri espliciti).
// Si salva SEMPRE storage_path (i signed URL scadono).
// =============================================================================

import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { BusinessRuleError } from '@/lib/errors';
import type { DocumentType } from '@/lib/database.types';
import { prepareUpload, type AllowedUploadType } from '@/lib/upload-validation';

function bucket(): string {
  return process.env.SUPABASE_STORAGE_BUCKET ?? 'commercial-documents';
}

/**
 * V2: validazione dal CONTENUTO (magic byte), non dal MIME dichiarato dal
 * client (+ pre-V7: metadati rimovibili dalle foto). Tipo vuoto, tipo incoerente, SVG/HTML e oltre 10 MB → rifiuto.
 * Esportata per chi deve rifiutare PRIMA di fare altro lavoro (import DDT):
 * così un file non valido è un errore per l'utente, non un "archivio fallito".
 */
export async function assertValidUpload(file: File): Promise<{ type: AllowedUploadType; extension: string }> {
  // Pre-V7: anche la rimozione dei metadati deve riuscire, così una foto che
  // non si può ripulire è un errore per l'utente PRIMA della bozza, non un
  // «archivio fallito» dopo.
  const prepared = await prepareUpload(file);
  if (!prepared.ok) throw new BusinessRuleError(prepared.message);
  return { type: prepared.type, extension: prepared.extension };
}

export async function uploadCommercialDocument(
  file: File,
  organizationId: string,
  documentType: DocumentType,
): Promise<string> {
  // Pre-V7: validazione + foto SENZA metadati (EXIF/GPS…): si archivia il corpo
  // ripulito, mai il File del client.
  const prepared = await prepareUpload(file);
  if (!prepared.ok) throw new BusinessRuleError(prepared.message);
  const { type, extension, body } = prepared;

  const supabase = await createClient();
  // Estensione e content-type dal contenuto reale, mai dal nome file del client.
  const path = `${organizationId}/${documentType}/${Date.now()}.${extension}`;

  const { error } = await supabase.storage
    .from(bucket())
    .upload(path, new Blob([body], { type }), { contentType: type, upsert: false });
  if (error) throw new BusinessRuleError(`Upload fallito: ${error.message}`);

  return path; // source of truth: il path, mai il signed URL
}

export async function getDocumentSignedUrl(path: string, expiresInSeconds = 3600): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase.storage
    .from(bucket())
    .createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) {
    throw new BusinessRuleError(`Impossibile generare il link al file: ${error?.message ?? 'errore sconosciuto'}`);
  }
  return data.signedUrl;
}

// ---------------------------------------------------------------------------
// Documento inviato dal fornitore REGISTRATO (workspace fornitore) a un cliente.
// Le policy dello storage (031) lasciano scrivere ogni organizzazione solo nella
// propria cartella, e il cliente apre i file con il proprio client: il file va
// quindi nella cartella del CLIENTE. Come il portale (modules/portal/service.ts),
// si scrive col client admin, ma SOLO dopo che il chiamante ha verificato sotto
// RLS, con la sessione del fornitore, che l'ordine è suo e di quel cliente.
// Percorso derivato dall'impronta del file: un nuovo tentativo dopo un errore
// fra storage e database ritrova lo stesso oggetto invece di crearne un altro.
// ---------------------------------------------------------------------------

export function supplierDocumentPath(customerOrgId: string, documentType: DocumentType, orderId: string, sha256: string, extension: string): string {
  return `${customerOrgId}/${documentType}/fornitore-${orderId}-${sha256.slice(0, 16)}.${extension}`;
}

/** Archivia il corpo già validato e ripulito. Oggetto già presente (stesso percorso = stessi byte) → ok. */
export async function storeSupplierDocument(path: string, body: Uint8Array<ArrayBuffer>, contentType: AllowedUploadType): Promise<void> {
  const { createAdminClient } = await import('@/lib/supabase/admin');
  const db = createAdminClient();
  const { error } = await db.storage
    .from(bucket())
    .upload(path, new Blob([body], { type: contentType }), { contentType, upsert: false });
  if (!error) return;
  const status = (error as { statusCode?: string | number }).statusCode;
  if (String(status) === '409' || /already exists|duplicate/i.test(error.message)) return;
  throw new BusinessRuleError(`Il file non è stato salvato: ${error.message}`);
}

/** Rimozione di un oggetto rimasto senza documento (inserimento fallito). Best effort. */
export async function removeSupplierDocument(path: string): Promise<void> {
  try {
    const { createAdminClient } = await import('@/lib/supabase/admin');
    await createAdminClient().storage.from(bucket()).remove([path]);
  } catch { /* resta un oggetto orfano: un nuovo tentativo lo riusa */ }
}

/** Link temporaneo per il fornitore che rilegge un documento che ha inviato (accesso già verificato sotto RLS). */
export async function getSupplierDocumentSignedUrl(path: string, expiresInSeconds = 3600): Promise<string> {
  const { createAdminClient } = await import('@/lib/supabase/admin');
  const { data, error } = await createAdminClient().storage.from(bucket()).createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) throw new BusinessRuleError('Impossibile aprire il file in questo momento.');
  return data.signedUrl;
}
