import { z } from 'zod';
import { addDays } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import { labels } from '@/modules/expenses/model';
import { getSalesDaily } from '@/modules/sales/analytics';
import { summarizePeriod } from '@/modules/sales/coverage';
import { getPeriodResult } from '@/modules/reporting/period-result';
import { READERS, type ReadAction } from '../contract';
import { dayRank, dayFilter, metric, periodSchema, salesMetrics, type Metric } from '../query-model';
import type { Period } from '../query-period';

const report = z.object({
  from: z.string().date(), to: z.string().date(), compare: periodSchema.optional(),
  metrics: z.array(metric).min(1).max(metric.options.length), ranking:dayRank.optional(), filter: dayFilter.optional(),
}).strict().refine(({ from, to }) => periodSchema.safeParse({ from, to }).success);
type Request = z.infer<typeof report>;
type Values = Partial<Record<Metric, number | null>>;
type Group = { label: string; values: Values; notes: string[] };
const names: Record<Metric, string> = {
  gross: 'Scontrini IVA inclusa', receipts: 'Scontrini validi', average: 'Scontrino medio',
  daily: 'Lordo per giorno con vendite', days: 'Giorni con vendite', net: 'Ricavi netti',
  result: 'Risultato gestionale', margin: 'Margine operativo', staff: 'Personale',
  utilities: labels.utilities, packaging: labels.packaging, monthly_average:'Media delle medie giornaliere mensili',
  food: 'Food cost', energy: 'Energia', rent: 'Affitto', waste: 'Scarti', costs: 'Costi totali', other: 'Altre spese',
};
const ratio = (value: number, base: number) => base === 0 ? null : value * 100 / base;
const num = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 2 });
const valueText = (k: Metric, v: number) => k === 'days' || k === 'receipts' ? num(v) :
  k === 'margin' ? num(v) + '%' : formatCurrency(v / 100) + ' €';
const date = (d: string) => d.split('-').reverse().join('/');
export const span = (p: Period) => p.from === p.to ? date(p.from) : date(p.from) + ' – ' + date(p.to);
const weekend = (d: string) => [0,6].includes(new Date(d + 'T12:00Z').getUTCDay());
const filterNote = { weekend: 'sabato e domenica', weekday: 'da lunedì a venerdì',tue:'da martedì a venerdì' };

// Gli imponibili vengono sempre dal servizio contabile, mai da una percentuale IVA presunta.
async function filteredRevenue(days: string[]): Promise<number | null> {
  const ranges: Period[] = [];
  for (const day of days) {
    const last = ranges.at(-1);
    if (last && addDays(last.to, 1) === day) last.to = day;
    else ranges.push({ from: day, to: day });
  }
  if (!ranges.length || ranges.length > 6) return null;
  let total = 0;
  for (const { from, to } of ranges) {
    const r = await getPeriodResult(from, to);
    if (r.revenueCents == null) return null;
    total += r.revenueCents;
  }
  return total;
}

