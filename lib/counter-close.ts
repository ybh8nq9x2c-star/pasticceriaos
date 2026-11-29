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
  failed: { label: () => 'Non riuscito · riprova', tone: 'text-warning-strong' },
};

// ── P5 round 2: saldo atteso coerente con il dato mostrato al conteggio ─────────

/** Riga del form: il conteggio porta con sé il saldo su cui è stato proposto o rivisto. */
export interface CounterRow {
  include: boolean;
  qty: string;
  key: string;
  /** Saldo atteso (077) letto con la quantità proposta (083) o adottato alla revisione. */
  balance?: number;
}

export interface CounterSnapshotProduct {
  recipeId: string;
  /** Rimanenza del giorno, dalla stessa lettura di `balance`. */
  registered: number;
  /** Saldo della proiezione nella stessa lettura. */
  balance: number;
}

/** Righe all'apertura: quantità proposta e saldo atteso dalla STESSA riga della lettura. */
export function initialCounterRows(
  products: ReadonlyArray<CounterSnapshotProduct>,
  newKey: () => string,
): Record<string, CounterRow> {
  const out: Record<string, CounterRow> = {};
  for (const p of products) {
    out[p.recipeId] = { include: p.registered > 0, qty: String(Math.max(0, p.registered)), key: newKey(), balance: p.balance };
  }
  return out;
}

/**
 * Ripresa di una bozza: quantità, chiave E saldo atteso vengono dalla bozza, mai dalla
 * nuova apertura. Se il banco è cambiato da allora (o la bozza non ha il saldo), la riga
 * va rivista prima di confermare: `stale`.
 */
export function resumeCounterRows(
  products: ReadonlyArray<CounterSnapshotProduct>,
  current: Record<string, CounterRow>,
  saved: Record<string, CounterRow>,
): { rows: Record<string, CounterRow>; stale: string[] } {
  const rows = { ...current };
  const stale: string[] = [];
  for (const p of products) {
    const r = saved[p.recipeId];
    if (!r) continue;
    rows[p.recipeId] = { ...r };
    if (r.balance === undefined || r.balance !== p.balance) stale.push(p.recipeId);
  }
  return { rows, stale };
}

/** Revisione esplicita: il conteggio ora si riferisce al saldo della lettura corrente. */
export function reviewCounterRow(row: CounterRow, product: CounterSnapshotProduct): CounterRow {
  return { ...row, balance: product.balance };
}

/**
 * Righe da mandare a close_counter_batch: il saldo atteso è quello DEL CONTEGGIO.
 * Una riga senza saldo o da rivedere non parte (errore esplicito, nessuna riga inviata).
 */
export function counterCloseLines(
  ids: ReadonlyArray<string>,
  rows: Record<string, CounterRow>,
  stale: ReadonlyArray<string>,
): { ok: true; lines: { key: string; recipeId: string; quantity: number; expectedBalance: number }[] } | { ok: false; needReview: string[] } {
  const needReview = ids.filter((id) => stale.includes(id) || rows[id]?.balance === undefined);
  if (needReview.length > 0) return { ok: false, needReview };
  return {
    ok: true,
    lines: ids.map((id) => ({ key: rows[id].key, recipeId: id, quantity: parseCount(rows[id].qty) ?? -1, expectedBalance: rows[id].balance! })),
  };
}
