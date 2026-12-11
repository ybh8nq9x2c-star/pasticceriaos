// =============================================================================
// modules/fiscal/vat.ts — aliquote IVA e scorporo. Modulo PURO e testato.
//
// Regole e fonti (verificate l'11 dicembre 2026):
//   • Aliquote: 22% ordinaria, 10% e 5% ridotte, 4% minima (DPR 633/1972, art. 16
//     e Tabella A; dal 1° gennaio 2027 Testo unico IVA, D.Lgs. 10/2026).
//     Pasticceria e panetteria fine 10% (Tab. A, parte III, n. 68); pane e
//     panetteria ordinaria 4% (parte II, n. 15). L'app NON deduce l'aliquota
//     dal prodotto: la indica il titolare o la riporta il documento.
//   • Scorporo dei corrispettivi (DPR 633/1972, art. 27): imponibile =
//     corrispettivo ÷ (100 + aliquota) × 100, arrotondato al centesimo;
//     l'imposta è la differenza.
// Tutti i conti in centesimi interi: nessuna somma in virgola mobile.
// =============================================================================

import { z } from 'zod';

export const VAT_RATES = [4, 5, 10, 22] as const;
export type VatRate = (typeof VAT_RATES)[number];

export function normalizeVatRate(raw: unknown): VatRate | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(',', '.'));
  return (VAT_RATES as readonly number[]).includes(n) ? (n as VatRate) : null;
}

export function vatRateLabel(rate: number): string {
  return `${String(rate).replace('.', ',')}%`;
}

/**
 * Campo di form: assente = non toccare (undefined), vuoto = nessuna aliquota (null),
 * altrimenti una delle aliquote ammesse. Un valore diverso è un errore, mai corretto.
 */
export const vatRateField = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (v === undefined) return undefined;
    if (v === null || String(v).trim() === '') return null;
    const rate = normalizeVatRate(v);
    if (rate === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Aliquota IVA non valida: scegli 4, 5, 10 o 22%.' });
      return z.NEVER;
    }
    return rate;
  });

export const toCents = (euro: number): number => Math.round(euro * 100 + (euro >= 0 ? 1e-7 : -1e-7));
export const fromCents = (cents: number): number => cents / 100;

/** Scorporo di un importo IVA inclusa: imponibile arrotondato al centesimo, imposta per differenza. */
export function scorporo(grossCents: number, rate: number): { taxableCents: number; vatCents: number } {
  const taxableCents = Math.round((grossCents * 100) / (100 + rate));
  return { taxableCents, vatCents: grossCents - taxableCents };
}

/** Imposta su un imponibile, arrotondata al centesimo. */
export function vatOn(taxableCents: number, rate: number): number {
  return Math.round((taxableCents * rate) / 100);
}

/** Prezzo senza IVA di un prezzo in vetrina, NON arrotondato (serve al margine unitario). */
export function netOfVat(gross: number, rate: number): number {
  return gross / (1 + rate / 100);
}