async function groups(p: Period, metrics: Metric[], filter?: Request['filter'], ranking?: Request['ranking']): Promise<Group[]> {
  const financial = metrics.some(m => !salesMetrics.has(m));
  const tickets = filter || metrics.some(m => ['average','receipts','daily','days'].includes(m)) || !financial;
  const [all, economic] = await Promise.all([
    tickets ? getSalesDaily(p.from, p.to) : [], financial && !filter ? getPeriodResult(p.from, p.to) : null,
  ]);
  if (tickets && (!all.length || all.at(-1)?.day !== p.to || all.some((d,i) => d.day !== addDays(p.from, i))))
    throw new BusinessRuleError('La serie dei giorni è incompleta. Non posso confrontare questi importi.');
  const result: Group[] = [];
  const filters = filter==='tue_split'?['tue','weekend'] as const : filter === 'split' ? ['weekday', 'weekend'] as const : [filter] as const;
  for (const which of filters) {
    let days = which==='tue' ? all.filter(d=>!weekend(d.day) && new Date(d.day).getUTCDay()!==1) : which ? all.filter(d => weekend(d.day) === (which === 'weekend')) : all;
    const label = span(p) + (which ? ' · ' + filterNote[which] : '');
    const values: Values = {};
    const notes: string[] = [];
    if (tickets && !days.length) {
      result.push({ label, values, notes: ['Nessun giorno nel filtro richiesto.'] });
      continue;
    }
    if (ranking) {
      const active = days.filter(d=>d.receipts>d.reversedReceipts);
      if (days.some(d=>d.amountMissing || d.pendingEvents || d.pendingReturns || ['no_data','incomplete'].includes(d.coverage)) || active.length < ranking.count)
        throw new BusinessRuleError('La serie è incompleta o ci sono meno giornate con vendite di quelle richieste.');
      const top = active.sort((a,b)=>b.netAmount-a.netAmount || a.day.localeCompare(b.day)).slice(0,ranking.count);
      const total = summarizePeriod(days).netAmount;
      const share = ratio(summarizePeriod(top).netAmount,total);
      notes.push((ranking.exclude?'Esclusi dal calcolo':'Incassi maggiori')+' (a parità, prima il giorno meno recente) · '+
        top.map(d=>date(d.day)+' '+valueText('gross',d.netAmount*100)).join(', ')+
        (share==null?'':' · '+num(share)+'% del lordo originale.'));
      if (ranking.exclude) days=days.filter(d=>!top.includes(d));
      if (!days.length) throw new BusinessRuleError('Dopo questa esclusione non restano giornate.');
    }
    if (days.length) {
      const t = summarizePeriod(days);
      const n = t.receipts - t.reversedReceipts;
      const active = days.filter(d => d.receipts > d.reversedReceipts).length;
      const partial = t.amountMissing || t.byCoverage.no_data || t.byCoverage.incomplete || days.some(d => d.pendingEvents || d.pendingReturns);
      const amount = partial ? null : Math.round(t.netAmount * 100);
      values.gross = amount;
      values.receipts = n;
      values.average = n && amount !== null ? amount / n : null;
      values.daily = active && amount !== null ? amount / active : null;
      values.days = active;
      if (!t.receipts) notes.push('Nessuna vendita registrata. Non basta per stabilire se il negozio fosse chiuso.');
      if (metrics.includes('monthly_average') && amount !== null) {
        const months = new Map<string,{sum:number;count:number}>();
        for (const d of days) {
          const key=d.day.slice(0,7);
          const m=months.get(key) ?? {sum:0,count:0};
          m.sum+=Math.round(d.netAmount*100);
          if (d.receipts>d.reversedReceipts) m.count++;
          months.set(key,m);
        }
        const groups=[...months.values()];
        values.monthly_average = groups.every(g=>g.count) ? groups.reduce((s,g)=>s+g.sum/g.count,0)/groups.length : null;
        notes.push('La prima media dà lo stesso peso a ciascun giorno con vendite, la seconda a ciascun mese del periodo.');
      }
      if (metrics.some(k => k === 'days' || k === 'daily')) {
        notes.push((days.length - active) + ' giorni senza vendite valide. Le chiusure del negozio richiedono il calendario delle aperture.');
      }
      if (partial) notes.push('Conteggio parziale. Importi o giornate da verificare.');
      else if (t.caveats.length) notes.push('Valori registrati, senza verifica completa delle chiusure POS.');
      if (which && metrics.includes('net')) {
        values.net = await filteredRevenue(days.map(d => d.day));
        if (values.net == null) notes.push('Per il netto filtrato servono dati completi e al massimo sei intervalli consecutivi di giorni.');
      }
    }
    if (economic) {
      const r = economic;
      const net = r.revenueCents;
      const costs = net != null && r.resultCents != null ? net - r.resultCents : null;
      const detail = (label:string) => r.expenseDetails.find(row=>row.label===label)?.cents ?? null;
      Object.assign(values, { gross: r.grossCents, net, result: r.resultCents, costs,
        margin: r.resultCents != null && net != null ? ratio(r.resultCents, net) : null,
        food: r.foodCents, staff: r.staffCents, energy: r.energyCents, waste: r.wasteCents,
        other:r.otherCostsCents, rent:detail(labels.rent), utilities:detail(labels.utilities), packaging:detail(labels.packaging) });
      if (metrics.includes('food') && metrics.includes('packaging') && metrics.includes('waste') &&
          values.packaging!=null && r.wasteCents!=null && r.foodCents!=null && net && net>0) {
        const extra=values.packaging+r.wasteCents;
        notes.push('Ingredienti, imballaggi e scarti · '+num((r.foodCents+extra)*100/net)+'% dei ricavi. Solo ingredienti · '+
          num(extra*100/net)+' punti percentuali in meno.');
      }
      if (r.estimated) notes.push('Valori gestionali stimati.');
      notes.push(...r.warnings);
    }
    if (metrics.includes('daily') && (metrics.includes('costs') || metrics.includes('net'))) {
      const base = metrics.includes('costs') ? values.costs : values.net;
      values.daily = base != null && values.days ? base / values.days : null;
    }
    result.push({ label, values, notes });
  }
  return result;
}

