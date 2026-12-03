// =============================================================================
// lib/file-hash.ts — impronta SHA-256 di un file caricato (solo server).
// Serve all'identità di acquisizione dei documenti (091): lo stesso file non
// genera un secondo documento. Si calcola sui byte ORIGINALI ricevuti, prima
// della rimozione dei metadati: è il file che l'utente ha in mano a doversi
// riconoscere, non la copia ripulita.
// =============================================================================
import { createHash } from 'node:crypto';

export async function sha256OfFile(file: File): Promise<string> {
  return createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex');
}
