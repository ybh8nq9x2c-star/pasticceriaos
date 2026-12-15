// Vendite: SOLO letture. Gli stessi aggregati, periodi e avvertenze di Analytics
// (modules/sales/analytics + coverage): giorno operativo Europe/Rome, intero
// periodo calcolato nel database. Una vendita non si registra da qui: nasce dallo
// scontrino della cassa (ADR 015); `sales.record` resta per il regime manuale.
import { z } from 'zod';
import { formatCurrency } from '@/lib/utils';
import * as analytics from '@/modules/sales/analytics';
import { COVERAGE_LABEL, comparePeriods, coverageDetail, previousPeriod, summarizePeriod, type SalesDay } from '@/modules/sales/coverage';
import { getFiscalPolicy } from '@/modules/identity/service';
import { fiscalPolicy, salesValueBasis } from '@/modules/identity/fiscal-regime';
import { READERS, type ActionContext, type ReadAction } from '../contract';
import { formatDate, formatQty, soldQuantity } from '../language';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const period = { from: isoDate, to: isoDate, label: z.string().max(80) };
const euro = (n: number) => `€${formatCurrency(n)}`;
const receipts = (n: number) => `${n} ${n === 1 ? 'scontrino' : 'scontrini'}`;
const clock = (now: Date) => new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }).format(now);
const time = (iso: string) => new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const span = (from: string, to: string) => (from === to ? formatDate(from) : `dal ${formatDate(from)} al ${formatDate(to)}`);

function sourceLine(ctx: ActionContext, regime: string): string {
  return `Fonte: ${regime === 'pos' ? 'scontrini della cassa' : 'vendite registrate (regime manuale)'} · giorni di calendario italiani · letto alle ${clock(ctx.now)}.`;
}

/** Base IVA del valore (104). Se il profilo non si legge vale il comportamento di prima: regime non indicato. */
const vatBasis = () => getFiscalPolicy().catch(() => fiscalPolicy(null, null)).then(salesValueBasis);

const NOT_CASH = 'È il valore degli scontrini, non l\'incasso: i pagamenti non sono fra i dati ricevuti.';

type SalesUnits = Awaited<ReturnType<typeof analytics.getUnitsSold>> | null;
function unitLines(units: SalesUnits): string[] {
  if (!units) return ['• Quantità per unità di vendita non disponibili.'];
  return units.map(({ unit, quantity }) => unit === 'pz' ? `• Pezzi venduti: ${formatQty(quantity)}`
    : unit === 'porzioni' ? `• Porzioni vendute: ${formatQty(quantity)}` : `• ${soldQuantity(quantity, unit)}`);
}

function dayLines(d: SalesDay, basis: string, units: SalesUnits): string[] {
  // Un giorno senza dati dalla cassa non ha un valore da dire.
  if (d.coverage === 'no_data') return [`• ${COVERAGE_LABEL.no_data}: ${coverageDetail(d)}`];
  return [
    `• Scontrini: ${d.receipts}${d.reversedReceipts > 0 ? ` (${d.reversedReceipts} ${d.reversedReceipts === 1 ? 'annullato' : 'annullati'})` : ''}`,
    `• Valore: ${euro(d.netAmount)} al netto degli annulli, ${basis}${d.reversedReceipts > 0 ? ` (${euro(d.grossAmount)} lordi, ${euro(d.reversedAmount)} annullati)` : ''}`,
    ...(d.amountMissing > 0 ? [`• ${receipts(d.amountMissing)} senza importo: non ${d.amountMissing === 1 ? 'è compreso' : 'sono compresi'} nel valore.`] : []),
    ...unitLines(units),
    ...(d.unitsUnlinked > 0 ? ['• Alcuni articoli non sono collegati a una ricetta.'] : []),
    `• ${COVERAGE_LABEL[d.coverage]}: ${coverageDetail(d)}`,
  ];
}

