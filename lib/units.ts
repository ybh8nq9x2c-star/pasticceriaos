// =============================================================================
// lib/units.ts
// Conversione unità — UNICA fonte di verità lato TS, mirror ESATTO della funzione
// DB unit_conversion_factor (migration 021). Usata da: deduzione vendita
// (sales/bom), validazione ricette (catalog), e ovunque serva sapere se due unità
// sono compatibili. Tenere allineata alla 021 se cambia.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';

/**
 * Fattore per convertire `from` → `to`, o `null` se NON convertibile (grandezze
 * diverse: peso/volume/pezzi). Solo coppie metriche g↔kg, ml↔l e identità.
 */
export function unitConversionFactor(from: UnitOfMeasure, to: UnitOfMeasure): number | null {
  if (from === to) return 1;
  if (from === 'g' && to === 'kg') return 0.001;
  if (from === 'kg' && to === 'g') return 1000;
  if (from === 'ml' && to === 'l') return 0.001;
  if (from === 'l' && to === 'ml') return 1000;
  return null;
}

/** Due unità sono convertibili l'una nell'altra? (stessa grandezza fisica) */
export function isUnitConvertible(from: UnitOfMeasure, to: UnitOfMeasure): boolean {
  return unitConversionFactor(from, to) !== null;
}

// Quantità per intero: ricette e saldi hanno 4 decimali (NUMERIC(10,4)) e la conversione g → kg o ml → l ne
// aggiunge 3. Con 7 decimali ogni valore che arriva dal database si legge com'è.
const FULL_QUANTITY = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 7 });

/**
 * Una quantità di ricetta o di magazzino, per intero, in italiano: fino a 7 decimali, senza zeri finali.
 * Per i confronti con il magazzino (fabbisogno, copertura): 0,4 g in kg si leggono «0,0004», una mancanza
 * positiva non diventa mai «0» e fabbisogno, saldo e mancanza tornano. Sparisce solo il rumore dei float
 * (0,15000000000000002 → «0,15»). Mai «-0». Vale per ogni misura del sito (ricette, saldi, movimenti, lotti,
 * ordini, ricevimenti); pezzi, porzioni, conteggi e percentuali restano su `formatQuantity` (3 decimali).
 * Gli ordini proposti restano al millesimo: vedi `orderQuantityFor`.
 */
export function formatQuantityFull(n: number): string {
  const text = FULL_QUANTITY.format(n);
  return text === '-0' ? '0' : text;
}

/**
 * Quanto proporre in un ordine per coprire una mancanza: per eccesso al millesimo, il passo che la pagina
 * ordini accetta (0,0004 kg → 0,001; mai 0 per una mancanza positiva). Il rumore dei float non aggiunge un
 * millesimo (0,15000000000000002 → 0,15).
 */
export function orderQuantityFor(shortage: number): number {
  if (!(shortage > 0)) return 0;
  return Math.max(Math.ceil(shortage * 1000 - 1e-6), 1) / 1000;
}
