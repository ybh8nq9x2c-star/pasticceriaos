// Le risposte usano i valori della pagina. Nessuna azione successiva, nemmeno per il titolare.
import { z } from 'zod';
import { addDays } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { FACT_LABELS } from '@/lib/fact-state';
import { formatCurrency, formatDate } from '@/lib/utils';
import { getStockAnalytics } from '@/modules/inventory/analytics';
import { getPeriodResult } from '@/modules/reporting/period-result';
import { getDemandAnalytics } from '@/modules/sales/demand';
import { READERS, type ActionContext, type ReadAction } from '../contract';
import { formatQty, soldQuantity } from '../language';

const date = z.string().date();
const period = z.object({ from: date, to: date }).strict()
  .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) <= 365 * 86_400_000);
const demand = z.object({ targetDay: date, recipeIds: z.array(z.string().uuid()).max(4) }).strict();
const euro = (n: number | null) => n === null ? 'dato mancante' : `${formatCurrency(n / 100)} €`;
const percent = (n: number | null) => n === null ? '' : ` (${formatQty(n)}%)`;
const qty = (n: number | null) => n === null ? FACT_LABELS.to_verify.toLowerCase() : formatQty(n);
const stamp = (ctx: ActionContext) => ctx.now.toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' });
const notices = (warnings: string[]) => warnings.length > 3
  ? [...warnings.slice(0, 3), 'Altri avvisi in Analisi sul sito.'] : warnings;

export const stockValue: ReadAction<Record<string, never>> = {
  id: 'analytics.stock_value', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Solo consultazione delle giacenze e della quota in scadenza senza impiego previsto.',
  service: 'inventory.getStockAnalytics', schema: z.object({}).strict(),
  async answer(_, ctx) {
    const s = await getStockAnalytics();
    const partial = (n: number) => n > 0 ? ` (parziale, ${n === 1 ? 'una voce' : n + ' voci'} senza prezzo)` : '';
    const today = s.bands.find(b => b.key === 'today');
    const expired = s.bands.find(b => b.key === 'expired');
    const undated = s.bands.find(b => b.key === 'undated');
    return [
      `Scorte ai prezzi correnti · ${euro(s.balanceCents)}${partial(s.unpricedProducts)}.`,
      ...(today ? [`In scadenza oggi · ${euro(today.valueCents)}${partial(today.unpriced)}. Senza impiego previsto · ${euro(s.todayUncoveredCents)}.`] : []),
      `Da oggi al ${formatDate(s.through)} · ${euro(s.expiring.valueCents)} in scadenza${partial(s.expiring.unpriced)}. Coperti dal piano · ${euro(s.plannedCents)}. Senza impiego previsto · ${euro(s.uncoveredCents)}.`,
      ...(expired ? [`Scaduti · ${euro(expired.valueCents)}${partial(expired.unpriced)}.`] : []),
      ...(undated?.count ? [`Senza data · ${euro(undated.valueCents)}${partial(undated.unpriced)}.`] : []),
      ...(s.anomalies.length ? [`Righe da verificare escluse dalla stima per scadenza · ${s.anomalies.length}.`] : []),
      ...(!s.plansAvailable ? ['Il piano non è disponibile.'] : []),
      'Il valore in scadenza è già nel saldo. La quota a rischio è una stima. Banco escluso.',
      `Magazzino e piani di produzione · ${stamp(ctx)}`,
    ];
  },
};

