// Letture di R5 (ADR 015): SOLO consultazioni, con gli stessi calcoli e le stesse
// parole del sito. Nessuna scrittura, nessuna impostazione.
//   • costs.recipe_change — «perché il costo della brioche è cambiato?»: lo stesso
//     confronto di Oggi → Costi (modules/reporting/cost-trend), ricetta di oggi ai
//     prezzi di allora, con il motivo preso dal registro dei prezzi;
//   • purchases.spend — «quanto abbiamo speso questo mese?»: la spesa mensile di
//     Analytics (ordini ricevuti), dichiarata per quello che è;
//   • queue.causes — «cosa c'è da decidere?»: la coda «Da confermare» per causa.
import { monthlyVatText } from '@/modules/fiscal/monthly';
import { getVatMonthly } from '@/modules/fiscal/service';
import { z } from 'zod';
import { formatUnitPrice } from '@/lib/price-format';
import { sourceStampText } from '@/lib/source-status';
import { formatCurrency } from '@/lib/utils';
import type { UnitOfMeasure } from '@/lib/database.types';
import { queueTotals } from '@/modules/activity/decision-queue';
import { readDecisionQueue } from '@/modules/activity/queue-service';
import * as catalog from '@/modules/catalog/service';
import { costTrend } from '@/modules/reporting/cost-trend';
import * as reporting from '@/modules/reporting/service';
import { getFiscalPolicy, getFiscalProfile } from '@/modules/identity/service';
import { VAT_REGIME_SHORT, fiscalPolicy, purchaseSpendBasis } from '@/modules/identity/fiscal-regime';
import { READERS, type ReadAction } from '../contract';
import { siteLink } from '../site-link';

const euro = (n: number) => `€${formatCurrency(n)}`;
const clock = (now: Date) => new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }).format(now);
const dayLong = (iso: string) => new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', timeZone: 'Europe/Rome' }).format(new Date(iso));
const monthLong = (month: string) => new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}T12:00:00Z`));
const price = (value: number, unit: string) => formatUnitPrice(value, unit as UnitOfMeasure, { derived: false });

export const TREND_DAYS = 30;
const CALC_NOTE = 'È un calcolo: la ricetta di oggi ai prezzi di allora. Le dosi non hanno uno storico, quindi una modifica alla ricetta non compare in questo confronto.';

export const recipeCostChange: ReadAction<{ recipeId: string }> = {
  id: 'costs.recipe_change', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: costo ingredienti per porzione di una ricetta e che cosa lo ha cambiato negli ultimi 30 giorni, dal registro dei prezzi.',
  service: 'reporting.getRecipeCostBreakdown + catalog.getPriceTimeline (cost-trend)',
  schema: z.object({ recipeId: z.string().uuid() }).strict(),
  async answer({ recipeId }, ctx) {
    const [recipe, lines] = await Promise.all([catalog.getRecipe(recipeId), reporting.getRecipeCostBreakdown(recipeId)]);
    const source = `Fonte: ricetta e registro dei prezzi · letto alle ${clock(ctx.now)}.`;
    if (lines.length === 0) return [`${recipe.name}: la ricetta non ha ingredienti, quindi non c'è un costo da calcolare.`, source];

    const missing = lines.filter((l) => l.unitPrice === null || l.lineCost === null);
    if (missing.length > 0 || !(recipe.basePortions > 0)) {
      return [
        `${recipe.name}: il costo non è completo, quindi non c'è un confronto da fare.`,
        ...(missing.length > 0 ? [`Manca un prezzo utilizzabile per: ${missing.map((l) => l.ingredientName).join(', ')}.`] : ['Manca il numero di porzioni della ricetta.']),
        `Si completa dal sito, in Ricette › ${recipe.name} › Costo${siteLink(`/recipes/${recipeId}/costo`) ? `: ${siteLink(`/recipes/${recipeId}/costo`)}` : ''}.`,
        source,
      ];
    }

    const since = new Date(ctx.now.getTime() - TREND_DAYS * 86_400_000).toISOString();
    const ids = [...new Set(lines.map((l) => l.ingredientProductId))];
    const events = await catalog.getPriceTimeline(ids);
    const trend = costTrend({ basePortions: recipe.basePortions, lines, events, since });
    const today = lines.reduce((s, l) => s + (l.lineCost as number), 0) / recipe.basePortions;

    if (trend.kind === 'not_comparable') {
      return [
        `${recipe.name}: oggi il costo ingredienti è ${euro(today)} a porzione.`,
        trend.reason === 'unit_changed'
          ? `Non posso confrontarlo con ${TREND_DAYS} giorni fa: l'unità di un prezzo è cambiata nel periodo.`
          : `Non posso confrontarlo con ${TREND_DAYS} giorni fa: allora mancava il prezzo registrato di almeno un ingrediente.`,
        source,
      ];
    }
    const period = `Rispetto al ${dayLong(trend.since)} (${TREND_DAYS} giorni fa), con la ricetta di oggi`;
    if (trend.direction === 'same' && !trend.changes.length) {
      return [`${recipe.name}: costo ingredienti per porzione invariato, ${euro(trend.currentPerPortion)}.`, `${period}.`, CALC_NOTE, source];
    }
    // Da dove viene il prezzo che ha fatto cambiare il costo: lo stesso «origine del prezzo» della scheda ingrediente.
    const origins = await catalog.getPriceOrigins(trend.changes.map((c) => c.ingredientProductId)).catch(() => null);
    // Un prezzo può essere cambiato anche se la variazione a porzione è
    // inferiore a mezzo centesimo. In tal caso mostra il costo della dose.
    const perDose = (portionCost: number) => '€' + (portionCost * recipe.basePortions)
      .toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    return [
      trend.direction === 'same'
        ? `${recipe.name} · Costo ingredienti per dose da ${perDose(trend.previousPerPortion)} a ${perDose(trend.currentPerPortion)}. A porzione la differenza è inferiore a mezzo centesimo.`
        : `${recipe.name}: il costo ingredienti per porzione è ${trend.direction === 'up' ? 'aumentato' : 'diminuito'} di ${euro(Math.abs(trend.delta))}, da ${euro(trend.previousPerPortion)} a ${euro(trend.currentPerPortion)}.`,
      `${period}. Motivo, dal registro dei prezzi:`,
      ...trend.changes.map((c) => {
        const origin = origins?.get(c.ingredientProductId);
        return `• ${c.ingredientName}: da ${price(c.from, c.unit)} a ${price(c.to, c.unit)}, prezzo registrato il ${dayLong(c.changedAt)}${origin ? ` · ${origin.label}` : ''}`;
      }),
      ...(origins === null ? ['L\'origine dei prezzi non si è letta: il motivo resta il cambio di prezzo, senza la fonte.'] : []),
      CALC_NOTE,
      source,
    ];
  },
};

