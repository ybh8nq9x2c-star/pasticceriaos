// =============================================================================
// lib/price-input.ts
// Lettura di un prezzo unitario scritto a mano (catalogo del fornitore).
//
// Il parse storico `parseFloat(v.replace(',', '.'))` legge «1.234,56» come
// 1,234 e «1,2,3» come 1,2: qui un valore ambiguo è un errore da correggere,
// mai un numero diverso da quello scritto.
//   • vuoto → null: prezzo NON indicato (l'ordine si fa, la riga resta senza valore);
//   • «0» → 0: prezzo zero, un valore vero (omaggio, campione);
//   • virgola o punto per i decimali, al massimo 8 (scala dei prezzi, 070);
//   • niente separatore delle migliaia, niente negativi.
// Puro: nessuna dipendenza da React o dal DB.
// =============================================================================

export const MAX_UNIT_PRICE = 1_000_000;
const PRICE_RE = /^\d{1,7}(?:[.,]\d{1,8})?$/;

export type PriceInput = { ok: true; value: number | null } | { ok: false; message: string };

export function parseUnitPriceInput(raw: string | null | undefined): PriceInput {
  const text = (raw ?? '').replace(/€/g, '').replace(/\s+/g, '');
  if (text === '') return { ok: true, value: null };
  if (text.startsWith('-')) return { ok: false, message: 'Il prezzo non può essere negativo.' };
  if (!PRICE_RE.test(text)) {
    return {
      ok: false,
      message: 'Scrivi il prezzo con la virgola per i decimali e senza punti delle migliaia, per esempio 1,35 o 1234,50.',
    };
  }
  const value = Number(text.replace(',', '.'));
  if (!Number.isFinite(value) || value >= MAX_UNIT_PRICE) {
    return { ok: false, message: 'Il prezzo è troppo alto: controlla le cifre.' };
  }
  return { ok: true, value };
}

/** Il valore da mettere nel campo per modificarlo: «1,35», «0,00045», vuoto se assente. */
export function unitPriceToInput(value: number | null): string {
  if (value === null) return '';
  // toFixed(8): mai la notazione esponenziale di String() (1e-7)
  return Number(value).toFixed(8).replace(/\.?0+$/, '').replace('.', ',');
}

/** Due prezzi uguali: null solo con null (assente ≠ zero). */
export function samePrice(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(Number(a) - Number(b)) < 1e-9;
}
