// =============================================================================
// modules/whatsapp/resolve.ts — abbinamento dei nomi detti nel messaggio ai
// record dell'organizzazione (ricette, ingredienti, fornitori). PURO.
//
// Regola: un abbinamento vale solo se è UNIVOCO. Due candidati plausibili
// restano due candidati (il chiamante chiede di scegliere); un nome seguito da
// una caratteristica che il catalogo non conosce («cornetti senza zucchero»
// con a catalogo solo «Cornetti») viene segnalato, non accorciato in silenzio.
// Mai un abbinamento «al più simile»: per i fornitori è il divieto del canale.
// =============================================================================
import { fold, nearWord, numberWord, sameWord, STOPWORDS, unitOf, type Token } from './language';

export interface Ref {
  id: string;
  name: string;
}

export interface Mention<T extends Ref> {
  ref: T;
  start: number;
  end: number;
  /** Tutte le parole del nome sono nel messaggio. */
  full: boolean;
  /** Almeno una parola è stata abbinata correggendo un refuso. */
  fuzzy: boolean;
  /** Caratteristica detta dopo il nome e assente dal catalogo (es. «senza zucchero»). */
  qualifier: string | null;
}

export interface Ambiguity<T extends Ref> {
  start: number;
  end: number;
  said: string;
  candidates: T[];
}

export interface MentionResult<T extends Ref> {
  mentions: Mention<T>[];
  ambiguous: Ambiguity<T>[];
}

function nameTokens(name: string): string[] {
  return fold(name).split(/[^\p{L}\d]+/u).filter((part) => part && !STOPWORDS.has(part));
}

interface Hit { matched: number; end: number; fuzzy: boolean }

function matchAt(tokens: readonly Token[], start: number, parts: readonly string[], skip: ReadonlySet<number>): Hit | null {
  let at = start;
  let matched = 0;
  let fuzzy = false;
  let end = start;
  for (const part of parts) {
    // Preposizioni e articoli del messaggio non fanno parte del nome.
    while (matched > 0 && at < tokens.length && tokens[at].kind === 'word' && STOPWORDS.has(tokens[at].norm) && !skip.has(at)) at++;
    const token = tokens[at];
    if (!token || skip.has(at) || token.kind === 'punct' || token.kind === 'hole' || token.kind === 'date') break;
    const isNumberPart = /^\d/u.test(part);
    if (token.kind === 'word' && !isNumberPart) {
      if (sameWord(token.norm, part)) { /* uguale o singolare/plurale */ }
      else if (nearWord(token.norm, part)) fuzzy = true;
      else break;
      if (token.corrected) fuzzy = true;
    } else if (token.norm !== part) break; // cifre e codici: solo identici
    matched++;
    at++;
    end = at;
  }
  return matched > 0 ? { matched, end, fuzzy } : null;
}

const QUALIFIER_LEAD = new Set(['senza', 'con', 'al', 'alla', 'allo', 'ai', 'alle', 'integrale', 'integrali']);

/**
 * Cerca nel messaggio i nomi di `refs`. Per ogni posizione vince il nome con più
 * parole abbinate; a parità un nome scritto esatto batte uno corretto da refuso.
 */
