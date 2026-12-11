// =============================================================================
// modules/fiscal/p7m.ts — estrae l'XML da una fattura firmata CAdES (.xml.p7m). PURO.
//
// Un .p7m è una busta CMS SignedData (RFC 5652) in DER/BER, a volte in Base64.
// Qui si estrae SOLO il contenuto (eContent). La firma NON viene verificata:
// chi importa lo sa dall'esito («firma non verificata»). La validità della
// fattura la garantisce il Sistema di Interscambio che l'ha consegnata.
// =============================================================================

export class P7mError extends Error {
  constructor(message: string) { super(message); this.name = 'P7mError'; }
}

interface Tlv { tag: number; constructed: boolean; start: number; end: number; next: number; indefinite: boolean }

function readTlv(b: Uint8Array, at: number): Tlv {
  if (at + 2 > b.length) throw new P7mError('Busta firmata troncata.');
  const tag = b[at];
  if ((tag & 0x1f) === 0x1f) throw new P7mError('Struttura della busta firmata non riconosciuta.');
  let p = at + 1;
  const first = b[p++];
  if (first === 0x80) return { tag, constructed: true, start: p, end: -1, next: -1, indefinite: true };
  let len = first;
  if (first & 0x80) {
    const n = first & 0x7f;
    if (n === 0 || n > 4 || p + n > b.length) throw new P7mError('Lunghezza non valida nella busta firmata.');
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[p++];
  }
  if (p + len > b.length) throw new P7mError('Busta firmata troncata.');
  return { tag, constructed: (tag & 0x20) !== 0, start: p, end: p + len, next: p + len, indefinite: false };
}

const isEoc = (b: Uint8Array, at: number) => b[at] === 0 && b[at + 1] === 0;

/** Figli di un elemento costruito (lunghezza definita o indefinita); ritorna anche dove finisce. */
function kids(b: Uint8Array, t: Tlv, depth = 0): { items: Tlv[]; end: number } {
  if (depth > 32) throw new P7mError('Busta firmata troppo annidata.');
  const items: Tlv[] = [];
  let p = t.start;
  for (;;) {
    if (t.indefinite) { if (p + 2 > b.length) throw new P7mError('Busta firmata troncata.'); if (isEoc(b, p)) return { items, end: p + 2 }; }
    else if (p >= t.end) return { items, end: t.end };
    const c = readTlv(b, p);
    if (c.indefinite) { const inner = kids(b, c, depth + 1); c.end = inner.end - 2; c.next = inner.end; }
    items.push(c);
    p = c.next;
  }
}

function octets(b: Uint8Array, t: Tlv, out: Uint8Array[], depth = 0): void {
  if (!t.constructed) { out.push(b.subarray(t.start, t.end)); return; }
  for (const c of kids(b, t, depth + 1).items) {
    if ((c.tag & 0x1f) !== 0x04) throw new P7mError('Contenuto della busta firmata non riconosciuto.');
    octets(b, c, out, depth + 1);
  }
}

function fromBase64IfNeeded(bytes: Uint8Array): Uint8Array {
  if (bytes[0] === 0x30) return bytes; // DER/BER: inizia con SEQUENCE
  const text = new TextDecoder('latin1').decode(bytes).replace(/-----[A-Z0-9 ]+-----/g, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(text)) throw new P7mError('Il file .p7m non è una busta firmata leggibile.');
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}

const OID_SIGNED_DATA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];

/** Contenuto firmato (i byte dell'XML) di un file .p7m. */
export function extractP7mContent(input: Uint8Array): Uint8Array {
  const b = fromBase64IfNeeded(input);
  const top = readTlv(b, 0);
  if (top.tag !== 0x30) throw new P7mError('Il file .p7m non è una busta firmata.');
  const [oid, wrapped] = kids(b, top).items;
  if (!oid || oid.tag !== 0x06 || !wrapped || OID_SIGNED_DATA.some((v, k) => b[oid.start + k] !== v)) {
    throw new P7mError('Il file .p7m non contiene dati firmati (SignedData).');
  }
  const [signedData] = kids(b, wrapped).items;
  if (!signedData || signedData.tag !== 0x30) throw new P7mError('Struttura della busta firmata non riconosciuta.');
  const encap = kids(b, signedData).items[2];
  if (!encap || encap.tag !== 0x30) throw new P7mError('Struttura della busta firmata non riconosciuta.');
  const content = kids(b, encap).items[1];
  if (!content) throw new P7mError('La busta firmata non contiene il documento (firma separata).');
  const [octetString] = kids(b, content).items;
  if (!octetString || (octetString.tag & 0x1f) !== 0x04) throw new P7mError('Contenuto della busta firmata non riconosciuto.');
  const parts: Uint8Array[] = [];
  octets(b, octetString, parts);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export const looksLikeP7m = (fileName: string, bytes: Uint8Array): boolean =>
  /\.p7m$/i.test(fileName) || (bytes[0] === 0x30 && bytes[1] !== 0x3f);
