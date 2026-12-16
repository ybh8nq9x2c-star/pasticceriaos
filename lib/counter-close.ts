// =============================================================================
// lib/counter-close.ts — V7 chiusura banco multi-prodotto (puro, testato).
// Conteggio scritto → numero, riepilogo prima della conferma, lessico
// dell'esito per riga (tavola Invenduto-telefono).
// R4 (092): tre fatti distinti per riga. CONTATI (`qty`) = quanti ce ne sono
// davvero; CONSERVATI (`keep`) = quanti restano per domani; SCARTATI = contati −
// conservati. La differenza fra contati e registrati è una rettifica di conteggio
// (né vendita né scarto) che la RPC registra a parte.
// =============================================================================

import { FACT_LABELS } from '@/lib/fact-state';
import type { PickupSummary } from '@/modules/customers/pickup-summary';
import type { CloseCounterInput } from '@/modules/inventory/schemas';

export type CounterOutcomeStatus = 'recorded' | 'none' | 'replayed' | 'failed';

/** Solo i ritiri ancora aperti. Il conteggio fisico comprende anche i pezzi messi da parte. */
export function counterClosePickups(summary: PickupSummary) {
  const reserved: Record<string, { name: string; needed: number; ready: number }> = {};
  const unlinked: { name: string; needed: number }[] = [];
  for (const p of summary.products) {
    if (p.toDeliver <= 0) continue;
    if (p.recipeId) {
      reserved[p.recipeId] = { name: p.name, needed: p.toDeliver, ready: p.byStatus.ready ?? 0 };
    } else {
      unlinked.push({ name: p.name, needed: p.toDeliver });
    }
  }
  return { reserved, unlinked };
}

export type CounterClosePickups = ReturnType<typeof counterClosePickups>;

/** La chiusura lascia a banco i conservati. Anche una rettifica senza scarto può scoprire un ritiro. */
export function counterPickupConflicts(lines: CloseCounterInput['lines'], pickups: CounterClosePickups) {
  const short = lines.flatMap(({ recipeId, counted, waste }) => {
    const pickup = pickups.reserved[recipeId];
    const kept = Math.round((counted - waste) * 1000) / 1000;
    if (!pickup || kept >= pickup.needed) return [];
    return [{ recipeId, ...pickup, kept, missing: Math.round((pickup.needed - kept) * 1000) / 1000 }];
  });
  const reducing = lines.some(l => l.waste > 0 || l.counted < l.expectedBalance);
  const unlinked = reducing ? pickups.unlinked : [];
  return short.length || unlinked.length ? { short, unlinked } : null;
}

/** «6», «0», « 2 » ⇒ numero intero ≥ 0; vuoto, negativo, decimale, testo ⇒ null. */
export function parseCount(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  return Number(t);
}

/** Conservati scritti → numero. Vuoto o assente = 0 (tutto scartato, come prima della 092). */
export function parseKeep(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return 0;
  return parseCount(raw);
}

/** Contati, conservati e scartati di una riga; null se un numero non è valido o si conserva più del contato. */
export function counterRowSplit(row: { qty: string; keep?: string }): { counted: number; kept: number; waste: number } | null {
  const counted = parseCount(row.qty);
  const kept = parseKeep(row.keep);
  if (counted === null || kept === null || kept > counted) return null;
  return { counted, kept, waste: counted - kept };
}

/** `pieces` = pezzi da SCARTARE (contati − conservati); `kept` = pezzi che restano a banco. */
export function counterCloseSummary(
  products: ReadonlyArray<{ recipeId: string }>,
  rows: Record<string, { include: boolean; qty: string; keep?: string }>,
): { selected: number; pieces: number; kept: number; invalid: number } {
  let selected = 0;
  let pieces = 0;
  let kept = 0;
  let invalid = 0;
  for (const p of products) {
    const r = rows[p.recipeId];
    if (!r?.include) continue;
    selected++;
    const split = counterRowSplit(r);
    if (split === null) invalid++;
    else {
      pieces += split.waste;
      kept += split.kept;
    }
  }
  return { selected, pieces, kept, invalid };
}

/** Numeri dell'esito di una riga registrata (092). */
export interface CounterOutcomeNumbers {
  counted: number | null;
  wasted: number | null;
  kept: number | null;
  /** contati − registrati al momento del conteggio. */
  difference: number | null;
}

/** «2 scartati · 5 conservati · 3 in meno dei registrati (rettifica di conteggio)». */
export function counterOutcomeDetail(o: CounterOutcomeNumbers): string | null {
  if (o.counted === null || o.wasted === null || o.kept === null) return null;
  const parts = [`contati ${o.counted}`, `${o.wasted} scartat${o.wasted === 1 ? 'o' : 'i'}`, `${o.kept} conservat${o.kept === 1 ? 'o' : 'i'}`];
  if (o.difference !== null && o.difference !== 0) {
    const n = Math.abs(o.difference);
    parts.push(`${n} in ${o.difference < 0 ? 'meno' : 'più'} dei registrati: rettifica di conteggio, non vendita né scarto`);
  }
  return parts.join(' · ');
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
  /** Pezzi CONTATI. */
  qty: string;
  /** Pezzi CONSERVATI per domani (092). Assente o vuoto = 0. */
  keep?: string;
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
    out[p.recipeId] = { include: p.registered > 0, qty: String(Math.max(0, p.registered)), keep: '0', key: newKey(), balance: p.balance };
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
): { ok: true; lines: { key: string; recipeId: string; counted: number; waste: number; expectedBalance: number }[] } | { ok: false; needReview: string[] } {
  const needReview = ids.filter((id) => stale.includes(id) || rows[id]?.balance === undefined);
  if (needReview.length > 0) return { ok: false, needReview };
  return {
    ok: true,
    lines: ids.map((id) => {
      // Riga non valida: valori che la validazione del servizio rifiuta (mai un invio «aggiustato»).
      const split = counterRowSplit(rows[id]) ?? { counted: -1, waste: -1 };
      return { key: rows[id].key, recipeId: id, counted: split.counted, waste: split.waste, expectedBalance: rows[id].balance! };
    }),
  };
}
