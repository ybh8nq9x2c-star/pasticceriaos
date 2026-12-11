// =============================================================================
// modules/fiscal/xml.ts — lettore XML minimo per la fattura elettronica. PURO.
//
// Legge solo ciò che serve a FatturaPA: elementi, attributi, testo, CDATA.
// Per sicurezza RIFIUTA ogni DOCTYPE/ENTITY (niente entità esterne o espansioni):
// una fattura elettronica valida non ne contiene. I prefissi di namespace sono
// tolti dai nomi (`p:FatturaElettronica` → `FatturaElettronica`).
// =============================================================================

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Testo diretto dell'elemento (senza quello dei figli), già decodificato. */
  text: string;
}

export class XmlError extends Error {
  constructor(message: string) { super(message); this.name = 'XmlError'; }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff || code === 0) throw new XmlError('Riferimento a carattere non valido.');
      return String.fromCodePoint(code);
    }
    const named = NAMED[ref];
    if (named === undefined) throw new XmlError(`Entità «${whole}» non ammessa.`);
    return named;
  });
}

const local = (qname: string) => { const i = qname.indexOf(':'); return i < 0 ? qname : qname.slice(i + 1); };

/** Decodifica i byte secondo la codifica dichiarata (UTF-8 se assente). */
export function decodeXmlBytes(bytes: Uint8Array): string {
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const head = new TextDecoder('latin1').decode(bytes.subarray(start, start + 200));
  const m = /^\s*<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head);
  const declared = (m?.[1] ?? 'utf-8').toLowerCase();
  const encoding = declared === 'utf8' ? 'utf-8' : declared;
  try {
    return new TextDecoder(encoding, { fatal: encoding === 'utf-8' }).decode(bytes.subarray(start));
  } catch {
    // Dichiarato UTF-8 ma scritto in Windows-1252: succede nei file esportati da vecchi gestionali.
    return new TextDecoder('windows-1252').decode(bytes.subarray(start));
  }
}

const MAX_DEPTH = 64;
const MAX_NODES = 200_000;

export function parseXml(source: string): XmlNode {
  if (/<!DOCTYPE/i.test(source) || /<!ENTITY/i.test(source)) {
    throw new XmlError('Il file contiene una dichiarazione DOCTYPE/ENTITY: non è una fattura elettronica valida e non viene letto.');
  }
  const s = source;
  let i = 0;
  let nodes = 0;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      if (s.slice(i).trim() !== '' && stack.length === 0 && root) break;
      if (s.slice(i).trim() !== '') throw new XmlError('Testo fuori dagli elementi.');
      break;
    }
    if (lt > i && stack.length > 0) stack[stack.length - 1].text += decodeEntities(s.slice(i, lt));
    else if (lt > i && s.slice(i, lt).trim() !== '') throw new XmlError('Testo fuori dagli elementi.');

    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end < 0) throw new XmlError('Commento non chiuso.');
      i = end + 3; continue;
    }
    if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      if (end < 0) throw new XmlError('Sezione CDATA non chiusa.');
      if (stack.length === 0) throw new XmlError('CDATA fuori dagli elementi.');
      stack[stack.length - 1].text += s.slice(lt + 9, end);
      i = end + 3; continue;
    }
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      if (end < 0) throw new XmlError('Istruzione di elaborazione non chiusa.');
      i = end + 2; continue;
    }
    if (s.startsWith('<!', lt)) throw new XmlError('Dichiarazione non ammessa nel file.');

    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) throw new XmlError('Elemento non chiuso.');
    const inner = s.slice(lt + 1, gt);

    if (inner[0] === '/') {
      const name = local(inner.slice(1).trim());
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlError(`Chiusura inattesa: </${name}>.`);
      i = gt + 1; continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) throw new XmlError('Nome di elemento mancante.');
    const node: XmlNode = { name: local(nameMatch[1]), attrs: {}, children: [], text: '' };
    const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(body.slice(nameMatch[1].length))) !== null) node.attrs[local(a[1])] = decodeEntities(a[2] ?? a[3] ?? '');
    if (++nodes > MAX_NODES) throw new XmlError('Il file è troppo grande per essere letto.');

    if (stack.length > 0) stack[stack.length - 1].children.push(node);
    else if (root) throw new XmlError('Più di un elemento radice.');
    else root = node;
    if (!selfClosing) {
      stack.push(node);
      if (stack.length > MAX_DEPTH) throw new XmlError('Struttura troppo profonda.');
    }
    i = gt + 1;
  }
  if (stack.length > 0) throw new XmlError(`Elemento <${stack[stack.length - 1].name}> non chiuso.`);
  if (!root) throw new XmlError('Il file non contiene XML.');
  return root;
}

export const child = (node: XmlNode | null | undefined, name: string): XmlNode | null =>
  node?.children.find((c) => c.name === name) ?? null;
export const children = (node: XmlNode | null | undefined, name: string): XmlNode[] =>
  node?.children.filter((c) => c.name === name) ?? [];
/** Testo dell'elemento al percorso dato, senza spazi ai bordi; null se manca o è vuoto. */
export function textAt(node: XmlNode | null | undefined, ...path: string[]): string | null {
  let cur: XmlNode | null = node ?? null;
  for (const name of path) cur = child(cur, name);
  const t = cur?.text.trim() ?? '';
  return t === '' ? null : t;
}
