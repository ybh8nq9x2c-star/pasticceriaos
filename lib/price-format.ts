// =============================================================================
// lib/price-format.ts
// Pre-V7 (070) — formato dei PREZZI UNITARI degli ingredienti.
//
// Con la 070 il prezzo al grammo / millilitro ha fino a 8 decimali
// (€0,45/kg = 0,00045 €/g). Il formato «2–4 decimali» lo mostrava come
// «€0,0005/g» (o «0,00» con formatCurrency): la stessa differenza dell'+11% che
// la migration ha tolto dal food cost restava sullo schermo.
//
// Regole:
//   • ≥ 0,01: 2–4 decimali, come prima (€1,20 · €0,0850);
//   • < 0,01: abbastanza decimali per 3 cifre significative, fino a 8
//     (0,00045 · 0,0095 · 0,00135), mai arrotondato a una cifra sola;
//   • g e ml: accanto, il prezzo derivato al kg / litro, che è come lo legge
//     un pasticcere («€0,00045/g · €0,45/kg»).
// Puro: nessuna dipendenza da React o dal DB.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';
import { UNIT_SHORT } from '@/lib/utils';

const MAX_DECIMALS = 8; // scala di ingredient_products.unit_price (070)

/** Importo di un prezzo unitario, senza simbolo («0,00045», «1,20», «0,085»). */
export function formatPriceAmount(value: number): string {
  const abs = Math.abs(value);
  let max = 4;
  if (abs > 0 && abs < 0.01) {
    // prima cifra significativa alla posizione -floor(log10) → +2 per averne 3
    max = Math.min(MAX_DECIMALS, Math.max(4, -Math.floor(Math.log10(abs)) + 2));
  }
  return new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: max }).format(value);
}

/** Unità «grande» da affiancare a un prezzo per unità piccola. */
const DERIVED: Partial<Record<UnitOfMeasure, { unit: UnitOfMeasure; factor: number }>> = {
  g: { unit: 'kg', factor: 1000 },
  ml: { unit: 'l', factor: 1000 },
};

/** Prezzo derivato all'unità grande (g → kg, ml → l); null per le altre unità. */
export function derivedUnitPrice(value: number, unit: UnitOfMeasure): { value: number; unit: UnitOfMeasure } | null {
  const d = DERIVED[unit];
  if (!d) return null;
  // arrotondato alla scala del DB per non mostrare 0,45000000000000007
  return { value: Math.round(value * d.factor * 1e8) / 1e8, unit: d.unit };
}

/**
 * «€0,00045/g · €0,45/kg», «€1,20/kg», «€0,35/pz».
 * `derived: false` per i contesti stretti che mostrano solo il prezzo per unità.
 */
export function formatUnitPrice(value: number, unit: UnitOfMeasure, opts: { derived?: boolean } = {}): string {
  const main = `€${formatPriceAmount(value)}/${UNIT_SHORT[unit]}`;
  if (opts.derived === false) return main;
  const d = derivedUnitPrice(value, unit);
  return d ? `${main} · €${formatPriceAmount(d.value)}/${UNIT_SHORT[d.unit]}` : main;
}
