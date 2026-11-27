// =============================================================================
// lib/upload-validation.ts
// V2 — Validazione PURA dei file caricati nel bucket documenti (DDT, fatture,
// foto). Nessun I/O: riceve i primi byte e i metadati dichiarati dal client e
// decide. Usata da lib/storage.ts (bakery) e dal portale fornitore.
//
// Regole:
//   • il tipo si decide dai MAGIC BYTE, non dal MIME del client;
//   • tipo dichiarato vuoto → rifiuto (non si "indovina" più application/pdf);
//   • tipo dichiarato diverso dal contenuto → rifiuto;
//   • SVG, HTML, XML e qualunque contenuto attivo → rifiuto, anche se rinominati;
//   • dimensione massima = limite del bucket (031: 10 MB).
// Pre-V7: `prepareUpload` aggiunge la rimozione dei metadati (EXIF/GPS, XMP,
// IPTC, testo) dalle foto — lib/image-metadata.ts — ed è l'UNICO modo in cui
// un file arriva allo storage (lib/storage.ts, portale fornitore).
// =============================================================================

import { ImageMetadataError, stripImageMetadata } from '@/lib/image-metadata';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // allineato a file_size_limit del bucket (031)
/** Byte sufficienti per riconoscere tutti i formati ammessi (WebP: 12). */
export const SNIFF_BYTES = 16;

export type AllowedUploadType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';

export const ALLOWED_UPLOAD_TYPES: readonly AllowedUploadType[] = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
];

export const UPLOAD_EXTENSION: Record<AllowedUploadType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Alias legittimi che alcuni browser/fotocamere dichiarano. */
const DECLARED_ALIASES: Record<string, AllowedUploadType> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'application/x-pdf': 'application/pdf',
};

const ACTIVE_TYPES = /svg|html|xml|javascript|ecmascript|x-sh|x-msdownload/i;

export type UploadRejection =
  | 'empty'
  | 'too_large'
  | 'missing_type'
  | 'active_content'
  | 'unsupported_type'
  | 'type_mismatch'
  | 'unrecognized_content'
  | 'unreadable_image';

export type UploadVerdict =
  | { ok: true; type: AllowedUploadType; extension: string }
  | { ok: false; reason: UploadRejection; message: string };

const MESSAGES: Record<UploadRejection, string> = {
  empty: 'Il file è vuoto.',
  too_large: 'File troppo grande (max 10 MB).',
  missing_type: 'Il file non dichiara il suo formato: usa un PDF o una foto JPG/PNG/WebP.',
  active_content: 'Formato non ammesso: SVG, HTML e file con contenuto attivo non si possono caricare.',
  unsupported_type: 'Formato non supportato: usa PDF o immagine (JPG/PNG/WebP).',
  type_mismatch: 'Il contenuto del file non corrisponde al formato dichiarato: riesporta il documento e riprova.',
  unrecognized_content: 'Il contenuto del file non è un PDF né una foto JPG/PNG/WebP leggibile.',
  unreadable_image: 'La foto non si legge fino in fondo (file troncato o danneggiato): scattala o esportala di nuovo e riprova.',
};

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

/** Tipo reale dai magic byte; null = nessun formato ammesso riconosciuto. */
export function sniffUploadType(head: Uint8Array): AllowedUploadType | null {
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp'; // RIFF....WEBP
  }
  return null;
}

/** Il contenuto sembra markup testuale (<svg, <html, <?xml, <!doctype…), anche dopo BOM/spazi. */
export function looksLikeMarkup(head: Uint8Array): boolean {
  let i = 0;
  if (startsWith(head, [0xef, 0xbb, 0xbf])) i = 3; // BOM UTF-8
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) i++;
  return head[i] === 0x3c; // '<'
}

export function normalizeDeclaredType(declared: string | null | undefined): string {
  const t = (declared ?? '').split(';')[0].trim().toLowerCase();
  return DECLARED_ALIASES[t] ?? t;
}

/**
 * Verdetto puro su un upload. `head` = primi byte del file (almeno SNIFF_BYTES
 * se disponibili), `declaredType` = File.type del client, `size` in byte.
 */
export function validateUpload(input: {
  head: Uint8Array;
  declaredType: string | null | undefined;
  size: number;
  maxBytes?: number;
}): UploadVerdict {
  const reject = (reason: UploadRejection): UploadVerdict => ({ ok: false, reason, message: MESSAGES[reason] });
  const max = input.maxBytes ?? MAX_UPLOAD_BYTES;

  if (input.size <= 0) return reject('empty');
  if (input.size > max) return reject('too_large');

  const declared = normalizeDeclaredType(input.declaredType);
  if (ACTIVE_TYPES.test(declared)) return reject('active_content');
  if (looksLikeMarkup(input.head)) return reject('active_content');
  if (!declared) return reject('missing_type');
  if (!(ALLOWED_UPLOAD_TYPES as readonly string[]).includes(declared)) return reject('unsupported_type');

  const sniffed = sniffUploadType(input.head);
  if (!sniffed) return reject('unrecognized_content');
  if (sniffed !== declared) return reject('type_mismatch');

  return { ok: true, type: sniffed, extension: UPLOAD_EXTENSION[sniffed] };
}

/** Comodità per i chiamanti server: legge i primi byte di un File (Web API). */
export async function readUploadHead(file: Blob, bytes = SNIFF_BYTES): Promise<Uint8Array> {
  const buf = await file.slice(0, bytes).arrayBuffer();
  return new Uint8Array(buf);
}

/** Verdetto su un File: legge i primi byte e applica validateUpload. */
export async function inspectUpload(file: File, maxBytes?: number): Promise<UploadVerdict> {
  const head = file.size > 0 ? await readUploadHead(file) : new Uint8Array();
  return validateUpload({ head, declaredType: file.type, size: file.size, maxBytes });
}

export type PreparedUpload =
  | { ok: true; type: AllowedUploadType; extension: string; body: Uint8Array<ArrayBuffer>; metadataRemoved: string[] }
  | { ok: false; reason: UploadRejection; message: string };

/**
 * Pre-V7: validazione + corpo da archiviare. Per le immagini il corpo è SENZA
 * metadati (EXIF/GPS, XMP, IPTC, testo; l'orientamento JPEG resta). Un'immagine
 * che non si riesce a ripulire è rifiutata, non archiviata com'è. I PDF passano
 * invariati (i loro metadati non sono nel perimetro).
 */
export async function prepareUpload(file: File, maxBytes?: number): Promise<PreparedUpload> {
  const verdict = await inspectUpload(file, maxBytes);
  if (!verdict.ok) return verdict;
  const raw = new Uint8Array(await file.arrayBuffer());
  if (verdict.type === 'application/pdf') return { ...verdict, body: raw, metadataRemoved: [] };
  try {
    const stripped = stripImageMetadata(raw, verdict.type);
    return { ...verdict, body: stripped.bytes, metadataRemoved: stripped.removed };
  } catch (e) {
    if (e instanceof ImageMetadataError) {
      return { ok: false, reason: 'unreadable_image', message: MESSAGES.unreadable_image };
    }
    throw e;
  }
}
