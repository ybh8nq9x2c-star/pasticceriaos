// =============================================================================
// modules/goods-receipts/supplier-names.ts — il fornitore di un DDT, dal foglio e dalle risposte.
//
// Puro (nessuna query): lo usano la lettura della foto (canale), la pratica (chat) e la precompilazione di
// «Aggiungi fornitore» (app).
//   • `senderName`: il MITTENTE dall'intestazione. Mai il contatore di pagina («1 di 1», «Pagina 1 di 2»), mai
//     un'etichetta del documento, mai il destinatario («Spett.le», «Destinatario», «Cliente»). Con la forma
//     societaria (S.r.l., S.p.A., …) il nome è sicuro; senza, si prende solo una riga che sembra un nome.
//   • `usableSupplierName`: lo stesso filtro su un nome già salvato (le pratiche aperte prima di questa
//     correzione portano «1 di 1»): un nome non valido diventa «non leggibile», mai un nome inventato.
//   • `matchSuppliers`: un nome detto o letto contro l'anagrafica, a meno di maiuscole, punteggiatura, forme
//     societarie e refusi (S.r.I.). `exact` = stesso nome; `close` = indizio da proporre, mai da collegare da solo.
//   • `ordinalOf`: «il primo», «è il secondo», «3» contro l'elenco MOSTRATO in quella domanda.
// =============================================================================

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** «1 di 1», «Pagina 1 di 2», «Pag. 2/3», «Foglio 1 di 1», «Page 1 of 2». */
export function isPageMarker(text: string): boolean {
  return /^(?:(?:pag(?:ina|\.)?|foglio|page|p\.)\s*)?n?\.?\s*\d{1,3}\s*(?:di|\/|of|su)\s*\d{1,3}\.?$/iu.test(text.trim());
}

const LEGAL_FORM = /(?<![\p{L}])(?:s\.?\s?r\.?\s?l\.?\s?s?\.?|s\.?\s?r\.?\s?i\.?|s\.?\s?p\.?\s?a\.?|s\.?\s?n\.?\s?c\.?|s\.?\s?a\.?\s?s\.?|s\.?\s?c\.?\s?a\.?\s?r\.?\s?l\.?|soc(?:ieta|ietà)?\.?\s+coop(?:erativa)?\.?(?:\s+a\s+r\.?\s?l\.?)?|coop(?:erativa)?\.?|ltd\.?|gmbh)(?![\p{L}])/iu;
const RECIPIENT = /(?<![\p{L}])(?:spett(?:\.?le|abile)?|destinatari[oa]|destinazione|luogo\s+di\s+(?:destinazione|consegna)|consegnare\s+a|cliente|intestatari[oa]|cessionari[oa]|committente|merce\s+destinata)(?![\p{L}])/iu;
const SENDER_LABEL = /^\s*(?:mittente|cedente|fornitore|vettore\s+mittente)\s*[:.]?\s*/iu;
const DOC_LABEL = /(?<![\p{L}])(?:d\.?\s?d\.?\s?t\.?|documento|bolla|fattura|numero|n\.|nr\.?|data|pagina|pag\.|trasporto|causale|codice|cod\.)(?![\p{L}])/iu;
const ADDRESS = /(?<![\p{L}])(?:via|viale|v\.le|piazza|p\.zza|corso|c\.so|strada|loc(?:alit[aà])?\.?|frazione|cap|tel(?:efono|\.)?|fax|cell(?:ulare|\.)?|p(?:artita|\.)?\s*i\.?v\.?a|c\.?\s?f\.?|codice\s+fiscale|e-?mail|pec|www|http|iban|sdi|rea|cap\.?\s+soc)(?![\p{L}])|@/iu;

const COLUMN = /(?<![\p{L}])(?:descrizione|articolo|quantit[aà]|q\.?\s?t[aà]|u\.?\s?m\.?|prezzo|importo|lotto|scadenza|sconto|colli|codice|cod\.)(?![\p{L}])/giu;
/** Una riga di intestazione della tabella (almeno tre nomi di colonna). */
const TABLE_HEADER = { test: (line: string) => (line.match(COLUMN) ?? []).length >= 3 };

/** Un pezzo di riga che può essere un nome di fornitore (senza contare la forma societaria). */
function plausibleName(segment: string): boolean {
  const t = segment.trim();
  if (t.length < 3 || t.length > 120 || isPageMarker(t)) return false;
  if (DOC_LABEL.test(t) || ADDRESS.test(t) || RECIPIENT.test(t) || /\[.*?\]/u.test(t)) return false;
  if (/\d{3,}/u.test(t)) return false;
  return (t.match(/\p{L}/gu) ?? []).length >= 3;
}