export const periodResult: ReadAction<z.infer<typeof period>> = {
  id: 'analytics.period_result', kind: 'read', domain: 'riepiloghi', roles: ['owner'],
  effects: 'Solo consultazione del risultato e dei costi aggregati del periodo.',
  service: 'reporting.getPeriodResult', schema: period,
  async answer({ from, to }, ctx) {
    if (to > ctx.today) throw new BusinessRuleError('Indica un periodo che termini al più tardi oggi.');
    const r = await getPeriodResult(from, to);
    return [
      from === to ? formatDate(from) : `Dal ${formatDate(from)} al ${formatDate(to)}`,
      r.resultCents === null ? 'Risultato gestionale non disponibile.' :
        `Risultato gestionale${r.estimated ? ' stimato' : ''} · ${euro(r.resultCents)}${percent(r.resultPct)}.`,
      `Valore degli scontrini · ${euro(r.grossCents)}. Ricavi netti · ${euro(r.revenueCents)}. Giorni verificati · ${r.verifiedDays} su ${r.days}.`,
      `Food cost · ${euro(r.foodCents)}${percent(r.foodPct)}. Scarti · ${euro(r.wasteCents)}.`,
      `Personale · ${euro(r.staffCents)}. Energia · ${euro(r.energyCents)}. Altre spese · ${euro(r.otherCostsCents)}.`,
      ...r.expenseDetails.map(item=>item.label+' · '+euro(item.cents)),
      'Sono esclusi ammortamenti, interessi e imposte.',
      ...r.warnings,
      `Vendite, magazzino e costi registrati · ${stamp(ctx)}`,
    ];
  },
};

export const productionNeed: ReadAction<z.infer<typeof demand>> = {
  id: 'analytics.production_need', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Solo consultazione delle vendite, della media storica e delle quantità suggerite.',
  service: 'sales.getDemandAnalytics', schema: demand,
  async answer({ targetDay, recipeIds }, ctx) {
    if (targetDay < ctx.today || targetDay > addDays(ctx.today, 31)) throw new BusinessRuleError('Scegli un giorno da oggi ai prossimi 31 giorni.');
    if (recipeIds.some(id => !ctx.catalog.recipes.some(r => r.id === id))) throw new BusinessRuleError('Ricetta non disponibile.');
    const d = await getDemandAnalytics(addDays(ctx.today, -29), ctx.today, targetDay);
    const rows = recipeIds.length ? recipeIds.map(id => d.rows.find(r => r.recipeId === id)) : d.rows.slice(0, 4);
    return [
      `Produzione del ${formatDate(targetDay)} · vendite dal ${formatDate(d.from)} al ${formatDate(d.to)}.`,
      ...(rows.length ? [] : ['Non ho dati per stimare la domanda.']),
      ...rows.flatMap((r, i) => {
        if (!r) return [`${ctx.catalog.recipes.find(v => v.id === recipeIds[i])?.name} · storico non disponibile.`];
        return [
          `${r.name} · ${r.sold === null ? 'venduto da verificare' : `venduto ${soldQuantity(r.sold, r.unit)}`}. Giorni confrontabili ${r.validDays}, esclusi ${r.excludedDays}.`,
          r.weighted === null ? 'Media ponderata non disponibile.' : `Media ponderata · ${qty(r.weighted)} pezzi sugli ultimi ${r.width} giorni confrontabili.`,
          `Stima al banco · ${r.forecast === null ? 'non disponibile' : `${soldQuantity(r.forecast, 'pz')} (${r.method})`}. Ritiri ${qty(r.booked)}, disponibili ${qty(r.available)}, già in piano ${qty(r.planned)}.`,
          r.extraPieces === null ? 'Nessuna quantità suggerita.' : `Da aggiungere · ${soldQuantity(r.extraPieces, 'pz')}${r.extraBatches === null ? '' : ` (${qty(r.extraBatches)} ${r.extraBatches === 1 ? 'dose' : 'dosi'})`}.`,
          ...(r.pickupShortage ? [`${r.pickupShortage === 1 ? 'Manca un pezzo' : `Mancano ${qty(r.pickupShortage)} pezzi`} per coprire i ritiri.`] : []),
          ...(r.mae !== null ? [`Errore assoluto medio · ${qty(r.mae)} pezzi.`] : []),
          ...notices(r.warnings),
        ];
      }),
      ...notices(d.warnings),
      ...(rows.length && !recipeIds.length && d.rows.length > rows.length ? ['Altri prodotti in Analisi sul sito.'] : []),
      `Vendite, ritiri e piano · ${stamp(ctx)}. Verifica forno e personale. Il piano resta invariato.`,
    ];
  },
};