async function answer(q: Request, today: string) {
  const periods = [{ from:q.from, to:q.to }, ...(q.compare ? [q.compare] : [])];
  if (periods.some(p => p.to > today)) throw new BusinessRuleError('Il periodo richiesto non si è ancora concluso. Specifica una data finale fino a oggi.');
  if (q.filter && q.metrics.some(m => !salesMetrics.has(m) && m !== 'net'))
    return ['I costi del periodo non sono ripartiti per giorno della settimana. Quali vendite vuoi confrontare?'];
  const metrics = [...new Set(q.metrics)];
  const sets = (await Promise.all(periods.map(p => groups(p, metrics, q.filter, q.ranking)))).flat();
  const title = (k:Metric) => k==='daily' && metrics.includes('costs') ? 'Costi per giorno con vendite' :
    k==='daily' && metrics.includes('net') ? 'Ricavi netti per giorno con vendite' : names[k];
  const utilities = (v:Values)=>metrics.includes('energy') && metrics.includes('utilities') && v.energy!=null && v.utilities!=null
    ? v.energy+v.utilities : null;
  const lines: string[] = [];
  for (const { label, values } of sets) {
    lines.push(label);
    for (const k of metrics) {
      const v = values[k];
      const share = (k === 'food' || k === 'staff') && v != null && values.net ? ratio(v, values.net) : null;
      lines.push(title(k) + ' · ' + (v != null ? valueText(k,v) : 'dato non disponibile')
        + (share == null ? '' : ' (' + num(share) + '% dei ricavi)'));
    }
    const combined=utilities(values);
    if (combined!=null) lines.push('Energia e altre utenze · '+valueText('energy',combined));
  }
  if (sets.length === 2) {
    lines.push('Variazione del secondo rispetto al primo');
    for (const k of metrics) {
      const a = sets[0].values[k], b = sets[1].values[k];
      if (a == null || b == null) { lines.push(title(k) + ' · confronto non disponibile'); continue; }
      const delta = b - a;
      const percent = ratio(delta, Math.abs(a));
      const change = k === 'margin' ? num(delta) + ' punti percentuali'
        : valueText(k, delta) + (percent === null ? ' (percentuale non definita su base zero)' : ' (' + num(percent) + '%)');
      lines.push(title(k) + ' · ' + (delta > 0 ? '+' : '') + change);
    }
    const [a,b]=sets.map(g=>g.values);
    if (metrics.includes('net') && metrics.includes('costs') && a.costs!=null && b.costs!=null && a.net!=null && b.net!=null)
      lines.push('Effetto ricavi sul risultato · '+valueText('gross',b.net-a.net)+' · effetto costi '+valueText('gross',a.costs-b.costs));
    const x=utilities(a), y=utilities(b);
    if (x != null && y != null && x) lines.push('Variazione complessiva utenze · '+num((y-x)*100/Math.abs(x))+'%');
    if (metrics.includes('average') && metrics.includes('gross') && metrics.includes('receipts') &&
        a.gross!=null && b.gross!=null && a.receipts && b.receipts) {
      const volume=Math.round((b.receipts-a.receipts)*a.gross/a.receipts);
      lines.push('Effetto del numero di scontrini a media iniziale · '+valueText('gross',volume),
        'Effetto dello scontrino medio sul nuovo volume · '+valueText('gross',b.gross-a.gross-volume));
    }
  }
  return [...lines, ...new Set(sets.flatMap(g => g.notes))];
}

export const telegramSales: ReadAction<Request> = {
  id:'analytics.telegram_sales', kind:'read', domain:'banco', roles: READERS,
  schema: report.refine(p => p.metrics.every(k => salesMetrics.has(k))),
  effects:'Consultazione dei soli scontrini per periodo e giorno della settimana.',
  service:'sales.getSalesDaily', answer: (q,ctx) => answer(q,ctx.today),
};
export const telegramReport: ReadAction<Request> = {
  id:'analytics.telegram_report', kind:'read', domain:'riepiloghi', roles:['owner'], schema:report,
  effects:'Confronto di ricavi e risultati del titolare su periodi espliciti.',
  service:'reporting.getPeriodResult', answer: (q,ctx) => answer(q,ctx.today),
};
