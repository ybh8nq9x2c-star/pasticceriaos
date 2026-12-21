import { z } from 'zod';
import { addDays } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';
import { listMovements } from '@/modules/inventory/service';
import { getPeriodResult } from '@/modules/reporting/period-result';
import type { PeriodResult } from '@/modules/reporting/economics';
import {
  account, breakEven, economicModel, fieldName, productModel, proportion, targetMargin, vary, varyProduct,
  type EconomicModel,
} from '@/modules/reporting/scenario';
import { getSalesDaily } from '@/modules/sales/analytics';
import { getReceiptFacts, productStats } from '@/modules/sales/receipt-facts';
import type { ActionContext, ReadAction } from '../contract';
import { periodSchema } from '../query-model';
import type { Period } from '../query-period';
import { span } from './telegram-report';

const singleWaste = z.object({
  mode:z.literal('articleWaste'), productId:z.string().uuid(), reduction:z.number().int().min(0).max(10_000),
}).strict();
const scenario = z.object({
  period:periodSchema, compare:periodSchema.optional(), model:z.union([economicModel, singleWaste]),
}).strict().refine(q => q.model.mode === 'days' ? !!q.compare :
  !q.compare || (q.model.mode === 'changes' && !q.model.alternatives));
const product = z.object({ period:periodSchema, model:productModel }).strict();
const money = (c:number) => formatCurrency(c/100) + ' €';
const change = (c:number) => (c > 0 ? '+' : '') + money(c);
const pct = (n:number, d:number) => d > 0 ? formatCurrency(100 * n/d) + '%' : 'percentuale non definita';
const rate = (bp:number) => (bp/100).toLocaleString('it-IT',{maximumFractionDigits:2}) + '%';
const title = (p:Period) => 'Simulazione · ' + span(p);
const completeMonth = (r:Period) => r.from.endsWith('-01') && addDays(r.to,1).endsWith('-01');
const checkDate = (p:Period, today:string) => {
  if (p.to > today) throw new BusinessRuleError('La simulazione richiede dati di partenza fino a oggi.');
};

async function articleWaste(p:Period, model:z.infer<typeof singleWaste>, ctx:ActionContext) {
  const item = ctx.catalog.ingredients.find(i => i.id === model.productId) ??
    ctx.catalog.recipes.find(r => r.preparation?.productId === model.productId);
  if (!item) throw new BusinessRuleError('Non trovo questo articolo nel catalogo della sede.');
  const rows = await listMovements({...p, ingredientProductId:model.productId, movementType:'waste'},1001);
  const lines = [title(p), item.name + ' · scarti per data di registrazione'];
  if (!rows.length) return [...lines,'Nessuno scarto registrato per questo articolo.'];
  if (rows.length > 1000 || rows.some(r => r.ingredientProductId !== model.productId ||
      r.movementType !== 'waste' || r.unit !== rows[0].unit || r.quantityDelta >= 0))
    return [...lines,'Non ho un totale verificabile in una sola unità. Restringi il periodo.'];
  const total = rows.reduce((a,r) => a + Math.round(-r.quantityDelta * 10_000_000),0);
  const saved = proportion(total,model.reduction,10_000);
  const qty = (n:number) => formatQuantityFull(n/10_000_000) + ' ' + rows[0].unit;
  return [...lines,'Registrati ' + qty(total) + '. Con una riduzione del ' + rate(model.reduction) +
    ' resterebbero ' + qty(total-saved) + ' di scarto, con un risparmio di ' + qty(saved) + '.',
    'Manca il costo storico separato di questo articolo. Non posso quantificare il risparmio in euro.'];
}

async function activeDays(r:PeriodResult) {
  const rows = await getSalesDaily(r.from,r.to);
  if (r.grossCents == null || rows.at(-1)?.day !== r.to || rows.some((d,i) =>
      d.day !== addDays(r.from,i) || d.amountMissing || d.pendingEvents || d.pendingReturns ||
      d.missingClosures || d.coverage === 'no_data' || d.coverage === 'incomplete') ||
      rows.reduce((s,d) => s + Math.round(d.netAmount*100),0) !== r.grossCents)
    throw new BusinessRuleError('Non posso verificare le giornate di attività con le vendite del periodo.');
  const n = rows.filter(d => d.receipts > d.reversedReceipts).length;
  if (!n) throw new BusinessRuleError('Per il confronto servono giornate con vendite in entrambi i periodi.');
  return n;
}

