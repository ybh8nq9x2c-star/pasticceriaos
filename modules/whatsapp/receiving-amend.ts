// =============================================================================
// modules/whatsapp/receiving-amend.ts — rettifiche scritte a un riepilogo di
// «merce arrivata» da DDT. PURO.
//
//   «del burro ne sono arrivati 8 kg»   → quella riga: 8 kg DETTI (non «come da DDT»)
//   «il lievito non è arrivato»         → quella riga: zero, resta nel documento
//   «riga 3: 8 kg»                      → per numero di riga
//   «la riga 2 è Farina 00»             → collegamento scelto fra gli ingredienti esistenti
//   «la riga 2 è un prodotto nuovo»     → prodotto distinto
//
// Una frase corregge UNA riga, e solo se la indica senza dubbi: per nome vale
// quando tutte le parole dette stanno in una sola riga; due righe possibili
// («della farina…» con due farine) tornano come `ambiguous` e si chiede il
// numero. Niente somiglianze, niente quantità dedotte: ciò che non si capisce
// resta `null` e il messaggio segue la sua strada normale.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { findQuantities, fold, negativeAmount, sameWord, STOPWORDS, tokenize, unitOf } from './language';

export interface AmendRow {
  description: string;
  /** Ingrediente a cui la riga è collegata nel riepilogo, se c'è. */
  product: string | null;
}

export interface ReceivingPatch {
  index: number;
  /** Totale arrivato DETTO per la riga (0 = non arrivata). `unit` null = l'unità della riga. */
  received?: { quantity: number; unit: UnitOfMeasure | null };
  link?: { kind: 'existing'; productId: string } | { kind: 'new' };
}

export type ReceivingAmend =
  | { kind: 'patch'; patches: ReceivingPatch[] }
  /** Più righe corrispondono a ciò che è stato detto: si chiede il numero della riga. */
  | { kind: 'ambiguous'; rows: number[] }
  | null;

const wordsOf = (value: string): string[] => fold(value).match(/[\p{L}\d]+/gu) ?? [];
const ARRIVAL = /\b(?:arrivat\w*|ricevut\w*|consegnat\w*|manca\w*|mancant\w*)\b|\bnon c ?e\b|\bnon ci sono\b/u;
const NOT_ARRIVED = /\bnon (?:e|sono|mi e|mi sono|ci e|ci sono) (?:arrivat|stat\w* consegnat|consegnat)\w*|\bmanca(?:no|va|vano)?\b|\bmancant\w*\b|\bnon c ?e\b|\bnon ci sono\b/u;
const FILLER = new Set([
  ...STOPWORDS, 'ne', 'sono', 'e', 'non', 'solo', 'soltanto', 'invece', 'ci', 'c', 'mi', 'ho', 'ha', 'abbiamo', 'hanno', 'stato', 'stata', 'stati', 'state',
  'ma', 'piu', 'meno', 'che', 'pero', 'ne', 'sul', 'sulla', 'nel', 'nella', 'ddt', 'bolla', 'documento', 'riga', 'ricevuto', 'ricevuti', 'ricevuta', 'ricevute',
]);

function quantityOf(text: string): { quantity: number; unit: UnitOfMeasure | null } | 'none' | 'unclear' {
  const found = findQuantities(tokenize(text), new Set());
  if (found.length === 0) return 'none';
  if (found.length > 1) return 'unclear';
  const [q] = found;
  if (q.unitHole || !(q.amount > 0) || q.amount > 1_000_000) return 'unclear';
  // «2 cartoni», «3 infornate»: non è un'unità di magazzino e non si converte.
  if (q.unit && q.unit.kind !== 'stock') return 'unclear';
  return { quantity: q.amount, unit: q.unit?.unit ?? null };
}

function clause(text: string, rows: readonly AmendRow[], ingredients: readonly { id: string; name: string }[]): ReceivingAmend {
  const said = fold(text).replace(/[«»"“”]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!said) return null;

  // ── Per numero di riga ─────────────────────────────────────────────────────
  const byNumber = /^(?:(?:nella|sulla|alla|per la|la) )?riga (\d{1,3})\b[\s:,.-]*(.*)$/u.exec(said);
  if (byNumber) {
    const index = Number(byNumber[1]) - 1;
    const rest = byNumber[2].trim();
    if (index < 0 || index >= rows.length || !rest) return null;
    const isNew = /^(?:e )?(?:un |il )?(?:prodotto nuovo|nuovo prodotto|prodotto distinto|nuovo|nuova)$/u.test(rest);
    if (isNew) return { kind: 'patch', patches: [{ index, link: { kind: 'new' } }] };
    const named = /^e (?:il |la |lo |l )?(.+)$/u.exec(rest);
    if (named && !/\d+ ?(?:kg|g|gr|l|lt|ml|pz)\b/u.test(named[1]) && !ARRIVAL.test(named[1])) {
      const key = wordsOf(named[1]).join(' ');
      const same = ingredients.filter((i) => wordsOf(i.name).join(' ') === key);
      return same.length === 1 ? { kind: 'patch', patches: [{ index, link: { kind: 'existing', productId: same[0].id } }] } : null;
    }
    if (NOT_ARRIVED.test(rest)) return { kind: 'patch', patches: [{ index, received: { quantity: 0, unit: null } }] };
    const q = quantityOf(rest);
    return typeof q === 'object' ? { kind: 'patch', patches: [{ index, received: q }] } : null;
  }

  // ── Per nome: serve una parola che dica che si parla di ciò che è arrivato ──
  if (!ARRIVAL.test(said)) return null;
  const missing = NOT_ARRIVED.test(said);
  const q = quantityOf(said);
  if (q === 'unclear' || (q === 'none' && !missing)) return null;
  const named = wordsOf(said).filter((w) => !FILLER.has(w) && !/^\d/u.test(w) && !unitOf(w) && !ARRIVAL.test(w));
  if (named.length === 0) return null;
  const hits = rows.map((row, index) => {
    const have = wordsOf(`${row.description} ${row.product ?? ''}`);
    return named.every((w) => have.some((h) => sameWord(h, w))) ? index : -1;
  }).filter((index) => index >= 0);
  if (hits.length === 0) return null;
  if (hits.length > 1) return { kind: 'ambiguous', rows: hits };
  return { kind: 'patch', patches: [{ index: hits[0], received: missing || q === 'none' ? { quantity: 0, unit: null } : q }] };
}

export function amendReceiving(text: string, rows: readonly AmendRow[], ingredients: readonly { id: string; name: string }[]): ReceivingAmend {
  if (negativeAmount(tokenize(text))) return null;
  const parts = text.split(/[;\n]+/u).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 8) return null;
  const patches: ReceivingPatch[] = [];
  for (const part of parts) {
    const result = clause(part, rows, ingredients);
    // Una parte non capita annulla tutto: mai una rettifica applicata a metà.
    if (!result) return null;
    if (result.kind === 'ambiguous') return result;
    patches.push(...result.patches);
  }
  // Due rettifiche sulla stessa riga nello stesso messaggio: vale l'ultima per ciascun campo.
  const merged = new Map<number, ReceivingPatch>();
  for (const patch of patches) merged.set(patch.index, { ...merged.get(patch.index), ...patch });
  return { kind: 'patch', patches: [...merged.values()] };
}
