// =============================================================================
// lib/image-metadata.ts
// Pre-V7 — rimozione dei METADATI dalle foto caricate (EXIF, GPS, XMP, IPTC,
// commenti di testo), prima che finiscano nel bucket. Puro: byte in, byte out,
// nessuna dipendenza (niente sharp/decoder: i pixel non vengono toccati né
// ricompressi, si riscrive solo il contenitore).
//
// JPEG  · via APP1 (Exif, XMP, XMP esteso), APP13 (Photoshop/IPTC), COM, APP2
//         «MPF» (indice delle immagini aggiunte in coda) e tutto ciò che segue
//         l'EOI (anteprime/immagini secondarie dei telefoni, con il loro EXIF).
//         Restano APP0 (JFIF), APP2 ICC, APP14 (Adobe), tabelle e scansioni.
//         ORIENTAMENTO conservato: se l'EXIF originale aveva Orientation ≠ 1 si
//         riscrive un APP1 Exif MINIMO con il solo tag 0x0112 (nessun GPS, data,
//         modello o miniatura). Così la foto di un DDT scattata in verticale non
//         si apre ruotata.
// PNG   · via eXIf, tEXt, iTXt, zTXt (e quanto segue IEND). L'orientamento di un
//         PNG (eXIf) si perde: è raro dalle fotocamere, accettato e documentato.
// WebP  · via EXIF e «XMP »; flag corrispondenti azzerati in VP8X; dimensione
//         RIFF ricalcolata. L'orientamento EXIF di un WebP si perde (come PNG).
//
// Un file che non si riesce a percorrere fino in fondo è RIFIUTATO
// (ImageMetadataError): meglio un «riprova» che una foto archiviata con il GPS.
// =============================================================================

export type StrippableImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export class ImageMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageMetadataError';
  }
}

export interface StripResult {
  bytes: Uint8Array<ArrayBuffer>;
  /** Cosa è stato tolto (per log e test): 'APP1:Exif', 'PNG:tEXt', 'WEBP:EXIF'… */
  removed: string[];
  /** JPEG: orientamento EXIF conservato (2–8), null se assente o = 1. */
  orientation: number | null;
}

export function stripImageMetadata(input: Uint8Array, type: StrippableImageType): StripResult {
  switch (type) {
    case 'image/jpeg':
      return stripJpeg(input);
    case 'image/png':
      return stripPng(input);
    case 'image/webp':
      return stripWebp(input);
  }
}

// ── utilità ─────────────────────────────────────────────────────────────────

function ascii(bytes: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = 0; i < len && start + i < bytes.length; i++) s += String.fromCharCode(bytes[start + i]);
  return s;
}

function startsWithAscii(bytes: Uint8Array, start: number, text: string): boolean {
  return ascii(bytes, start, text.length) === text;
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ── JPEG ────────────────────────────────────────────────────────────────────

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP13 = 0xed;
const COM = 0xfe;

/** Marker senza lunghezza: TEM e RSTn. */
function isStandalone(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/** Orientation (0x0112) dall'IFD0 di un payload APP1 «Exif\0\0»; null se assente/illeggibile. */
export function readExifOrientation(payload: Uint8Array): number | null {
  const t = 6; // inizio del TIFF dopo «Exif\0\0»
  if (payload.length < t + 8) return null;
  const order = ascii(payload, t, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const le = order === 'II';
  const u16 = (o: number) => (le ? payload[o] | (payload[o + 1] << 8) : (payload[o] << 8) | payload[o + 1]);
  const u32 = (o: number) =>
    le
      ? (payload[o] | (payload[o + 1] << 8) | (payload[o + 2] << 16) | (payload[o + 3] << 24)) >>> 0
      : ((payload[o] << 24) | (payload[o + 1] << 16) | (payload[o + 2] << 8) | payload[o + 3]) >>> 0;
  if (u16(t + 2) !== 42) return null;
  const ifd = t + u32(t + 4);
  if (ifd + 2 > payload.length) return null;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > payload.length) return null;
    if (u16(e) === 0x0112 && u16(e + 2) === 3) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** APP1 Exif minimo (big-endian) con il solo tag Orientation. */
export function minimalExifOrientationSegment(orientation: number): Uint8Array {
  const tiff = [
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // «MM», 42, IFD0 a offset 8
    0x00, 0x01, //                                     1 voce
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, // Orientation, SHORT, count 1
    0x00, orientation & 0xff, 0x00, 0x00, //           valore (2 byte) + riempimento
    0x00, 0x00, 0x00, 0x00, //                         nessun IFD successivo
  ];
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff]; // «Exif\0\0»
  const len = payload.length + 2;
  return Uint8Array.from([0xff, APP1, (len >> 8) & 0xff, len & 0xff, ...payload]);
}

function stripJpeg(b: Uint8Array): StripResult {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== SOI) throw new ImageMetadataError('JPEG senza intestazione SOI.');
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  const removed: string[] = [];
  let orientation: number | null = null;
  let exifSlot = -1; // dove reinserire l'APP1 minimo (posizione del primo Exif)
  let i = 2;
  let sawSos = false;
  let inScan = false;
  let sawEoi = false;

  const n = b.length;
  while (i < n) {
    // Anche il PRIMO byte di una scansione può essere FF 00 (byte stuffing).
    // Solo dopo SOS trattiamo FF 00 come dati, mai come lunghezza di segmento.
    if (inScan) {
      inScan = false;
      const start = i;
      while (i < n) {
        if (b[i] === 0xff && i + 1 < n) {
          const m = b[i + 1];
          if (m === 0x00 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) {
            i += m === 0xff ? 1 : 2; // byte stuffing, RSTn, riempimento
            continue;
          }
          break; // marker di segmento o EOI
        }
        i++;
      }
      parts.push(b.subarray(start, i));
      continue;
    }
    if (b[i] !== 0xff || b[i + 1] === 0) throw new ImageMetadataError('JPEG malformato: dati fuori scansione.');
    // salta i byte di riempimento 0xFF prima del marker
    while (i + 1 < n && b[i + 1] === 0xff) i++;
    if (i + 1 >= n) throw new ImageMetadataError('JPEG troncato.');
    const marker = b[i + 1];

    if (marker === EOI) {
      parts.push(b.subarray(i, i + 2));
      sawEoi = true;
      if (i + 2 < n) removed.push('trailer');
      break; // tutto ciò che segue l'EOI (immagini MPF, trailer dei telefoni) resta fuori
    }
    if (isStandalone(marker)) {
      parts.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > n) throw new ImageMetadataError('JPEG troncato.');
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > n) throw new ImageMetadataError('JPEG malformato: lunghezza di segmento non valida.');
    const seg = b.subarray(i, i + 2 + len);
    const payload = b.subarray(i + 4, i + 2 + len);

    if (marker === APP1) {
      if (startsWithAscii(payload, 0, 'Exif\0\0')) {
        removed.push('APP1:Exif');
        if (exifSlot < 0) {
          exifSlot = parts.length;
          const o = readExifOrientation(payload);
          orientation = o !== null && o !== 1 ? o : null;
        }
      } else if (startsWithAscii(payload, 0, 'http://ns.adobe.com/')) {
        removed.push('APP1:XMP');
      } else {
        removed.push('APP1');
      }
    } else if (marker === APP13) {
      removed.push('APP13');
    } else if (marker === COM) {
      removed.push('COM');
    } else if (marker === APP2 && startsWithAscii(payload, 0, 'MPF\0')) {
      removed.push('APP2:MPF');
    } else {
      parts.push(seg);
      if (marker === SOS) { sawSos = true; inScan = true; }
    }
    i += 2 + len;
  }

  if (!sawSos) throw new ImageMetadataError('JPEG senza dati immagine (SOS).');
  if (!sawEoi) throw new ImageMetadataError('JPEG troncato: manca la fine dell\'immagine (EOI).');
  if (orientation !== null && exifSlot >= 0) parts.splice(exifSlot, 0, minimalExifOrientationSegment(orientation));
  return { bytes: concat(parts), removed, orientation };
}