export const summary: ReadAction<{ from: string; to: string; label: string }> = {
  id: 'sales.summary', kind: 'read', domain: 'banco', roles: READERS,
  effects: 'Nessuno: valore e numero degli scontrini del periodo, con copertura dei giorni e confronto con il periodo precedente.',
  service: 'sales-analytics.getSalesDaily (sales_daily)',
  schema: z.object(period).strict(),
  async answer({ from, to, label }, ctx) {
    const [days, regime, basis, units] = await Promise.all([
      analytics.getSalesDaily(from, to), analytics.getSalesRegime(), vatBasis(),
      analytics.getUnitsSold(from, to).catch(() => null),
    ]);
    if (days.length === 1) {
      return [`Vendite di ${label} (${formatDate(from)}):`, ...dayLines(days[0], basis, units), NOT_CASH, sourceLine(ctx, regime.regime)];
    }
    const total = summarizePeriod(days);
    const before = previousPeriod(from, to);
    const comparison = comparePeriods(total, summarizePeriod(await analytics.getSalesDaily(before.from, before.to)));
    return [
      `Vendite di ${label} (${span(from, to)}):`,
      `• Scontrini: ${total.receipts}${total.reversedReceipts > 0 ? ` (${total.reversedReceipts} annullati)` : ''}`,
      `• Valore: ${euro(total.netAmount)} al netto degli annulli, ${basis}${total.reversedReceipts > 0 ? ` (${euro(total.grossAmount)} lordi, ${euro(total.reversedAmount)} annullati)` : ''}`,
      ...unitLines(units),
      ...(comparison.deltaAmount !== null
        ? [`• ${comparison.deltaAmount >= 0 ? '+' : '−'}${euro(Math.abs(comparison.deltaAmount))}${comparison.deltaPercent !== null ? ` (${comparison.deltaPercent >= 0 ? '+' : '−'}${formatQty(Math.abs(comparison.deltaPercent))}%)` : ''}. ${comparison.note}`]
        : [`• ${comparison.note}`]),
      ...(total.caveats.length > 0 ? [`Attenzione: ${total.caveats.join('; ')}.`] : ['Tutti i giorni del periodo sono verificati.']),
      NOT_CASH,
      sourceLine(ctx, regime.regime),
    ];
  },
};

export const topProducts: ReadAction<{ from: string; to: string; label: string; recipeIds?: string[] }> = {
  id: 'sales.top_products', kind: 'read', domain: 'banco', roles: READERS,
  effects: 'Nessuno: prodotti più venduti del periodo per quantità (pezzi o porzioni), annulli esclusi.',
  service: 'sales-analytics.getTopProducts (sales_top_products)',
  schema: z.object({ ...period, recipeIds: z.array(z.string().uuid()).max(10).optional() }).strict(),
  async answer({ from, to, label, recipeIds }, ctx) {
    // La ricerca puntuale filtra PRIMA dell'aggregazione. La classifica è limitata a 50.
    const [all, days, regime] = await Promise.all([
      recipeIds?.length ? analytics.getProductsByRecipeIds(from, to, recipeIds) : analytics.getTopProducts(from, to, 8),
      analytics.getSalesDaily(from, to), analytics.getSalesRegime(),
    ]);
    const total = summarizePeriod(days);
    const warn = total.caveats.length > 0 ? [`Attenzione: ${total.caveats.join('; ')}.`] : [];
    if (recipeIds && recipeIds.length > 0) {
      // Una domanda su prodotti precisi: la risposta nomina ciascuno, anche quando non risulta venduto.
      const asked = recipeIds.flatMap((id) => {
        const found = all.filter((p) => p.recipeId === id);
        const name = ctx.catalog.recipes.find((r) => r.id === id)?.name ?? 'Prodotto';
        return found.length ? found.map(p => `• ${p.productName}: ${soldQuantity(p.quantity, p.unit)} in ${receipts(p.receipts)}`)
          : [`• ${name}: nessuna vendita negli scontrini ricevuti`];
      });
      return [`Venduto ${label} (${span(from, to)}):`, ...asked, ...warn, sourceLine(ctx, regime.regime)];
    }
    if (all.length === 0) return [`Prodotti più venduti ${label} (${span(from, to)}): nessuna riga di vendita negli scontrini ricevuti.`, ...warn, sourceLine(ctx, regime.regime)];
    return [
      `Prodotti più venduti ${label} (${span(from, to)}), per quantità:`,
      ...all.slice(0, 8).map((p, i) => `${i + 1}. ${p.productName}: ${soldQuantity(p.quantity, p.unit)} in ${receipts(p.receipts)}${p.linked ? '' : ' · non collegato a una ricetta'}`),
      ...warn,
      sourceLine(ctx, regime.regime),
    ];
  },
};