/** I mesi richiesti, dal più recente: 'YYYY-MM-01'. */
export function lastMonths(today: string, months: number): string[] {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
  });
}

export const purchaseSpend: ReadAction<{ months: number }> = {
  id: 'purchases.spend', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: spesa per acquisti mese per mese, dagli ordini ricevuti (la stessa di Analytics).',
  service: 'reporting.getMonthlySpend (v_monthly_purchase_spend)',
  schema: z.object({ months: z.number().int().min(1).max(12) }).strict(),
  async answer({ months }, ctx) {
    const wanted = lastMonths(ctx.today, months);
    const [spend, policy] = await Promise.all([reporting.getMonthlySpend(months), getFiscalPolicy().catch(() => fiscalPolicy(null, null))]);
    const rows = new Map(spend.map((r) => [r.month.slice(0, 10), r]));
    const total = wanted.reduce((s, month) => s + (rows.get(month)?.totalSpend ?? 0), 0);
    return [
      months === 1 ? 'Spesa per acquisti di questo mese:' : `Spesa per acquisti, ultimi ${months} mesi:`,
      ...wanted.map((month, i) => {
        const r = rows.get(month);
        const label = `${monthLong(month)}${i === 0 ? ' (in corso)' : ''}`;
        return r && r.ordersReceived > 0
          ? `• ${label}: ${euro(r.totalSpend)} · ${r.ordersReceived} ${r.ordersReceived === 1 ? 'ordine ricevuto' : 'ordini ricevuti'}`
          : `• ${label}: nessun ordine ricevuto`;
      }),
      ...(months > 1 ? [`Totale del periodo: ${euro(total)}.`] : []),
      `È la spesa degli ordini ricevuti, ai prezzi dell'ordine (un calcolo), ${purchaseSpendBasis(policy)}: non sono le fatture né i pagamenti. BakeryOS non registra pagamenti, né in entrata né in uscita.`,
      'Per il valore degli scontrini dello stesso periodo scrivi «quanto abbiamo venduto questo mese».',
      `Fonte: ordini ai fornitori ricevuti · letto alle ${clock(ctx.now)}.`,
    ];
  },
};