// ── PNG ─────────────────────────────────────────────────────────────────────

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROP = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt']);

function stripPng(b: Uint8Array): StripResult {
  if (b.length < 8 || !PNG_SIG.every((v, k) => b[k] === v)) throw new ImageMetadataError('PNG senza firma.');
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  const removed: string[] = [];
  let i = 8;
  let first = true;
  let sawEnd = false;
  while (i < b.length) {
    if (i + 12 > b.length) throw new ImageMetadataError('PNG troncato.');
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (!/^[A-Za-z]{4}$/.test(type) || end > b.length) throw new ImageMetadataError('PNG malformato: chunk non valido.');
    if (first && type !== 'IHDR') throw new ImageMetadataError('PNG malformato: IHDR non è il primo chunk.');
    first = false;
    if (PNG_DROP.has(type)) removed.push(`PNG:${type}`);
    else parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') {
      sawEnd = true;
      if (i < b.length) removed.push('trailer');
      break;
    }
  }
  if (!sawEnd) throw new ImageMetadataError('PNG troncato: manca IEND.');
  return { bytes: concat(parts), removed, orientation: null };
}

// ── WebP ────────────────────────────────────────────────────────────────────

const VP8X_FLAG_EXIF = 0x08;
const VP8X_FLAG_XMP = 0x04;

function stripWebp(b: Uint8Array): StripResult {
  if (b.length < 12 || !startsWithAscii(b, 0, 'RIFF') || !startsWithAscii(b, 8, 'WEBP')) {
    throw new ImageMetadataError('WebP senza intestazione RIFF/WEBP.');
  }
  const riffSize = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  const riffEnd = 8 + riffSize;
  if (riffEnd > b.length || riffSize < 4) throw new ImageMetadataError('WebP troncato.');
  const parts: Uint8Array[] = [];
  const removed: string[] = [];
  let i = 12;
  while (i < riffEnd) {
    if (i + 8 > riffEnd) throw new ImageMetadataError('WebP malformato: chunk troncato.');
    const fourcc = ascii(b, i, 4);
    const size = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    const end = i + 8 + size + (size & 1); // padding a lunghezza pari
    if (end > riffEnd) throw new ImageMetadataError('WebP malformato: chunk oltre la fine del file.');
    if (fourcc === 'EXIF' || fourcc === 'XMP ') {
      removed.push(`WEBP:${fourcc.trim()}`);
    } else if (fourcc === 'VP8X' && size >= 1) {
      const chunk = b.slice(i, end); // copia: si modificano i flag
      chunk[8] &= ~(VP8X_FLAG_EXIF | VP8X_FLAG_XMP) & 0xff;
      parts.push(chunk);
    } else {
      parts.push(b.subarray(i, end));
    }
    i = end;
  }
  if (riffEnd < b.length) removed.push('trailer');
  const body = concat(parts);
  const size = body.length + 4; // «WEBP» + chunk
  const header = Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff,
    0x57, 0x45, 0x42, 0x50,
  ]);
  return { bytes: concat([header, body]), removed, orientation: null };
}
