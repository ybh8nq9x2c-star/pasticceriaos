// Pre-V7 — rimozione dei metadati dalle foto. Le immagini di base sono minime e
// SENZA metadati (4×2 px, generate una volta e incorporate qui); EXIF con GPS,
// XMP, IPTC, testo e trailer li costruisce il test, byte per byte.
import { describe, expect, it } from 'vitest';
import {
  ImageMetadataError,
  minimalExifOrientationSegment,
  readExifOrientation,
  stripImageMetadata,
} from '@/lib/image-metadata';
import { prepareUpload } from '@/lib/upload-validation';

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
const BASE_JPEG = b64(
  '/9j/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAACAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAbEAACAwEBAQAAAAAAAAAAAAABAgADBBEFQf/EABUBAQEAAAAAAAAAAAAAAAAAAAIF/8QAGREAAQUAAAAAAAAAAAAAAAAAAAEDMpGx/9oADAMBAAIRAxEAPwCT6OvRmbKue+2kPlpdhW5XrFB0nn2IiTHZVgkP/9k=',
);
const BASE_PNG = b64(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVQImWP4z8DAAMb/QSSYbmho4BKRAwB9iAm16xXouAAAAABJRU5ErkJggg==',
);
const BASE_WEBP = b64('UklGRkQAAABXRUJQVlA4TDcAAAAvA0AAAD9AmG20QZzl+X+nQSZtk79+Z38E2TYbyd3u77D5DxCJOIRkzXcQCJCxGQNOXIjof2ADAA==');

// ── costruttori ──────────────────────────────────────────────────────────────

const enc = (s: string) => Uint8Array.from(Buffer.from(s, 'latin1'));
function cat(...parts: Uint8Array[]): Uint8Array {
  return Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))));
}
/** Il buffer contiene la sequenza? */
function has(hay: Uint8Array, needle: Uint8Array | string): boolean {
  return Buffer.from(hay).indexOf(Buffer.from(typeof needle === 'string' ? enc(needle) : needle)) >= 0;
}

/** Latitudine/longitudine «segrete» scritte nel GPS IFD: non devono sopravvivere. */
const GPS_LAT = [45, 1, 27, 1, 5017, 100]; // 45° 27' 50,17"
const GPS_LON = [9, 1, 11, 1, 3311, 100];

/** TIFF little-endian: IFD0 (Make, Orientation, puntatore GPS) + GPS IFD con lat/long. */
function exifTiff(orientation: number): Uint8Array {
  const buf = new Uint8Array(162);
  const dv = new DataView(buf.buffer);
  buf.set(enc('II'), 0);
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  const entry = (at: number, tag: number, type: number, count: number, value: number, short = false) => {
    dv.setUint16(at, tag, true);
    dv.setUint16(at + 2, type, true);
    dv.setUint32(at + 4, count, true);
    if (short) dv.setUint16(at + 8, value, true);
    else dv.setUint32(at + 8, value, true);
  };
  // IFD0 @8: 3 voci → fine @50
  dv.setUint16(8, 3, true);
  entry(10, 0x010f, 2, 10, 50); // Make → «GPSPhone\0\0» @50
  entry(22, 0x0112, 3, 1, orientation, true);
  entry(34, 0x8825, 4, 1, 60); // GPSInfo → IFD @60
  dv.setUint32(46, 0, true);
  buf.set(enc('GPSPhone\0\0'), 50);
  // GPS IFD @60: 4 voci → fine @114; razionali @114 e @138
  dv.setUint16(60, 4, true);
  entry(62, 0x0001, 2, 2, 0);
  buf.set(enc('N\0'), 70);
  entry(74, 0x0002, 5, 3, 114);
  entry(86, 0x0003, 2, 2, 0);
  buf.set(enc('E\0'), 94);
  entry(98, 0x0004, 5, 3, 138);
  dv.setUint32(110, 0, true);
  GPS_LAT.forEach((v, k) => dv.setUint32(114 + k * 4, v, true));
  GPS_LON.forEach((v, k) => dv.setUint32(138 + k * 4, v, true));
  return buf;
}
const GPS_LAT_BYTES = (() => {
  const b = new Uint8Array(24);
  const dv = new DataView(b.buffer);
  GPS_LAT.forEach((v, k) => dv.setUint32(k * 4, v, true));
  return b;
})();

