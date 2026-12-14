// =============================================================================
// Aritmetica del pannello «Rettifica stock» (components/inventory/StockAdjustPanel.tsx),
// fuori dal componente per poterla provare.
//
// Il pannello lavora nell'unità di magazzino (unit = ingredient.unit), dove saldo e movimenti
// hanno 4 decimali (NUMERIC(10,4)), e arrotonda come il database: record_inventory_count porta il
// conteggio a 4 decimali e lo confronta col saldo senza tolleranza; record_inventory_movement
// rifiuta una variazione che a 4 decimali è nulla. Prima arrotondava al millesimo: un saldo di
// 0,0004 kg non si poteva azzerare col conteggio, «togli 0,0004» non partiva e «aggiungi 0,0006»
// registrava 0,001.
// =============================================================================

const SCALE = 1e4;
const EPS = 1e-9;

/** A 4 decimali come il database, senza «-0». */
function dbRound(n: number): number {
  const r = Math.round(n * SCALE) / SCALE;
  return Math.abs(r) <= EPS ? 0 : r;
}

export type StockAdjustMode = 'delta' | 'absolute';

export interface StockAdjustInput {
  mode: StockAdjustMode;
  /** Testo inserito: quanto aggiungere o togliere (delta) o quanto si è contato (absolute). */
  value: string;
  /** Aggiungi (+1) o togli (−1); conta solo in modalità delta. */
  sign: 1 | -1;
  /** Saldo in pagina, nell'unità di magazzino; null se non è leggibile. */
  current: number | null;
}

export interface StockAdjustPreview {
  /** Il valore inserito si può registrare. */
  valid: boolean;
  /** Variazione del saldo. */
  delta: number;
  /** Saldo dopo la rettifica; null se il saldo non è leggibile. */
  newStock: number | null;
  /** C'è un movimento da registrare. */
  willChange: boolean;
}

export function stockAdjustPreview({ mode, value, sign, current }: StockAdjustInput): StockAdjustPreview {
  const raw = value.trim().replace(',', '.');
  const num = Number(raw);
  const hasNum = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) && Number.isFinite(num);
  if (mode === 'delta') {
    // Una magnitudine: sotto il decimillesimo non c'è niente da registrare.
    const magnitude = hasNum && num > 0 ? dbRound(num) : 0;
    const valid = magnitude > 0;
    const delta = valid ? sign * magnitude : 0;
    const newStock = current !== null ? dbRound(current + delta) : null;
    return { valid, delta, newStock, willChange: valid && current !== null };
  }
  // Conteggio: il saldo diventa il valore contato, a 4 decimali.
  const valid = hasNum && num >= 0;
  if (!valid || current === null) return { valid, delta: 0, newStock: current, willChange: false };
  const counted = dbRound(num);
  const delta = dbRound(counted - current);
  return { valid, delta, newStock: counted, willChange: delta !== 0 };
}
