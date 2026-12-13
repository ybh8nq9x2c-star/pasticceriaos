// =============================================================================
// modules/production/completion-report.ts
// Mapping PURO dell'esito di complete_production_plan v5 (migration 060):
// jsonb snake_case → PlanCompletionReport. Tollerante a campi mancanti
// (piani completati prima della 060 → null).
// =============================================================================

import { formatCurrency } from '@/lib/utils';
import type { PlanCompletionReport } from './types';

/** jsonb snake_case della RPC (060) → tipo di dominio camelCase. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toCompletionReport(raw: any): PlanCompletionReport | null {
  if (!raw || typeof raw !== 'object') return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const arr = (v: any): any[] => (Array.isArray(v) ? v : []);
  return {
    consumed: arr(raw.consumed).map((c) => ({
      ...(c.line_cost !== undefined ? { lineCost: c.line_cost == null ? null : Number(c.line_cost) } : {}),
      ...(c.is_preparation === true ? { isPreparation: true } : {}),
      ingredientName: String(c.ingredient_name ?? ''),
      quantity: Number(c.quantity ?? 0),
      unit: String(c.unit ?? ''),
      lots: arr(c.lots).map((l) => ({
        ...(l.selected === true ? { selected: true } : {}),
        lotNumber: l.lot_number ?? null,
        expiryDate: String(l.expiry_date ?? ''),
        quantity: Number(l.quantity ?? 0),
        unit: String(l.unit ?? ''),
      })),
      untrackedQuantity: Number(c.untracked_quantity ?? 0),
      expiredLotsSkipped: arr(c.expired_lots_skipped).map((l) => ({
        lotNumber: l.lot_number ?? null,
        expiryDate: String(l.expiry_date ?? ''),
        quantityRemaining: Number(l.quantity_remaining ?? 0),
        unit: String(l.unit ?? ''),
      })),
    })),
    skipped: arr(raw.skipped).map((s) => ({
      recipeId: s.recipe_id ? String(s.recipe_id) : null,
      recipeName: String(s.recipe_name ?? ''),
      ingredientName: String(s.ingredient_name ?? ''),
      quantity: Number(s.quantity ?? 0),
      recipeUnit: String(s.recipe_unit ?? ''),
      stockUnit: String(s.stock_unit ?? ''),
      reason: s.reason === 'ingredient_other_org' ? 'ingredient_other_org' : 'unit_incompatible',
    })),
    output: arr(raw.output).map((o) => ({
      recipeName: String(o.recipe_name ?? ''),
      quantity: Number(o.quantity ?? 0),
      ingredientsComplete: o.ingredients_complete !== false,
      expectedQuantity: o.expected_quantity === undefined || o.expected_quantity === null ? null : Number(o.expected_quantity),
      yieldSource: o.yield_source === 'declared' ? 'declared' : 'recipe',
      batches: o.batches === undefined || o.batches === null ? null : Number(o.batches),
    })),
    consumptionBasis: raw.consumption_basis === 'declared' || arr(raw.output).some(o => o.declared_usage) ? 'declared' : 'recipe',
    replayed: raw.replayed === true,
    planLine: raw.plan_line && typeof raw.plan_line === 'object'
      ? {
          plannedBefore: Number(raw.plan_line.planned_before ?? 0),
          postedBefore: Number(raw.plan_line.posted_before ?? 0),
          fromPlan: Number(raw.plan_line.from_plan ?? 0),
          extra: Number(raw.plan_line.extra ?? 0),
          remaining: Number(raw.plan_line.remaining ?? 0),
        }
      : null,
  };
}

/** 092: «ottenuti 92 su 100 previsti» per le sole ricette con resa dichiarata diversa. */
export function yieldDifferences(report: PlanCompletionReport | null): { recipeName: string; obtained: number; expected: number }[] {
  if (!report) return [];
  return report.output
    .filter((o) => o.yieldSource === 'declared' && o.expectedQuantity !== null && o.expectedQuantity !== o.quantity)
    .map((o) => ({ recipeName: o.recipeName, obtained: o.quantity, expected: o.expectedQuantity! }));
}

export function preparationCostText(report: PlanCompletionReport): string | null {
  if (!report.consumed.some(row => row.isPreparation)) return null;
  if (report.skipped.length || report.consumed.some(row => row.lineCost == null || !Number.isFinite(row.lineCost))) {
    return 'Costo ingredienti incompleto. Verifica prezzi e righe scaricate';
  }
  return `Costo ingredienti € ${formatCurrency(report.consumed.reduce((sum, row) => sum + (row.lineCost ?? 0), 0))}`;
}

/** V5 (T5): l'esito della rapida dice cosa è cambiato, non solo «fatto». */
export function quickProduceSummary(report: PlanCompletionReport | null): string {
  if (!report) return 'Scarico registrato: magazzino aggiornato.';
  const pieces = report.output.reduce((s, o) => s + o.quantity, 0);
  const expired = report.consumed.reduce((s, c) => s + c.expiredLotsSkipped.length, 0);
  const parts = [
    `Scarico registrato: ${report.consumed.length} ingredient${report.consumed.length === 1 ? 'e scalato' : 'i scalati'}`,
    `${pieces} pz a banco`,
  ];
  for (const d of yieldDifferences(report)) {
    if (report.consumptionBasis === 'declared') parts.push(`ottenuti ${d.obtained} su ${d.expected} previsti`);
    else if (report.output.some(o => o.batches != null && !Number.isInteger(o.batches))) {
      parts.push(`ottenuti ${d.obtained} su ${d.expected} previsti (consumi calcolati sulle dosi indicate)`);
    } else parts.push(`ottenuti ${d.obtained} su ${d.expected} previsti (ingredienti scalati per le dosi intere, come da ricetta)`);
  }
  if (report.consumptionBasis === 'declared') parts.push('consumi aggiornati con le quantità dichiarate');
  const cost = preparationCostText(report);
  if (cost) parts.push(cost);
  const counted = planLineText(report.planLine ?? null);
  if (counted) parts.push(counted);
  if (report.replayed) parts.push('già registrato prima: non ripetuto');
  if (report.skipped.length > 0) parts.push(`${report.skipped.length} rig${report.skipped.length === 1 ? 'a non scaricata' : 'he non scaricate'} (unità da correggere)`);
  if (expired > 0) parts.push(`${expired} lott${expired === 1 ? 'o scaduto non usato' : 'i scaduti non usati'}`);
  return parts.join(' · ') + '.';
}

const dosi = (n: number) => `${String(n).replace('.', ',')} ${n === 1 ? 'dose' : 'dosi'}`;

/**
 * 093: una frase su come la produzione detta è stata contata rispetto al piano del giorno.
 * Vuota quando il piano non prevedeva quella ricetta (niente da dichiarare: si è solo aggiunta).
 */
export function planLineText(line: PlanCompletionReport['planLine']): string | null {
  if (!line || line.plannedBefore <= 0) return null;
  if (line.fromPlan === 0) return `in più rispetto al piano (${line.plannedBefore === 1 ? 'la dose prevista era già registrata' : `le ${line.plannedBefore} dosi previste erano già registrate`})`;
  const left = line.remaining > 0 ? `ne ${line.remaining === 1 ? 'resta' : 'restano'} ${line.remaining} da fare` : 'il piano per questa ricetta è fatto';
  return line.extra > 0
    ? `${dosi(line.fromPlan)} del piano e ${line.extra} in più: ${left}`
    : `contat${line.fromPlan === 1 ? 'a' : 'e'} fra le ${line.plannedBefore} del piano: ${left}`;
}