function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  const len = payload.length + 2;
  return cat(Uint8Array.from([0xff, marker, len >> 8, len & 0xff]), payload);
}
const XMP = enc('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><exif:GPSLatitude>45,27.836N</exif:GPSLatitude></x:xmpmeta>');
const IPTC = enc('Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\x0cCitta: Milano');

/** Foto «da telefono»: EXIF+GPS, XMP, IPTC, commento e un'anteprima in coda con il suo EXIF. */
function phoneJpeg(orientation: number): Uint8Array {
  const exif = jpegSegment(0xe1, cat(enc('Exif\0\0'), exifTiff(orientation)));
  const trailer = cat(Uint8Array.from([0xff, 0xd8]), exif, Uint8Array.from([0xff, 0xd9]));
  return cat(
    BASE_JPEG.subarray(0, 2),
    exif,
    jpegSegment(0xe1, XMP),
    jpegSegment(0xed, IPTC),
    jpegSegment(0xfe, enc('scattata in via Roma 1')),
    BASE_JPEG.subarray(2),
    trailer,
  );
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, data.length);
  head.set(enc(type), 4);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(cat(enc(type), data)));
  return cat(head, data, crc);
}
function phonePng(): Uint8Array {
  const ihdrEnd = 8 + 12 + 13; // firma + IHDR
  return cat(
    BASE_PNG.subarray(0, ihdrEnd),
    pngChunk('eXIf', exifTiff(6)),
    pngChunk('tEXt', enc('Comment\0GPS 45.4639,9.1882')),
    pngChunk('iTXt', cat(enc('XML:com.adobe.xmp\0\0\0\0\0'), XMP)),
    pngChunk('zTXt', enc('Author\0\0x')),
    BASE_PNG.subarray(ihdrEnd),
  );
}

function riffChunk(fourcc: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  head.set(enc(fourcc), 0);
  new DataView(head.buffer).setUint32(4, data.length, true);
  return cat(head, data, data.length & 1 ? Uint8Array.from([0]) : new Uint8Array());
}
function riff(chunks: Uint8Array[]): Uint8Array {
  const body = cat(enc('WEBP'), ...chunks);
  const head = cat(enc('RIFF'), new Uint8Array(4));
  new DataView(head.buffer).setUint32(4, body.length, true);
  return cat(head, body);
}
function vp8x(flags: number): Uint8Array {
  // 4×2 px: larghezza-1 = 3, altezza-1 = 1 (24 bit LE)
  return riffChunk('VP8X', Uint8Array.from([flags, 0, 0, 0, 3, 0, 0, 1, 0, 0]));
}
const VP8L_CHUNK = BASE_WEBP.subarray(12); // l'unico chunk della WebP semplice
function phoneWebp(): Uint8Array {
  return riff([vp8x(0x08 | 0x04), VP8L_CHUNK, riffChunk('EXIF', exifTiff(6)), riffChunk('XMP ', cat(XMP, enc('!')))]);
}

/** Decodifica indipendente con sharp, se installato (dipendenza opzionale di next). */
async function decodeWithSharp(bytes: Uint8Array) {
  try {
    const mod = await import('sharp');
    const sharp = mod.default;
    const img = sharp(Buffer.from(bytes));
    const meta = await img.metadata();
    const pixels = await img.raw().toBuffer();
    return { meta, pixels };
  } catch (e) {
    if (e instanceof Error && /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|Could not load the "sharp"/.test(e.message)) {
      return null;
    }
    throw e;
  }
}

// ── JPEG ─────────────────────────────────────────────────────────────────────