/** Il nome fino alla forma societaria compresa («ACME S.r.l. - Via …» → «ACME S.r.l.»). */
function nameWithForm(segment: string): string | null {
  const m = LEGAL_FORM.exec(segment);
  if (!m) return null;
  const before = segment.slice(0, m.index).replace(/^[\s,.;:–-]+|[\s,;:–-]+$/gu, '').trim();
  if (!plausibleName(before)) return null;
  return `${before} ${m[0].trim()}`.trim();
}

/**
 * 100 — Il mittente stampato nell'intestazione, o null se non si legge con certezza. Righe e pezzi di riga
 * (separati da « - », «|», spazi larghi) in ordine; il blocco del destinatario (l'etichetta e la riga che la
 * segue quando l'etichetta è sola) non conta. Prima un nome con forma societaria, poi una riga che sembra un nome.
 */
export function senderName(lines: readonly string[]): string | null {
  const withForm: string[] = [];
  const plain: string[] = [];
  let senderColumn: { index: number; columns: number } | null = null;
  let skipNext = false;
  let titled = false;
  for (const raw of lines.slice(0, 16)) {
    const line = raw.trim();
    if (!line) { skipNext = false; continue; }
    // L'intestazione della tabella degli articoli chiude l'intestazione del documento.
    if (TABLE_HEADER.test(line)) break;
    // Anche dopo il titolo, «Mittente» può intestare una colonna. Allineare
    // solo colonne esplicite e complete, mai scorrere sul destinatario.
    const cells = line.split(/\s*\|\s*|\t+|\s{3,}/u).map(s => s.trim());
    if (senderColumn) {
      const { index, columns }: { index: number; columns: number } = senderColumn;
      senderColumn = null;
      const name = cells[index];
      if (cells.length === columns && name && !RECIPIENT.test(name) && !SENDER_LABEL.test(name)) {
        const found = nameWithForm(name) ?? (plausibleName(name) ? name : null);
        if (found) return found;
      }
      if (columns > 1 || !RECIPIENT.test(line)) continue;
    }
    const label = cells.findIndex(s => SENDER_LABEL.test(s) && !s.replace(SENDER_LABEL, '').trim());
    if (label >= 0 && (cells.length === 1 || cells.some(s => RECIPIENT.test(s)))) {
      senderColumn = { index: label, columns: cells.length };
      skipNext = false;
      continue;
    }
    const segments = line.split(/\s+[-–·]\s+|\s*\|\s*|\s{3,}|\t+/u).map((s) => s.trim()).filter(Boolean);
    const recipientLine = skipNext;
    skipNext = false;
    let recipientFromHere = false;
    for (const seg of segments) {
      if (RECIPIENT.test(seg)) {
        // «Destinatario:» da solo: anche la riga dopo è del destinatario.
        if (segments.length === 1 && seg.replace(RECIPIENT, '').replace(/[\s:.,]/gu, '').length === 0) skipNext = true;
        recipientFromHere = true;
        continue;
      }
      if (recipientLine || recipientFromHere) continue;
      const labeled = SENDER_LABEL.test(seg) ? seg.replace(SENDER_LABEL, '') : null;
      if (labeled && labeled.includes(',')) {
        const first = labeled.slice(0, labeled.indexOf(',')).trim();
        const rest = labeled.slice(labeled.indexOf(',') + 1).trim();
        if (plausibleName(first) && ADDRESS.test(rest.split(',')[0])) return first;
      }
      const candidate = labeled ?? seg;
      const formed = nameWithForm(candidate);
      if (formed) { withForm.push(formed); continue; }
      if (labeled !== null && plausibleName(labeled)) { withForm.push(labeled.trim()); continue; }
      // Un nome senza forma societaria vale solo prima del titolo del documento («DDT», «Documento di trasporto»).
      if (!titled && plausibleName(candidate)) plain.push(candidate);
    }
    if (DOC_LABEL.test(line)) titled = true;
  }
  return (withForm[0] ?? plain[0] ?? null)?.slice(0, 200) ?? null;
}

/** Un nome nell'indirizzo di consegna non identifica il fornitore. */
export function unnamedSenderHeader(lines: readonly string[]): string[] {
  const header: string[] = [];
  for (const line of lines.slice(0, 10)) {
    if (TABLE_HEADER.test(line) || RECIPIENT.test(line)) break;
    header.push(line);
  }
  return header;
}

