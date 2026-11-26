import { describe, it, expect } from 'vitest';
import {
  MAX_UPLOAD_BYTES,
  looksLikeMarkup,
  normalizeDeclaredType,
  sniffUploadType,
  validateUpload,
} from '../upload-validation';

const bytes = (...b: number[]) => new Uint8Array(b);
const ascii = (s: string) => new TextEncoder().encode(s);

const PDF = ascii('%PDF-1.7\n%\xe2\xe3');
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d);
const WEBP = new Uint8Array([...ascii('RIFF'), 0x24, 0x00, 0x00, 0x00, ...ascii('WEBPVP8 ')]);

describe('sniffUploadType (magic byte)', () => {
  it('riconosce PDF, JPEG, PNG, WebP', () => {
    expect(sniffUploadType(PDF)).toBe('application/pdf');
    expect(sniffUploadType(JPEG)).toBe('image/jpeg');
    expect(sniffUploadType(PNG)).toBe('image/png');
    expect(sniffUploadType(WEBP)).toBe('image/webp');
  });

  it('non scambia un RIFF non WebP (es. WAV) per immagine', () => {
    const wav = new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVEfmt ')]);
    expect(sniffUploadType(wav)).toBeNull();
  });

  it('null su contenuti troppo corti o sconosciuti', () => {
    expect(sniffUploadType(bytes(0xff, 0xd8))).toBeNull();
    expect(sniffUploadType(ascii('GIF89a'))).toBeNull();
    expect(sniffUploadType(new Uint8Array())).toBeNull();
  });
});

describe('looksLikeMarkup', () => {
  it('riconosce SVG/HTML anche dopo BOM e spazi', () => {
    expect(looksLikeMarkup(ascii('<svg xmlns='))).toBe(true);
    expect(looksLikeMarkup(ascii('  \n<!doctype html>'))).toBe(true);
    expect(looksLikeMarkup(new Uint8Array([0xef, 0xbb, 0xbf, ...ascii('<?xml')]))).toBe(true);
    expect(looksLikeMarkup(PDF)).toBe(false);
  });
});

describe('normalizeDeclaredType', () => {
  it('normalizza alias e parametri', () => {
    expect(normalizeDeclaredType('image/jpg')).toBe('image/jpeg');
    expect(normalizeDeclaredType('IMAGE/PJPEG')).toBe('image/jpeg');
    expect(normalizeDeclaredType('application/pdf; charset=binary')).toBe('application/pdf');
    expect(normalizeDeclaredType(undefined)).toBe('');
  });
});

describe('validateUpload', () => {
  const ok = (head: Uint8Array, declaredType: string) => validateUpload({ head, declaredType, size: 1000 });

  it('accetta i quattro formati coerenti e decide estensione dal contenuto', () => {
    expect(ok(PDF, 'application/pdf')).toEqual({ ok: true, type: 'application/pdf', extension: 'pdf' });
    expect(ok(JPEG, 'image/jpeg')).toEqual({ ok: true, type: 'image/jpeg', extension: 'jpg' });
    expect(ok(JPEG, 'image/jpg')).toMatchObject({ ok: true, type: 'image/jpeg' });
    expect(ok(PNG, 'image/png')).toMatchObject({ ok: true, extension: 'png' });
    expect(ok(WEBP, 'image/webp')).toMatchObject({ ok: true, extension: 'webp' });
  });

  it('rifiuta file vuoto e oltre il limite', () => {
    expect(validateUpload({ head: PDF, declaredType: 'application/pdf', size: 0 })).toMatchObject({ ok: false, reason: 'empty' });
    expect(
      validateUpload({ head: PDF, declaredType: 'application/pdf', size: MAX_UPLOAD_BYTES + 1 }),
    ).toMatchObject({ ok: false, reason: 'too_large' });
  });

  it('rifiuta il tipo dichiarato vuoto (prima veniva accettato come PDF)', () => {
    expect(ok(PDF, '')).toMatchObject({ ok: false, reason: 'missing_type' });
  });

  it('rifiuta un tipo dichiarato non coerente con il contenuto', () => {
    expect(ok(JPEG, 'application/pdf')).toMatchObject({ ok: false, reason: 'type_mismatch' });
    expect(ok(PDF, 'image/png')).toMatchObject({ ok: false, reason: 'type_mismatch' });
  });

  it('rifiuta SVG e HTML, anche travestiti da PDF o immagine', () => {
    expect(ok(ascii('<svg onload=alert(1)>'), 'image/svg+xml')).toMatchObject({ ok: false, reason: 'active_content' });
    expect(ok(ascii('<html><script>'), 'text/html')).toMatchObject({ ok: false, reason: 'active_content' });
    expect(ok(ascii('<svg onload=alert(1)>'), 'image/png')).toMatchObject({ ok: false, reason: 'active_content' });
    expect(ok(ascii('<!doctype html>'), 'application/pdf')).toMatchObject({ ok: false, reason: 'active_content' });
  });

  it('rifiuta formati non ammessi e contenuti non riconosciuti', () => {
    expect(ok(ascii('GIF89a......'), 'image/gif')).toMatchObject({ ok: false, reason: 'unsupported_type' });
    expect(ok(ascii('PK\x03\x04......'), 'application/pdf')).toMatchObject({ ok: false, reason: 'unrecognized_content' });
  });

  it('ogni rifiuto ha un messaggio da mestiere', () => {
    const v = ok(PDF, '');
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.message).toMatch(/PDF|foto/);
  });
});