describe('stripImageMetadata — JPEG', () => {
  it('toglie EXIF con GPS, XMP, IPTC, commento e anteprima in coda', () => {
    const input = phoneJpeg(6);
    expect(has(input, GPS_LAT_BYTES)).toBe(true); // il dato c'è davvero
    const r = stripImageMetadata(input, 'image/jpeg');
    expect(has(r.bytes, GPS_LAT_BYTES)).toBe(false);
    for (const leak of ['GPSPhone', 'xmpmeta', 'GPSLatitude', 'Photoshop', 'Milano', 'via Roma']) {
      expect(has(r.bytes, leak), leak).toBe(false);
    }
    expect(r.removed).toEqual(['APP1:Exif', 'APP1:XMP', 'APP13', 'COM', 'trailer']);
  });

  it('conserva l\'orientamento con un APP1 Exif minimo, e il resto byte per byte', () => {
    const r = stripImageMetadata(phoneJpeg(6), 'image/jpeg');
    expect(r.orientation).toBe(6);
    const minimal = minimalExifOrientationSegment(6);
    expect(Buffer.from(r.bytes).equals(Buffer.from(cat(BASE_JPEG.subarray(0, 2), minimal, BASE_JPEG.subarray(2))))).toBe(true);
    expect(readExifOrientation(minimal.subarray(4))).toBe(6);
    expect(minimal.length).toBe(36); // solo il tag Orientation: niente spazio per altro
  });

  it('orientamento 1 (o assente): nessun APP1, il risultato è l\'immagine di base', () => {
    const r = stripImageMetadata(phoneJpeg(1), 'image/jpeg');
    expect(r.orientation).toBeNull();
    expect(Buffer.from(r.bytes).equals(Buffer.from(BASE_JPEG))).toBe(true);
  });

  it('il risultato è un JPEG valido: rianalizzato non ha altro da togliere (idempotente)', () => {
    const once = stripImageMetadata(phoneJpeg(6), 'image/jpeg');
    const twice = stripImageMetadata(once.bytes, 'image/jpeg');
    expect(twice.removed).toEqual(['APP1:Exif']); // solo l'APP1 minimo, che viene riscritto uguale
    expect(Buffer.from(twice.bytes).equals(Buffer.from(once.bytes))).toBe(true);
    expect([...once.bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...once.bytes.subarray(-2)]).toEqual([0xff, 0xd9]);
  });

  it('decodificabile da un decoder indipendente, stessi pixel, orientamento 6, nessun GPS', async () => {
    const out = stripImageMetadata(phoneJpeg(6), 'image/jpeg').bytes;
    const decoded = await decodeWithSharp(out);
    if (!decoded) return; // sharp non installato su questa piattaforma: restano i controlli strutturali
    const base = await decodeWithSharp(BASE_JPEG);
    expect(decoded.meta.format).toBe('jpeg');
    expect([decoded.meta.width, decoded.meta.height]).toEqual([4, 2]);
    expect(decoded.meta.orientation).toBe(6);
    expect(decoded.pixels.equals(base!.pixels)).toBe(true);
    expect(decoded.meta.exif && Buffer.from(decoded.meta.exif).indexOf(Buffer.from([0x25, 0x88])) >= 0).toBeFalsy();
  });

  it('riconosce FF 00 anche a inizio scansione progressiva e rimuove i metadati intermedi', () => {
    const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0xff, 0, 3, 5];
    const expected = Uint8Array.from([0xff, 0xd8, ...scan, ...scan, 0xff, 0xd9]);
    const file = Uint8Array.from([0xff, 0xd8, ...scan, 0xff, 0xfe, 0, 4, 33, 22, ...scan, 0xff, 0xd9]);
    expect(stripImageMetadata(file, 'image/jpeg').bytes).toEqual(expected);
    expect(() => stripImageMetadata(file.subarray(0, -2), 'image/jpeg')).toThrow();
    expect(() => stripImageMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0, ...scan, 0xff, 0xd9]), 'image/jpeg')).toThrow();
  });

  it('JPEG troncato o senza scansione → rifiutato, non archiviato com\'è', () => {
    const input = phoneJpeg(6);
    expect(() => stripImageMetadata(input.subarray(0, 40), 'image/jpeg')).toThrow(ImageMetadataError);
    expect(() => stripImageMetadata(BASE_JPEG.subarray(0, BASE_JPEG.length - 2), 'image/jpeg')).toThrow(/EOI/);
    expect(() => stripImageMetadata(enc('not a jpeg'), 'image/jpeg')).toThrow(ImageMetadataError);
  });
});

// ── PNG ──────────────────────────────────────────────────────────────────────

describe('stripImageMetadata — PNG', () => {
  it('toglie eXIf, tEXt, iTXt, zTXt: il risultato è l\'immagine di base', async () => {
    const input = phonePng();
    expect(has(input, GPS_LAT_BYTES)).toBe(true);
    const r = stripImageMetadata(input, 'image/png');
    expect(r.removed).toEqual(['PNG:eXIf', 'PNG:tEXt', 'PNG:iTXt', 'PNG:zTXt']);
    expect(has(r.bytes, GPS_LAT_BYTES)).toBe(false);
    expect(has(r.bytes, '45.4639')).toBe(false);
    expect(Buffer.from(r.bytes).equals(Buffer.from(BASE_PNG))).toBe(true);
    expect(r.orientation).toBeNull(); // perdita accettata e documentata

    const decoded = await decodeWithSharp(r.bytes);
    if (decoded) {
      expect(decoded.meta.format).toBe('png');
      expect([decoded.meta.width, decoded.meta.height]).toEqual([4, 2]);
      expect(decoded.meta.exif).toBeUndefined();
    }
  });

  it('PNG senza IEND o con chunk oltre la fine → rifiutato', () => {
    expect(() => stripImageMetadata(BASE_PNG.subarray(0, BASE_PNG.length - 12), 'image/png')).toThrow(/IEND/);
    expect(() => stripImageMetadata(BASE_PNG.subarray(0, 30), 'image/png')).toThrow(ImageMetadataError);
  });
});

