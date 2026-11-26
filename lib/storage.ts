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
import { inspectUpload, type AllowedUploadType } from '@/lib/upload-validation';

function bucket(): string {
  return process.env.SUPABASE_STORAGE_BUCKET ?? 'commercial-documents';
}

/**
 * V2: validazione dal CONTENUTO (magic byte), non dal MIME dichiarato dal
 * client. Tipo vuoto, tipo incoerente, SVG/HTML e oltre 10 MB → rifiuto.
 * Esportata per chi deve rifiutare PRIMA di fare altro lavoro (import DDT):
 * così un file non valido è un errore per l'utente, non un "archivio fallito".
 */
export async function assertValidUpload(file: File): Promise<{ type: AllowedUploadType; extension: string }> {
  const verdict = await inspectUpload(file);
  if (!verdict.ok) throw new BusinessRuleError(verdict.message);
  return { type: verdict.type, extension: verdict.extension };
}

export async function uploadCommercialDocument(
  file: File,
  organizationId: string,
  documentType: DocumentType,
): Promise<string> {
  const { type, extension } = await assertValidUpload(file);

  const supabase = await createClient();
  // Estensione e content-type dal contenuto reale, mai dal nome file del client.
  const path = `${organizationId}/${documentType}/${Date.now()}.${extension}`;

  const { error } = await supabase.storage
    .from(bucket())
    .upload(path, file, { contentType: type, upsert: false });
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