const RECEIPTS_PER_PAGE = 10;

export const dayReceipts: ReadAction<{ day: string; label: string; reversals?: boolean; page?: number }> = {
  id: 'sales.receipts', kind: 'read', domain: 'banco', roles: READERS,
  effects: 'Nessuno: gli scontrini di un giorno (ora, numero, importo, stato), con la copertura del giorno.',
  service: 'sales-analytics.listSalesForDay (sales_for_day)',
  schema: z.object({ day: isoDate, label: z.string().max(80), reversals: z.boolean().optional(), page: z.number().int().min(1).max(9999).optional() }).strict(),
  async answer({ day, label, reversals, page = 1 }, ctx) {
    const offset = (page - 1) * RECEIPTS_PER_PAGE;
    const [shown, days, regime, basis] = await Promise.all([analytics.listSalesForDay(day, RECEIPTS_PER_PAGE, offset), analytics.getSalesDaily(day, day), analytics.getSalesRegime(), vatBasis()]);
    const d = days[0];
    if (d.receipts === 0) return [`Scontrini di ${label} (${formatDate(day)}): nessuno ricevuto.`, `${COVERAGE_LABEL[d.coverage]}: ${coverageDetail(d)}`, sourceLine(ctx, regime.regime)];
    const pages = Math.ceil(d.receipts / RECEIPTS_PER_PAGE);
    const remaining = d.receipts - offset - shown.length;
    const date = day.split('-').reverse().join('/');
    if (page > pages) return ['Gli scontrini del ' + date + ' occupano ' + pages + ' pagine.'];
    const reversed = shown.filter(s => s.status === 'reversed' || s.status === 'void');
    return [
      ...(reversals ? [
        reversed.length ? `Scontrini annullati tra quelli mostrati · ${reversed.length}.`
          : 'Tra gli scontrini mostrati non risultano annulli.',
        'Per verificare lo storno confronta numero e ora con lo scontrino della cassa.',
      ] : []),
      `Scontrini di ${label} (${formatDate(day)}): ${d.receipts}, per ${euro(d.netAmount)} al netto degli annulli, ${basis}.`,
      ...shown.map((s) => `• ${time(s.soldAt)} · n. ${s.externalSaleId}${s.externalStoreId ? ` (cassa ${s.externalStoreId})` : ''} · ${s.totalAmount === null ? 'importo non comunicato' : euro(s.totalAmount)}${s.status === 'reversed' || s.status === 'void' ? ' · annullato' : ''}`),
      ...(pages > 1 ? ['Pagina ' + page + ' di ' + pages + '.'] : []),
      ...(remaining > 0 ? [`…e altri ${remaining}: l'elenco completo è nel sito, in Analytics → ${formatDate(day)}.`,
        'Per continuare scrivi «scontrini del ' + date + ' pagina ' + (page + 1) + '».'] : []),
      `${COVERAGE_LABEL[d.coverage]}: ${coverageDetail(d)}`,
      sourceLine(ctx, regime.regime),
    ];
  },
};