async function simulate(r:PeriodResult, m:EconomicModel, other?:PeriodResult):Promise<string[]> {
  const lines = [title(r)];
  if (m.mode === 'days' && other) {
    if (r.revenueCents == null || other.revenueCents == null) return [...lines,'Mancano i ricavi netti per il confronto.'];
    const [a,b] = await Promise.all([activeDays(r),activeDays(other)]);
    const net = proportion(r.revenueCents,b,a);
    return [...lines,'Ricavi netti ' + money(r.revenueCents) + ' in ' + a + ' giorni con vendite. Media ' + money(r.revenueCents/a) + '.',
      span(other) + ' · ' + b + ' giorni con vendite e ricavi netti di ' + money(other.revenueCents) + '.',
      'A media invariata per ' + b + ' giorni, ricavi simulati ' + money(net) +
      '. Variazione ' + change(net-r.revenueCents) + '. Differenza rispetto al secondo periodo ' + change(net-other.revenueCents) + '.',
      'La proiezione è lineare. I giorni con vendite sono un’indicazione delle aperture.'];
  }
  if (r.revenueCents == null || r.resultCents == null)
    return [...lines,'Mancano ricavi o costi per verificare il risultato del periodo. Simulazione sospesa.'];
  const base = account(r);
  lines.push('Ricavi netti ' + money(base.revenue) + ', costi ' + money(base.costs) +
    ', risultato ' + money(base.result) + ' (' + pct(base.result,base.revenue) + ').');
  if (m.mode === 'target') {
    const {required, saving, room} = targetMargin(base,m.target);
    lines.push('A ricavi fermi, per un margine di almeno ' + rate(m.target) +
      ' servono ' + money(required) + ' di risultato, arrotondato in alto al centesimo.');
    if (saving > 0) lines.push('Costi da ridurre di almeno ' + money(saving) + ', fino a ' + money(base.costs-saving) + '.');
    else lines.push('Obiettivo già raggiunto. I costi possono aumentare al massimo di ' + money(room) + '.');
    if (m.headroom) {
      const current = base.amount(m.headroom);
      lines.push(fieldName[m.headroom] + ' · ' + money(current) + (saving ? '. Nessun aumento sostenibile a parità delle altre spese.' :
        ' → ' + money(current + room) + ' (' + pct(room,current) + ' di aumento), a parità delle altre spese.'));
    }
    lines.push('La soglia vale solo a ricavi invariati.');
  } else if (m.mode === 'breakEven') {
    const {variable, fixed, revenue, gross, difference} = breakEven(base,m.proportional,r.grossCents);
    lines.push((m.proportional.length ? 'Costi proporzionali ai ricavi · ' + m.proportional.map(k => fieldName[k]).join(', ') +
      ' per ' + money(variable) + '.' : 'Nessun costo proporzionale.') + ' Costi fissi ' + money(fixed) + '.',
      'Pareggio a ' + money(revenue) + ' di ricavi netti. Variazione ' + change(difference) +
      ' (' + pct(Math.abs(difference),base.revenue) + (difference < 0 ? ' di calo' : ' di aumento') + ').');
    if (m.gross) lines.push(gross == null || r.grossCents == null ? 'Manca il lordo di partenza.' :
      'A parità di composizione delle vendite, lordo ' + money(r.grossCents) + ' → ' + money(gross) +
      '. Variazione ' + change(gross - r.grossCents) + '.');
    lines.push('Soglie arrotondate in alto al centesimo. Non ho verificato domanda e capacità produttiva.');
  } else if (m.mode === 'duplicateWaste') {
    const waste = base.amount('waste');
    lines.push('Il conto comprende già ' + money(waste) + ' di scarti. Sottraendoli ancora, il risultato scenderebbe per errore a ' +
      money(base.result-waste) + ', con una sottostima di ' + money(waste) + '.');
  } else if (m.mode === 'changes') {
    const cases = m.alternatives ? m.changes.map(c => vary(base,[c])) : [vary(base,m.changes)];
    for (const s of cases) {
      for (const e of s.effects) lines.push(fieldName[e.field] + ' · ' + money(e.before) + ' → ' + money(e.after) +
        ' (' + ('bp' in e.amount ? rate(e.amount.bp) + ', ' : '') + change(e.delta) + ').');
      lines.push('Risultato simulato ' + money(s.result) + ' (' + pct(s.result,s.revenue) + '). Variazione ' + change(s.difference) + '.');
      if (other) lines.push(span(other) + (other.resultCents == null ? ' · risultato non disponibile.' :
        ' · risultato ' + money(other.resultCents) + '. Differenza rispetto a quel periodo ' + change(s.result-other.resultCents) + '.'));
      if (m.monthlyGoal != null) {
        const months = (Number(r.to.slice(0,4))-Number(r.from.slice(0,4)))*12 + Number(r.to.slice(5,7))-Number(r.from.slice(5,7))+1;
        lines.push(completeMonth(r) ? 'Variazione media mensile ' + change(s.difference/months) +
          '. Obiettivo ' + money(m.monthlyGoal) + (s.difference >= months*m.monthlyGoal ? ' raggiunto.' : ' non raggiunto.') :
          'Per la media servono mesi completi.');
      }
    }
    if (m.alternatives) {
      const advantage = cases[0].difference - cases[1].difference;
      lines.push(advantage === 0 ? 'Le due ipotesi si equivalgono.' :
        'Conviene la ' + (advantage > 0 ? 'prima' : 'seconda') + ' ipotesi, con ' + money(Math.abs(advantage)) + ' di vantaggio.');
    }
    lines.push('Le altre voci restano ferme. La stima presuppone che le variazioni siano realizzabili per intero.');
  }
  return lines;
}

