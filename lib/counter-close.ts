// =============================================================================
// lib/counter-close.ts — V7 chiusura banco multi-prodotto (puro, testato).
// Conteggio scritto → numero, riepilogo prima della conferma, lessico
// dell'esito per riga (tavola Invenduto-telefono).
// =============================================================================

import { FACT_LABELS } from '@/lib/fact-state';

export type CounterOutcomeStatus = 'recorded' | 'none' | 'replayed' | 'failed';

/** «6», «0», « 2 » ⇒ numero intero ≥ 0; vuoto, negativo, decimale, testo ⇒ null. */
export function parseCount(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  return Number(t);
}

export function counterCloseSummary(
  products: ReadonlyArray<{ recipeId: string }>,
  rows: Record<string, { include: boolean; qty: string }>,
): { selected: number; pieces: number; invalid: number } {
  let selected = 0;
  let pieces = 0;
  let invalid = 0;
  for (const p of products) {
    const r = rows[p.recipeId];
    if (!r?.include) continue;
    selected++;
    const n = parseCount(r.qty);
    if (n === null) invalid++;
    else pieces += n;
  }
  return { selected, pieces, invalid };
}

export const COUNTER_OUTCOME_COPY: Record<CounterOutcomeStatus, { label: (qty: number) => string; tone: string }> = {
  recorded: { label: (q) => `${q} scartat${q === 1 ? 'o' : 'i'} · ${FACT_LABELS.recorded}`, tone: 'text-success-strong' },
  replayed: { label: (q) => `${q} scartat${q === 1 ? 'o' : 'i'} · già registrato (nessun doppione)`, tone: 'text-success-strong' },
  none: { label: () => 'Nessuno scarto', tone: 'text-ink-muted' },
  failed: { label: () => 'Non riuscito · riprova', tone: 'text-danger' },
};
