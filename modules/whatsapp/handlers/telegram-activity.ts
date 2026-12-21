import { z } from 'zod';
import { businessDayOf } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';
import { listQuotes } from '@/modules/customers/quote-service';
import { productionHistory } from '@/modules/reporting/production-history';
import { stockThrough } from '@/modules/inventory/service';
import { READERS, type ReadAction } from '../contract';
import { periodSchema } from '../query-model';
import { span } from './telegram-report';

const dateRange = { from:z.string().date(), to:z.string().date() };
const valid = (p: {from:string;to:string}) => periodSchema.safeParse({ from:p.from, to:p.to }).success;
const quotes = z.object({ ...dateRange, closedOnly:z.boolean().optional(),recipeIds:z.array(z.string().uuid()).min(1).max(8).optional() }).strict().refine(valid);
const production = z.object({ ...dateRange, recipeIds:z.array(z.string().uuid()).min(1).max(8).optional() }).strict().refine(valid);
const delta = z.object({ ...dateRange, ingredientProductIds:z.array(z.string().uuid()).min(1).max(8) }).strict().refine(valid);
const pct = (n:number, d:number) => d ? (100*n/d).toLocaleString('it-IT',{maximumFractionDigits:2})+'%' : 'non calcolabile';

export const telegramQuotes: ReadAction<z.infer<typeof quotes>> = {
  id:'analytics.telegram_quotes', kind:'read', domain:'prenotazioni', roles:['owner'], schema:quotes,
  effects:'Conteggio per data di emissione e stato corrente, senza recapiti.',
  service:'customers.listQuotes',
  async answer(q,ctx) {
    if (q.to > ctx.today) throw new BusinessRuleError('La data di emissione è futura.');
    const products=q.recipeIds?.map(id=>ctx.catalog.recipes.find(r=>r.id===id)?.name);
    if (products?.some(n=>!n)) throw new BusinessRuleError('La ricetta non è disponibile nella sede corrente.');
    const rows = (await listQuotes()).filter(x => {
      const day = businessDayOf(x.createdAt);
      return (!q.recipeIds || x.items.some(i=>i.recipeId && q.recipeIds!.includes(i.recipeId))) && day >= q.from && day <= q.to && (!q.closedOnly || x.status !== 'draft');
    });
    const sum = (items: typeof rows) => items.reduce((n,x) => n + Math.round(x.totalAmount*100),0);
    const accepted = rows.filter(x => x.status === 'accepted');
    return ['Preventivi emessi · '+span(q)+(q.closedOnly ? ' · solo chiusi' : ''),
      ...(products?['Offerte contenenti '+products.join(' o ')+' · valore di tutta l’offerta, solo righe collegate alla ricetta.']:[]),
      'Stato attuale di '+rows.length+' offerte. Lo stato alla data passata non è ricostruibile dalle sole schede.',
      ...(['accepted','declined','draft'] as const).flatMap(status => {
        if (q.closedOnly && status==='draft') return [];
        const group = rows.filter(x => x.status===status);
        const title = {accepted:'Accettati',declined:'Rifiutati',draft:'Aperti (bozze)'}[status];
        return [title+' · '+group.length+' · '+formatCurrency(sum(group)/100)+' €'];
      }),
      'Accettati sul numero · '+pct(accepted.length,rows.length)+' · sul valore · '+pct(sum(accepted),sum(rows)),
      'Gli importi offerti non attestano un incasso.'];
  },
};

export const telegramProduction: ReadAction<z.infer<typeof production>> = {
  id:'analytics.telegram_production', kind:'read', domain:'produzione', roles:READERS, schema:production,
  effects:'Produzioni effettive, vendite e scarti per date civili della sede.',
  service:'reporting.productionHistory',
  async answer(q,ctx) {
    if (q.to > ctx.today || q.recipeIds?.some(id=>!ctx.catalog.recipes.some(r=>r.id===id)))
      throw new BusinessRuleError('Verifica il periodo e le ricette richieste.');
    const rows = await productionHistory(q.from,q.to,q.recipeIds);
    const lines = ['Produzione registrata · '+span(q)];
    for (const id of q.recipeIds ?? [null]) {
      const group = id ? rows.filter(x=>x.recipeId===id) : rows;
      const days = new Set(group.filter(x=>x.produced>0).map(x=>x.day));
      const name = ctx.catalog.recipes.find(r=>r.id===id)?.name ?? 'Prodotti finiti';
      if (!id) { lines.push('Giorni con produzione · '+days.size); continue; }
      if (!group.length) { lines.push(name+' · nessun movimento registrato.'); continue; }
      const total = (key:'produced'|'sold'|'wasted')=> group.reduce((n,x)=>n+x[key],0);
      lines.push(name+' · prodotti '+formatQuantityFull(total('produced'))+' · venduti '+formatQuantityFull(total('sold'))
        +' · scartati '+formatQuantityFull(total('wasted'))+' ('+pct(total('wasted'),total('produced'))+' della produzione) · giorni con produzione '+days.size,
        'Saldo dei flussi (produzione meno vendite e scarti) · '+formatQuantityFull(total('produced')-total('sold')-total('wasted')));
      const peak = group.reduce((n,x)=>Math.max(n,x.produced),0);
      if (peak) {
        const records=group.filter(x=>x.produced===peak);
        lines.push('Picco giornaliero · '+formatQuantityFull(peak)+' pezzi. '+
          (records.length<=10 ? records.map(x=>x.day.split('-').reverse().join('/')+' · prodotti meno venduti '+formatQuantityFull(x.produced-x.sold)).join(', ')
            : 'Raggiunto in '+records.length+' giornate. Riduci il periodo per vedere tutte le date.'));
      }
    }
    return [...lines,'La quota scartata riguarda i flussi del periodo. Possono esserci rimanenze precedenti.'];
  },
};

export const telegramStockDelta: ReadAction<z.infer<typeof delta>> = {
  id:'analytics.telegram_stock_delta', kind:'read', domain:'magazzino', roles:READERS, schema:delta,
  effects:'Differenza fra due saldi di fine giornata per articolo.',
  service:'inventory.stockThrough',
  async answer(q,ctx) {
    if (q.to >= ctx.today || q.ingredientProductIds.some(id=>!ctx.catalog.ingredients.some(i=>i.id===id)))
      throw new BusinessRuleError('Servono due giorni conclusi e articoli della sede corrente.');
    const [a,b] = await Promise.all([stockThrough(q.ingredientProductIds,q.from),stockThrough(q.ingredientProductIds,q.to)]);
    const changes:{name:string;unit:string;value:number}[]=[];
    const lines=['Saldi di fine giornata · '+span(q), ...q.ingredientProductIds.map(id=>{
      const name = ctx.catalog.ingredients.find(i=>i.id===id)!.name;
      const x=a.get(id), y=b.get(id);
      if (!x || !y || x.unit!==y.unit) return name+' · confronto non disponibile.';
      changes.push({name,unit:x.unit,value:Math.round((y.quantity-x.quantity)*10000)});
      return name+' · '+formatQuantityFull(x.quantity)+' → '+formatQuantityFull(y.quantity)+' · variazione '+formatQuantityFull(y.quantity-x.quantity)+' '+x.unit;
    })];
    if (changes.length>1 && changes.length===q.ingredientProductIds.length && new Set(changes.map(r=>r.unit)).size===1) {
      const min=Math.min(...changes.map(r=>r.value));
      lines.push(min<0?'Calo maggiore · '+changes.filter(r=>r.value===min).map(r=>r.name).join(', '):'Nessuna diminuzione.');
    }
    return lines;
  },
};