export function findMentions<T extends Ref>(tokens: readonly Token[], refs: readonly T[], skip: ReadonlySet<number> = new Set()): MentionResult<T> {
  const parts = refs.map((ref) => ({ ref, parts: nameTokens(ref.name) })).filter((r) => r.parts.length > 0);
  const mentions: Mention<T>[] = [];
  const ambiguous: Ambiguity<T>[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (skip.has(i) || (token.kind !== 'word' && token.kind !== 'code') || (token.kind === 'word' && STOPWORDS.has(token.norm))) { i++; continue; }
    const hits = parts.map((p) => ({ ...p, hit: matchAt(tokens, i, p.parts, skip) })).filter((p) => p.hit) as
      { ref: T; parts: string[]; hit: Hit }[];
    if (hits.length === 0) { i++; continue; }

    // «Burro centrifugato» è più specifico di «Burro» anche quando si omette
    // il suffisso «82% m.g.». A parità di parole vale sempre la voce completa.
    const fulls = hits.filter((h) => h.hit.matched === h.parts.length);
    const exactLength = Math.max(0, ...fulls.map(h => h.hit.matched));
    const shortLabels = hits.filter(({ ref, parts, hit }) => {
      if (hit.fuzzy || hit.matched < 2 || hit.matched <= exactLength || !ref.name.includes('%')) return false;
      const tail = parts.slice(hit.matched);
      if (tokens[hit.end - 1].kind !== 'num') {
        if (!/^\d+$/u.test(tail[0]) || tokens[hit.end]?.kind === 'num') return false;
        tail.shift();
      }
      return tail.every(part => /^\p{L}$/u.test(part));
    });
    fulls.push(...shortLabels);
    let chosen: { ref: T; parts: string[]; hit: Hit } | null = null;
    let candidates: typeof hits = [];
    if (fulls.length > 0) {
      const best = Math.max(...fulls.map((h) => h.hit.matched));
      let top = fulls.filter((h) => h.hit.matched === best);
      if (top.length > 1 && top.some((h) => !h.hit.fuzzy)) top = top.filter((h) => !h.hit.fuzzy);
      // Un nome più lungo che inizia allo stesso modo ma di cui manca un pezzo
      // non toglie validità al nome completo più corto.
      if (top.length === 1) chosen = top[0];
      else candidates = top;
    } else {
      const best = Math.max(...hits.map((h) => h.hit.matched));
      let top = hits.filter((h) => h.hit.matched === best);
      if (top.length > 1 && top.some((h) => !h.hit.fuzzy)) top = top.filter((h) => !h.hit.fuzzy);
      // Nome detto solo in parte: vale se un solo record comincia così.
      if (top.length === 1) chosen = top[0];
      else candidates = top;
    }

    if (chosen) {
      let qualifier: string | null = null;
      const after = tokens[chosen.hit.end];
      if (chosen.hit.matched === chosen.parts.length && after?.kind === 'word' && QUALIFIER_LEAD.has(after.norm) && !skip.has(chosen.hit.end)) {
        const next = tokens[chosen.hit.end + 1];
        // «Con tre dosi» precisa l’impasto. «Con tre cioccolati» resta una variante da verificare.
        const quantity = next?.kind === 'word' && (numberWord(next.norm) !== null || /^mezz[oa]$/u.test(next.norm));
        const measure = after.norm === 'con' && quantity && unitOf(tokens[chosen.hit.end + 2]?.norm ?? '')?.kind === 'batch';
        const tail = tokens[chosen.hit.end + 2];
        const time = after.norm === 'alle' && quantity && (!tail || tail.kind === 'punct'
          || /^(?:di|e|oggi|domani|per|a|del|entro|invece|anziche|non)$/u.test(tail.norm));
        if (after.norm.startsWith('integral')) qualifier = after.raw;
        // «burro al Caseificio Alpi»: ciò che segue è un fornitore (o una data) già riconosciuto, non una caratteristica.
        // «crostata con quello che ho»: un pronome non è una caratteristica del prodotto.
        else if (!measure && !time && next?.kind === 'word' && !STOPWORDS.has(next.norm) && !skip.has(chosen.hit.end + 1) && !/^(?:quell[oaie]|quel|cio|quest[oaie]|quanto|tutt[oaie])$/u.test(next.norm) && !NOT_A_FLAVOUR.test(next.norm)) {
          // «senza zucchero», «alla crema»: una caratteristica che il nome a catalogo non ha.
          const longer = parts.some((p) => p.ref !== chosen!.ref && p.parts.length > chosen!.parts.length &&
            matchAt(tokens, i, p.parts, skip)?.matched === p.parts.length);
          if (!longer && (after.norm === 'senza' || after.norm === 'con' || /^a(?:l|lla|llo|i|lle)$/u.test(after.norm))) {
            qualifier = `${after.raw} ${next.raw}`;
          }
        }
      }
      mentions.push({
        ref: chosen.ref, start: i, end: chosen.hit.end,
        full: chosen.hit.matched === chosen.parts.length, fuzzy: chosen.hit.fuzzy, qualifier,
      });
      i = chosen.hit.end;
    } else {
      const end = Math.max(...candidates.map((c) => c.hit.end));
      ambiguous.push({
        start: i, end,
        said: tokens.slice(i, end).map((t) => t.raw).join(' '),
        candidates: candidates.map((c) => c.ref),
      });
      i = end;
    }
  }
  return { mentions, ambiguous };
}

/**
 * «burro al kg», «farina al mese», «brioche al banco»: un'unità, un periodo o un luogo non sono una caratteristica del prodotto.
 * Nemmeno «burro senza ordine»: è merce arrivata fuori da un ordine, non un burro diverso.
 */
const NOT_A_FLAVOUR = /^(?:kg|chilo|chili|kilo|g|grammo|grammi|etto|etti|litro|litri|l|pezzo|pezzi|porzione|dose|infornata|mese|giorno|settimana|anno|momento|banco|forno|magazzino|piano|sito|massimo|minimo|volta|dettaglio|fornitore|cliente|ordine|ordini)$/u;

/**
 * Nome scritto per intero (es. intestazione di un documento) → UN record o nessuno.
 * Serve per i fornitori: accetta solo l'uguaglianza delle parole del nome,
 * mai la somiglianza.
 */
export function resolveExactName<T extends Ref>(said: string, refs: readonly T[]): T | null {
  const wanted = nameTokens(said);
  if (wanted.length === 0) return null;
  const key = wanted.join(' ');
  const exact = refs.filter((ref) => nameTokens(ref.name).join(' ') === key);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  // Il record è contenuto nel testo detto («Molino Bianchi S.r.l.» → «Molino Bianchi»).
  const contained = refs.filter((ref) => {
    const parts = nameTokens(ref.name);
    return parts.length > 0 && (' ' + key + ' ').includes(' ' + parts.join(' ') + ' ');
  });
  return contained.length === 1 ? contained[0] : null;
}

/**
 * Riga di un documento → l'ingrediente con ESATTAMENTE quel nome, se è uno solo. Nessun
 * contenimento: «Farina 00 per croissant» non è «Farina 00» finché qualcuno non lo dice.
 */
export function resolveSameName<T extends Ref>(said: string, refs: readonly T[]): T | null {
  const key = nameTokens(said).join(' ');
  if (!key) return null;
  const same = refs.filter((ref) => nameTokens(ref.name).join(' ') === key);
  return same.length === 1 ? same[0] : null;
}