const economy:ReadAction<z.infer<typeof scenario>> = {
  id:'analytics.telegram_scenario', kind:'read', domain:'riepiloghi', roles:['owner'], schema:scenario,
  effects:'Simulazioni temporanee sul conto del periodo o sulle quantità scartate.',
  service:'reporting.getPeriodResult / sales.getSalesDaily / inventory.listMovements',
  async answer({period,compare,model},ctx) {
    checkDate(period,ctx.today);
    if (compare) checkDate(compare,ctx.today);
    if (model.mode === 'articleWaste') return articleWaste(period,model,ctx);
    const [r,other] = await Promise.all([getPeriodResult(period.from,period.to),
      compare ? getPeriodResult(compare.from,compare.to) : undefined]);
    const lines = await simulate(r,model,other);
    return [...lines, ...(r.estimated || other?.estimated ? ['I dati di partenza includono stime gestionali.'] : []),
      ...new Set([...r.warnings,...(other?.warnings ?? [])])];
  },
};

const price:ReadAction<z.infer<typeof product>> = {
  id:'analytics.telegram_price_scenario', kind:'read', domain:'riepiloghi', roles:['owner'], schema:product,
  effects:'Simulazione del lordo sulle sole righe di vendita collegate a una ricetta.',
  service:'sales.getReceiptFacts',
  async answer({period,model},ctx) {
    checkDate(period,ctx.today);
    const recipe = ctx.catalog.recipes.find(r => r.id === model.recipeId && !r.preparation);
    if (!recipe) throw new BusinessRuleError('Non trovo il prodotto tra quelli vendibili della sede.');
    const {tickets,caveats} = await getReceiptFacts(period.from,period.to,'products',[recipe.id]);
    const rows = productStats(tickets,recipe.id);
    const lines = [title(period),recipe.name];
    if (!rows.length) return [...lines,'Nessuna vendita collegata in questo periodo.',...caveats];
    const {grossCents,quantity,unit} = rows[0];
    if (rows.length !== 1 || unit !== 'pz' || !Number.isSafeInteger(quantity) || quantity <= 0 || grossCents == null)
      return [...lines,'Servono vendite documentate in pezzi interi, con gli importi di tutte le righe.',...caveats];
    const s = varyProduct(grossCents,quantity,model);
    const p = model.price;
    const assumption = !p ? 'Prezzo invariato' : 'addCents' in p ? 'Prezzo al pezzo ' + change(p.addCents) :
      'setCents' in p ? 'Nuovo prezzo al pezzo ' + money(p.setCents) : 'Variazione del prezzo ' + rate(p.bp);
    lines.push('Vendite registrate · ' + quantity + ' pezzi, lordo ' + money(grossCents) + ', media ' + money(grossCents/quantity) + '.',
      assumption + '. Media simulata ' + money(s.average) + '. ' + (model.volumeBp == null ? 'Volumi invariati.' :
        'Quantità ' + rate(model.volumeBp) + ', arrotondata al pezzo più vicino.'),
      s.pieces + ' pezzi, lordo simulato ' + money(s.simulated) + '. Variazione ' + change(s.difference) + '.');
    if (s.minimum != null && model.price) lines.push('Per raggiungere il lordo iniziale servono almeno ' + s.minimum +
      ' pezzi' + (s.minimum < quantity ? ', fino a ' + (quantity - s.minimum) + ' in meno.' : '.'));
    return [...lines,'Calcolo sulle righe collegate, con la media ponderata prima degli arrotondamenti. Il lordo include l’IVA e non misura l’utile.',...caveats];
  },
};

export const scenarioReads = [economy,price];