/** Un nome già salvato (anche da una pratica di prima), se è davvero un nome: altrimenti null («non leggibile»). */
export function usableSupplierName(name: string | null | undefined): string | null {
  const t = (name ?? '').trim();
  if (!t || /(?<![\p{L}])(?:non\s+leggibile|illeggibile|sconosciut[oa]|n\.?\s?d\.?)(?![\p{L}])/iu.test(t)) return null;
  if (nameWithForm(t)) return t;
  return plausibleName(t) ? t : null;
}

/** Chiave di confronto: senza accenti, maiuscole, punteggiatura e forma societaria (anche il refuso «S.r.I.»). */
export function supplierKey(name: string): string {
  let t = strip(name);
  for (let i = 0; i < 3; i++) t = t.replace(new RegExp(LEGAL_FORM.source, 'giu'), ' ');
  return t.replace(/&/gu, ' e ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' ');
}

/** Ciò che resta di una risposta tolte le parole di contorno: «Il fornitore è ACME S.r.l.» → «ACME S.r.l.». */
export function spokenSupplier(reply: string): string {
  let t = reply.trim().replace(/[.!?…]+$/u, '').trim();
  const lead = /^(?:(?:ok|okay|allora|s[iì]|no)[,\s]+)?(?:(?:il|lo|la)\s+fornitore\s+(?:è|e'|e|era|sarebbe|si chiama)|(?:è|e'|era)(?:\s+(?:il\s+fornitore|di|da))?|fornitore\s*[:=]|si\s+tratta\s+di|collega(?:lo|la|re)?\s+(?:a|con|al)|viene\s+da|arriva\s+da|da)\s+/iu;
  for (let i = 0; i < 3; i++) {
    const next = t.replace(lead, '').trim();
    if (next === t) break;
    t = next;
  }
  return t.replace(/^[«"'“]+|[»"'”]+$/gu, '').trim();
}

const ORDINALS: Record<string, number> = {
  primo: 0, prima: 0, secondo: 1, seconda: 1, terzo: 2, terza: 2, quarto: 3, quarta: 3, quinto: 4, quinta: 4,
  sesto: 5, sesta: 5, settimo: 6, settima: 6, ottavo: 7, ottava: 7, ultimo: -1, ultima: -1,
};
/** «il primo», «è il secondo», «l'ultimo», «2», «il 3»: posizione nell'elenco mostrato (0 = primo, -1 = ultimo). */
export function ordinalOf(reply: string): number | null {
  const t = strip(reply.trim().replace(/[.!?…]+$/u, '')).replace(/^(?:e|e'|è)\s+/u, '').replace(/^(?:il|la|lo|l')\s*/u, '');
  const word = /^(primo|prima|secondo|seconda|terzo|terza|quarto|quarta|quinto|quinta|sesto|sesta|settimo|settima|ottavo|ottava|ultimo|ultima)(?:\s+(?:fornitore|della lista|dell'elenco|in elenco|nell'elenco))?$/u.exec(t);
  if (word) return ORDINALS[word[1]];
  const n = /^(?:numero\s+|n\.?\s*)?(\d{1,2})$/u.exec(t);
  return n && Number(n[1]) >= 1 ? Number(n[1]) - 1 : null;
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}
const sameWord = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && distance(a, b) <= 1);

/**
 * Un nome (detto o letto) contro i fornitori: `exact` con la stessa chiave; altrimenti `close` quando tutte le
 * parole del nome detto (almeno una di 3+ lettere) stanno nel fornitore, o tutte quelle del fornitore nel detto,
 * a meno di una lettera nelle parole lunghe. `close` si propone e si conferma, non si collega da solo.
 */
export function matchSuppliers<T extends { name: string }>(said: string, suppliers: readonly T[]): { exact: T[]; close: T[] } {
  const key = supplierKey(spokenSupplier(said));
  if (!key || !key.split(' ').some((w) => w.length >= 3)) return { exact: [], close: [] };
  const exact = suppliers.filter((s) => supplierKey(s.name) === key);
  if (exact.length > 0) return { exact, close: [] };
  const words = key.split(' ');
  const close = suppliers.filter((s) => {
    const theirs = supplierKey(s.name).split(' ').filter(Boolean);
    if (theirs.length === 0) return false;
    const within = (xs: string[], ys: string[]) => xs.every((x) => ys.some((y) => sameWord(x, y)));
    return within(words, theirs) || (within(theirs, words) && theirs.some((w) => w.length >= 3));
  });
  return { exact: [], close };
}