// ── WebP ─────────────────────────────────────────────────────────────────────

describe('stripImageMetadata — WebP', () => {
  it('toglie EXIF e XMP, azzera i flag VP8X, ricalcola la dimensione RIFF', async () => {
    const input = phoneWebp();
    expect(has(input, GPS_LAT_BYTES)).toBe(true);
    const r = stripImageMetadata(input, 'image/webp');
    expect(r.removed).toEqual(['WEBP:EXIF', 'WEBP:XMP']);
    expect(has(r.bytes, GPS_LAT_BYTES)).toBe(false);
    expect(has(r.bytes, 'xmpmeta')).toBe(false);
    const expected = riff([vp8x(0), VP8L_CHUNK]);
    expect(Buffer.from(r.bytes).equals(Buffer.from(expected))).toBe(true);
    expect(new DataView(r.bytes.buffer).getUint32(4, true)).toBe(r.bytes.length - 8);

    const decoded = await decodeWithSharp(r.bytes);
    if (decoded) {
      const base = await decodeWithSharp(BASE_WEBP);
      expect(decoded.meta.format).toBe('webp');
      expect([decoded.meta.width, decoded.meta.height]).toEqual([4, 2]);
      expect(decoded.meta.exif).toBeUndefined();
      expect(decoded.pixels.equals(base!.pixels)).toBe(true);
    }
  });

  it('WebP semplice senza metadati: invariato', () => {
    const r = stripImageMetadata(BASE_WEBP, 'image/webp');
    expect(r.removed).toEqual([]);
    expect(Buffer.from(r.bytes).equals(Buffer.from(BASE_WEBP))).toBe(true);
  });

  it('chunk oltre la fine del RIFF → rifiutato', () => {
    const bad = Uint8Array.from(phoneWebp());
    new DataView(bad.buffer).setUint32(16, 0xffff, true); // dimensione VP8X assurda
    expect(() => stripImageMetadata(bad, 'image/webp')).toThrow(ImageMetadataError);
  });
});

// ── prepareUpload: il corpo che arriva allo storage ──────────────────────────

describe('prepareUpload (lib/upload-validation)', () => {
  const file = (bytes: Uint8Array, type: string) => new File([Buffer.from(bytes)], 'x', { type });

  it('foto JPEG: corpo senza GPS, tipo ed estensione dal contenuto', async () => {
    const r = await prepareUpload(file(phoneJpeg(6), 'image/jpeg'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.type).toBe('image/jpeg');
    expect(r.extension).toBe('jpg');
    expect(has(r.body, GPS_LAT_BYTES)).toBe(false);
    expect(r.metadataRemoved).toContain('APP1:Exif');
  });

  it('PNG e WebP: ripuliti', async () => {
    for (const [bytes, type] of [[phonePng(), 'image/png'], [phoneWebp(), 'image/webp']] as const) {
      const r = await prepareUpload(file(bytes, type));
      expect(r.ok && !has(r.body, GPS_LAT_BYTES)).toBe(true);
    }
  });

  it('PDF: passa invariato', async () => {
    const pdf = enc('%PDF-1.4\n%fake\n%%EOF\n');
    const r = await prepareUpload(file(pdf, 'application/pdf'));
    expect(r.ok && Buffer.from(r.body).equals(Buffer.from(pdf))).toBe(true);
  });

  it('foto che non si riesce a ripulire → rifiuto leggibile (unreadable_image)', async () => {
    const r = await prepareUpload(file(phoneJpeg(6).subarray(0, 60), 'image/jpeg'));
    expect(r).toMatchObject({ ok: false, reason: 'unreadable_image' });
  });

  it('le regole V2 restano: tipo incoerente rifiutato prima di leggere il resto', async () => {
    const r = await prepareUpload(file(phoneJpeg(6), 'image/png'));
    expect(r).toMatchObject({ ok: false, reason: 'type_mismatch' });
  });
});
