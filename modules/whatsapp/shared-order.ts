// =============================================================================
// modules/whatsapp/shared-order.ts — dalle righe dette in chat al catalogo
// CONDIVISO di un fornitore collegato a BakeryOs. Modulo PURO e testato.
//
// In chat il titolare nomina i propri ingredienti («10 kg di burro»); l'ordine a
// un fornitore collegato si fa invece con le voci del SUO catalogo, ai suoi
// prezzi. L'abbinamento:
//   1. nome uguale (maiuscole e spazi a parte) — la stessa convenzione del sito
//      (marketplace/draft-match) e del carico (023/053), dove gli ingredienti
//      ricevuti da quel fornitore nascono con il nome di catalogo;
//   2. altrimenti UNA sola voce di catalogo che contiene tutte le parole dette
//      («burro» → «Burro 82% panetto»): si propone, dichiarando la sostituzione;
//   3. più voci possibili, nessuna voce, unità non convertibile: la riga NON
//      entra nell'ordine e il motivo viene detto. Mai una scelta per somiglianza
//      fra più candidati, mai una riga persa in silenzio.
// Gli importi: il totale esiste solo se ogni riga ha un prezzo a listino.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { unitConversionFactor } from '@/lib/units';
import { fold } from './language';

export interface SaidLine {
  /** Ingrediente della pasticceria: identifica la riga detta. */
  ingredientProductId: string;
  name: string;
  quantity: number;
  unit: UnitOfMeasure;
}

export interface SharedItem {
  id: string;
  name: string;
  unit: UnitOfMeasure;
  unitPrice: number | null;
}

export interface SharedOrderLine {
  catalogItemId: string;
  name: string;
  /** Quantità nell'unità del catalogo del fornitore. */
  quantity: number;
  unit: UnitOfMeasure;
  unitPrice: number | null;
  /** Nomi detti che sono finiti su questa voce, solo se diversi dal nome di catalogo. */
  saidAs: string[];
}

export type LeftReason = 'not_in_catalog' | 'ambiguous' | 'unit_incompatible';

export interface LeftLine {
  ingredientProductId: string;
  name: string;
  reason: LeftReason;
  /** Per `ambiguous`: le voci fra cui non si sceglie da qui (al più tre). */
  candidates: string[];
}

export interface SharedOrderMatch {
  lines: SharedOrderLine[];
  left: LeftLine[];
  /** Somma delle righe: null se anche una sola non ha prezzo a listino. */
  total: number | null;
  unpriced: number;
}

const key = (name: string) => fold(name).replace(/\s+/g, ' ').trim();
const words = (name: string) => fold(name).split(/[^\p{L}\d]+/u).filter(Boolean);
/** Tre decimali: la precisione delle quantità nel database. */
const round3 = (n: number) => Math.round(n * 1000) / 1000;

function pick(line: SaidLine, catalog: readonly SharedItem[]): { item: SharedItem } | { reason: LeftReason; candidates: string[] } {
  const usable = (item: SharedItem) => unitConversionFactor(line.unit, item.unit) !== null;
  const same = catalog.filter((item) => key(item.name) === key(line.name));
  if (same.length > 0) {
    // Più voci con lo stesso nome (formati diversi): prima quella nella stessa unità.
    const item = same.find((i) => i.unit === line.unit) ?? same.find(usable);
    return item ? { item } : { reason: 'unit_incompatible', candidates: [] };
  }
  const said = words(line.name);
  const containing = said.length === 0 ? [] : catalog.filter((item) => {
    const have = new Set(words(item.name));
    return said.every((w) => have.has(w));
  });
  if (containing.length === 0) return { reason: 'not_in_catalog', candidates: [] };
  if (containing.length > 1) return { reason: 'ambiguous', candidates: containing.slice(0, 3).map((i) => i.name) };
  return usable(containing[0]) ? { item: containing[0] } : { reason: 'unit_incompatible', candidates: [] };
}

export function matchSharedOrder(said: readonly SaidLine[], catalog: readonly SharedItem[]): SharedOrderMatch {
  const byItem = new Map<string, SharedOrderLine>();
  const left: LeftLine[] = [];
  for (const line of said) {
    const found = pick(line, catalog);
    if (!('item' in found)) {
      left.push({ ingredientProductId: line.ingredientProductId, name: line.name, reason: found.reason, candidates: found.candidates });
      continue;
    }
    const { item } = found;
    const quantity = line.quantity * (unitConversionFactor(line.unit, item.unit) ?? 1);
    const renamed = key(item.name) !== key(line.name);
    const existing = byItem.get(item.id);
    if (existing) {
      // Due righe dette sulla stessa voce: si sommano, non si sovrascrivono.
      existing.quantity = round3(existing.quantity + quantity);
      if (renamed && !existing.saidAs.includes(line.name)) existing.saidAs.push(line.name);
    } else {
      byItem.set(item.id, {
        catalogItemId: item.id, name: item.name, quantity: round3(quantity), unit: item.unit,
        unitPrice: item.unitPrice, saidAs: renamed ? [line.name] : [],
      });
    }
  }
  const lines = [...byItem.values()];
  const unpriced = lines.filter((l) => l.unitPrice === null).length;
  const total = lines.length > 0 && unpriced === 0 ? lines.reduce((sum, l) => sum + l.quantity * (l.unitPrice as number), 0) : null;
  return { lines, left, total, unpriced };
}

export const LEFT_COPY: Record<LeftReason, string> = {
  not_in_catalog: 'non è nel suo catalogo',
  ambiguous: 'nel suo catalogo ci sono più prodotti',
  unit_incompatible: 'è a catalogo in un’unità diversa, non convertibile',
};

/** «Lievito (non è nel suo catalogo)» · «Panna (nel suo catalogo ci sono più prodotti: Panna 35%, Panna vegetale)». */
export function describeLeft(line: LeftLine): string {
  const detail = line.reason === 'ambiguous' && line.candidates.length > 0 ? `${LEFT_COPY.ambiguous}: ${line.candidates.join(', ')}` : LEFT_COPY[line.reason];
  return `${line.name} (${detail})`;
}