// «che regime IVA ho?»: il profilo fiscale (104) e che cosa vuol dire per le cifre della chat.
// Solo lettura: il regime è un'impostazione e dal canale non si cambia (088, P0261; guida site.vat_regime).
export const vatRegime: ReadAction<Record<string, never>> = {
  id: 'fiscal.regime', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: regime IVA e forma giuridica della pasticceria, con la base IVA delle cifre date in chat.',
  service: 'identity.getFiscalProfile (organizations, 038 + 104)',
  schema: z.object({}).strict(),
  async answer(_input, ctx) {
    const profile = await getFiscalProfile();
    const policy = fiscalPolicy(profile.vatRegime, profile.legalForm);
    const head = profile.vatRegime
      ? `Regime IVA: ${VAT_REGIME_SHORT[profile.vatRegime]}.`
      : policy.regime === 'ordinario'
        ? 'Regime IVA: Ordinario (una società non può essere in forfettario).'
        : 'Regime IVA: non indicato.';
    return [
      head,
      policy.summary,
      policy.salesCarryVat
        ? 'Qui in chat: il valore degli scontrini è IVA inclusa, la spesa per acquisti e i costi delle ricette sono IVA esclusa.'
        : 'Qui in chat: il valore degli scontrini non ha IVA, la spesa per acquisti e i costi delle ricette sono IVA esclusa (in forfettario l\'IVA pagata è un costo in più).',
      'Il regime si cambia solo dal sito: Impostazioni → Dati fiscali (lo fa il titolare). Se hai dubbi sul tuo regime, chiedi al commercialista.',
      `Fonte: dati fiscali della pasticceria · letto alle ${clock(ctx.now)}.`,
    ];
  },
};

// «IVA di novembre?»: il riepilogo IVA del mese (108), le stesse cifre del grafico in Analisi.
// È una stima gestionale e lo dice; la liquidazione resta fuori (guida none.vat_settlement).
export const vatMonthly: ReadAction<{ month: string }> = {
  id: 'fiscal.vat_month', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: IVA sulle vendite e sulle fatture d\'acquisto di un mese, per aliquota (stima gestionale, la stessa di Analisi). Non è la liquidazione.',
  service: 'fiscal.getVatMonthly (vat_monthly, 108)',
  schema: z.object({ month: z.string().regex(/^20\d{2}-(?:0[1-9]|1[0-2])-01$/u) }).strict(),
  async answer({ month }, ctx) {
    if (month > ctx.today) return [`${month.slice(0, 7)} non è ancora iniziato: posso dirti l'IVA dei mesi fino a questo.`];
    const report = await getVatMonthly({ months: [month] });
    return [
      ...monthlyVatText(report.months[0], report.regime),
      `Fonte: vendite registrate e fatture d'acquisto in archivio · letto alle ${clock(ctx.now)}.`,
    ];
  },
};

export const decisionCauses: ReadAction<Record<string, never>> = {
  id: 'queue.causes', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: le eccezioni aperte raggruppate per causa (scontrini fermi, banco sotto zero, documenti, lotti), con la correzione di ciascuna.',
  service: 'activity.readDecisionQueue (decision-queue)',
  schema: z.object({}).strict(),
  async answer() {
    const { groups, source } = await readDecisionQueue();
    const stamp = sourceStampText(source);
    if (groups.length === 0) {
      return source.state === 'ok'
        ? ['Nessuna eccezione aperta: scontrini, banco, documenti e lotti sono a posto.', `${stamp}.`]
        : ['Non posso dire che non ci siano eccezioni: una fonte non si è letta.', `${stamp}.`];
    }
    const totals = queueTotals(groups);
    const queueUrl = siteLink('/activity?coda=oggi');
    return [
      `Da decidere adesso: ${totals.occurrences} ${totals.occurrences === 1 ? 'cosa' : 'cose'}, ${totals.causes} ${totals.causes === 1 ? 'causa' : 'cause'}.`,
      ...groups.flatMap((g, i) => {
        const url = siteLink(g.fix.href);
        const where = g.channel.where === 'chat'
          ? `Scrivi: «${g.channel.say}»`
          : `Dal sito${url ? `: ${url}` : ' (Da confermare)'} · ${g.channel.reason}`;
        return [
          `${i + 1}. ${g.title}`,
          ...g.items.slice(0, 3).map((item) => `   • ${item.label}`),
          ...(g.count > 1 && g.items.length + g.more > 3 ? [`   …e altre ${g.items.length + g.more - 3}`] : []),
          ...(g.fix.resolvesAll && g.count > 1 ? [`   Una sola correzione sistema tutte le ${g.count} occorrenze.`] : []),
          `   ${where}`,
        ];
      }),
      ...(queueUrl ? [`La coda completa è nel sito: ${queueUrl}`] : ['La coda completa è nel sito, in «Da confermare».']),
      `${stamp}.`,
    ];
  },
};
