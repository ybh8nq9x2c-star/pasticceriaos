import { addDays } from '@/lib/business-calendar';
import { z } from 'zod';
import { amountsSchema, labels, overheads, quota, type Expense } from '@/modules/expenses/model';
import { daysBetween, summarizePeriod, type SalesDay } from '@/modules/sales/coverage';

const integer = z.number().int().safe();
export const monthData = z.object({
  month: z.string().date(),
  amounts: amountsSchema.nullable(),
  estimated: z.boolean(),
  tickets: integer,
  gross: integer,
  problems: integer,
  inferred: z.boolean(),
  revenue: integer.nullable(),
  lines: integer,
  priced: integer,
  food: integer.nullable(),
  waste: integer.nullable(),
  discards: integer,
});
type MonthData = z.infer<typeof monthData>;

const total = (list: (number | null)[]) =>
  list.reduce<number | null>((a, b) => (a === null || b === null ? null : a + b), 0);
const percent = (cost: number | null, sales: number | null) =>
  cost !== null && sales !== null && sales > 0 ? Math.round((cost * 1000) / sales) / 10 : null;

function monthBreakdown(m: MonthData, from: string, to: string) {
  const month = m.month.slice(0, 7);
  const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const first = from.startsWith(month) ? +from.slice(-2) : 1;
  const last = to.startsWith(month) ? +to.slice(-2) : days;
  const part = (key: Expense, fallback: number | null = null) => {
    const value = m.amounts?.[key];
    return value == null ? fallback : quota(value, days, first, last);
  };
  const food = part('food', m.food);
  const waste = part('waste', m.waste);
  const missing: string[] = overheads.filter((key) => m.amounts?.[key] == null).map((k) => labels[k]);
  if (food === null) missing.push(labels.food);
  if (waste === null) missing.push(labels.waste);
  return {
    month,
    missing,
    food,
    waste,
    partial: first > 1 || last < days,
    estimated: m.estimated,
    staff: part('staff'),
    energy: part('energy'),
    other: overheads.filter((k) => k !== 'staff' && k !== 'energy').map((key) => ({ key, cents: part(key) })),
    manualFood: m.amounts?.food != null,
    manualWaste: m.amounts?.waste != null,
    lines: m.lines,
    priced: m.priced,
    discards: m.discards,
  };
}

export function calculateResult(from: string, to: string, days: SalesDay[], rows: MonthData[]) {
  const summary = summarizePeriod(days);
  const coverage = summary.byCoverage;
  const expectedMonths = [...new Set(days.map((d) => d.day.slice(0, 7) + '-01'))];
  if (
    summary.days !== daysBetween(from, to) ||
    summary.from !== from ||
    summary.to !== to ||
    days.some((d, i) => d.day !== addDays(from, i)) ||
    expectedMonths.length !== rows.length ||
    rows.some((r, i) => r.month !== expectedMonths[i])
  ) {
    throw new Error('Serie economica incompleta.');
  }
  const months = rows.map((r) => monthBreakdown(r, from, to));
  const warnings = [...summary.caveats];
  const mismatch = rows.some((row) => {
    const part = summarizePeriod(days.filter((d) => d.day.startsWith(row.month.slice(0, 7))));
    return row.tickets !== part.receipts - part.reversedReceipts || row.gross !== Math.round(part.netAmount * 100);
  });
  if (mismatch) warnings.push('Le vendite sono cambiate durante la lettura. Aggiorna i dati.');
  const unknown =
    coverage.no_data + coverage.incomplete > 0 ||
    summary.amountMissing > 0 ||
    mismatch ||
    days.some((d) => d.pendingReturns || d.missingClosures || d.pendingEvents);
  const noEvidence = summary.receipts === 0 && !coverage.complete;
  const grossCents = unknown || noEvidence ? null : Math.round(summary.netAmount * 100);
  if (noEvidence && !coverage.no_data) warnings.push('Nessuno scontrino o chiusura a zero per il periodo.');
  const problems = rows.reduce((n, r) => n + r.problems, 0);
  if (problems)
    warnings.push(
      'Scontrini da riconciliare (' + problems + '). Controlla importi di riga, aliquote e regime IVA del mese.',
    );
  if (rows.some((r) => r.inferred)) warnings.push('Per alcune righe l’aliquota viene dalla ricetta.');
  const revenueCents = grossCents === null || problems ? null : total(rows.map((r) => r.revenue));
  const foodCents =
    grossCents === null && !months.every((m) => m.manualFood) ? null : total(months.map((m) => m.food));
  const wasteCents = total(months.map((m) => m.waste));
  const staffCents = total(months.map((m) => m.staff));
  const energyCents = total(months.map((m) => m.energy));
  const expenseDetails = months[0].other.map(({ key }, index) => ({
    label: labels[key],
    cents: total(months.map((m) => m.other[index].cents)),
  }));
  const otherCostsCents = total(expenseDetails.map((item) => item.cents));
  const costs = total([foodCents, wasteCents, staffCents, energyCents, otherCostsCents]);
  const resultCents = revenueCents === null || costs === null ? null : revenueCents - costs;
  const missingMonths = months.filter((m) => m.missing.length);
  if (missingMonths.length)
    warnings.push('Costi da completare per ' + missingMonths.map((m) => m.month).join(', ') + '.');
  if (months.some((m) => m.partial) && rows.some((r) => r.amounts))
    warnings.push('Costi mensili ripartiti per giorni di calendario.');
  if (months.some((m) => m.estimated)) warnings.push('Almeno un mese contiene importi provvisori.');
  if (months.some((m) => m.manualFood || m.manualWaste))
    warnings.push('I totali mensili inseriti per materie prime o scarti sostituiscono le relative stime.');
  if (months.some((m) => (!m.manualFood && m.lines) || (!m.manualWaste && m.discards)))
    warnings.push(
      'Stima di materie prime o scarti ai prezzi di registrazione e alle rese di ricetta, dove disponibili.',
    );
  if (months.some((m) => !m.manualWaste)) warnings.push('Gli scarti comprendono solo le uscite registrate.');
  return {
    from,
    to,
    grossCents,
    revenueCents,
    foodCents,
    foodPct: percent(foodCents, revenueCents),
    wasteCents,
    staffCents,
    energyCents,
    otherCostsCents,
    expenseDetails,
    resultCents,
    resultPct: percent(resultCents, revenueCents),
    warnings,
    estimated:
      summary.caveats.length > 0 ||
      unknown ||
      rows.some((r) => r.inferred) ||
      months.some((m) => m.partial || m.estimated || (!m.manualFood && m.lines > 0) || !m.manualWaste),
    months,
    verifiedDays: coverage.complete,
    days: summary.days,
    recordedCents:
      summary.receipts > summary.amountMissing + summary.reversedReceipts ||
      (coverage.complete && !summary.amountMissing)
        ? Math.round(summary.netAmount * 100)
        : null,
  };
}
export type PeriodResult = ReturnType<typeof calculateResult>;
