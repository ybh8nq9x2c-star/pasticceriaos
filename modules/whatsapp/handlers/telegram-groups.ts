import { z } from 'zod';
import { businessDayOf } from '@/lib/business-calendar';
import { BusinessRuleError } from '@/lib/errors';
import { listOrderAccounts, listQuotes } from '@/modules/customers/quote-service';
import { getSalesDaily } from '@/modules/sales/analytics';
import { summarizePeriod } from '@/modules/sales/coverage';
import { getPeriodResult } from '@/modules/reporting/period-result';
import { productionHistory } from '@/modules/reporting/production-history';
import { periodSchema } from '../query-model';
import type { ReadAction } from '../contract';
import { span } from './telegram-report';

const schema=z.object({
  period:periodSchema,recipeId:z.string().uuid().optional(),
  mode:z.enum(['dailyOutput','revenue','average','staff','result','quiet','output','weekend','offerLead','offerLoss','payments']),
  days:z.number().int().min(0).max(365).optional(),
}).strict().refine(x=>Boolean(x.recipeId)===(x.mode==='dailyOutput')).refine(x=>x.mode==='offerLead' ? x.days!=null : x.days==null);
type Request=z.infer<typeof schema>;
const num=(n:number)=>n.toLocaleString('it-IT',{maximumFractionDigits:2,minimumFractionDigits:2});
const money=(n:number)=>num(n/100)+' €';
const unavailable='Non ci sono dati sufficienti per il calcolo.';
const mean=(a:number,b:number)=>b?money(a/b):'non calcolabile';

async function offers({period,mode,days}:Request, names:Map<string,string>){
  const rows=(await listQuotes()).filter(q=>{
    const d=businessDayOf(q.createdAt);
    return d>=period.from && d<=period.to && q.status===(mode==='offerLoss'?'declined':'accepted');
  });
  const result=['Preventivi per data di emissione · '+span(period)+' · stato attuale'];
  if (!rows.length) return [...result,'Nessuna offerta nello stato richiesto.'];
  if (mode==='offerLoss'){
    const groups=new Map<string,{n:number;cents:number}>();
    for (const q of rows) {
      const id=q.items[0]?.recipeId;
      if (!id || !names.has(id) || q.items.some(i=>i.recipeId!==id))
        return [...result,'Non posso attribuire interamente le offerte miste o senza ricetta a un prodotto.'];
      const g=groups.get(id)??{n:0,cents:0};
      g.n++; g.cents+=Math.round(q.totalAmount*100); groups.set(id,g);
    }
    const sorted=[...groups].sort((a,b)=>b[1].cents-a[1].cents);
    const top=sorted.filter(([,g],i)=>i<3 || g.cents===sorted[2][1].cents);
    return [...result,'Offerte rifiutate per valore potenziale, senza perdita contabile.',
      ...top.slice(0,10).map(([id,g])=>names.get(id)+' · '+g.n+' offerte · '+money(g.cents)),
      ...(top.length>10?['Altre offerte a pari merito.']:[])];
  }
  if (days!=null) {
    const groups=[{count:0,sum:0},{count:0,sum:0}];
    for(const q of rows) {
      const lead=(Date.parse(q.pickupDate)-Date.parse(businessDayOf(q.createdAt)))/86400000;
      if (!Number.isInteger(lead) || lead<0) return [...result,unavailable];
      const g=groups[Number(lead<days)];g.count++;g.sum+=Math.round(q.totalAmount*100);
    }
    return [...result,...groups.map((g,i)=>(i?'Meno di ':'Almeno ')+days+' giorni al ritiro · '+g.count+' accettati · media '+mean(g.sum,g.count))];
  }
  const accounts=new Map((await listOrderAccounts()).map(a=>[a.order.id,a]));
  let deposits=0, balances=0, split=0, across=0, overlaps=0;
  const seen=new Set<string>();
  for (const quote of rows) {
    const a=quote.orderId && accounts.get(quote.orderId);
    if (!a || seen.has(a.order.id) || a.payments.some(p=>p.kind==='refund') || a.reversedSaleIds.length)
      return [...result,'Collegamento incompleto, storno o rimborso da riconciliare.'];
    seen.add(a.order.id);
    const advance=a.payments.filter(p=>p.kind==='deposit');
    const balance=a.payments.filter(p=>p.kind==='balance');
    const months=advance.map(p=>businessDayOf(p.createdAt).slice(0,7));
    const initial=Math.round((a.order.depositPaid??0)*100);
    const recorded=advance.reduce((s,p)=>s+Math.round(p.amount*100),0);
    const settled=balance.reduce((s,p)=>s+Math.round(p.amount*100),0);
    const price=a.order.totalAmount==null ? null : Math.round(a.order.totalAmount*100);
    let paid=recorded+initial;
    // Un import può riportare lo stesso anticipo sulla testata e sul registro.
    // La sola uguaglianza degli importi non prova una sovrapposizione.
    if (price==null || price!==Math.round(quote.totalAmount*100) || a.order.status==='cancelled')
      return [...result,'Ordine e offerta da riconciliare. Non posso attestare i versamenti.'];
    if (paid+settled>price) {
      if (!a.saleId || !initial || advance.length!==1 || recorded!==initial || settled<=0 ||
          recorded+settled!==price || Date.parse(advance[0].createdAt)!==Date.parse(a.order.createdAt))
        return [...result,'Versamenti superiori al prezzo concordato. Occorre riconciliare gli acconti prima di sommarli.'];
      overlaps++;
      paid=recorded;
    } else if (initial) months.push(businessDayOf(a.order.createdAt).slice(0,7));
    deposits+=paid;balances+=settled;
    if (balance.some(p=>months.some(m=>m!==businessDayOf(p.createdAt).slice(0,7)))) {split++;across+=paid;}
  }
  return [...result,'Versamenti registrati per le offerte accettate, anche oltre il periodo di emissione.',
    ...(overlaps?['Per '+overlaps+' ordini il registro copre già il prezzo. Ho escluso dal calcolo gli anticipi di pari importo e data sulla scheda. Verifica la possibile sovrapposizione.']:[]),
    'Acconti '+money(deposits)+' · saldi '+money(balances)+' · totale '+money(deposits+balances),
    'Acconto e saldo in mesi diversi · '+split+' offerte · acconti '+money(across),
    'Non sommare di nuovo questi importi alle vendite. La corrispondenza con gli scontrini resta da verificare.'];
}

export const grouped:ReadAction<Request>={
  id:'analytics.telegram_groups',kind:'read',domain:'riepiloghi',roles:['owner'],schema,
  effects:'Classifiche e rapporti sui dati aggregati della sola sede corrente.',
  service:'reporting.getPeriodResult',
  async answer(q,ctx){
    const {period:p,mode}=q;
    if(p.to>ctx.today)throw new BusinessRuleError('La data è futura.');
    if (mode==='payments'||mode==='offerLead'||mode==='offerLoss') return offers(q,new Map(ctx.catalog.recipes.map(r=>[r.id,r.name])));
    const days=await getSalesDaily(p.from,p.to);
    const total=summarizePeriod(days);
    if (!days.length || days.length!==1+(Date.parse(p.to)-Date.parse(p.from))/86400000 ||
        days.some((d,i)=>Date.parse(d.day)!==Date.parse(p.from)+i*86400000 || d.pendingEvents || d.pendingReturns || d.amountMissing || ['no_data','incomplete'].includes(d.coverage)))
      return ['Serie giornaliera incompleta. '+unavailable];
    const valid=days.filter(d=>d.receipts>d.reversedReceipts);
    const lines=[span(p),'Giornate con vendite valide come indicatore di attività. Non attestano le aperture.'];
    if (!valid.length)return [...lines,unavailable];
    const gross=Math.round(total.netAmount*100);
    if (mode==='quiet'){
      const count=Math.min(...valid.map(d=>d.receipts-d.reversedReceipts));
      const quiet=valid.filter(d=>d.receipts-d.reversedReceipts===count);
      return [...lines,'Minimo '+count+' scontrini · media per giornata '+mean(gross,valid.length),
        ...quiet.slice(0,10).map(d=>d.day+' · '+money(d.netAmount*100)+' · distanza dalla media '+money(d.netAmount*100-gross/valid.length)),
        ...(quiet.length>10?['Mostrate le prime 10 giornate a pari merito.']:[])];
    }
    if (mode==='weekend'){
      const wk=valid.filter(d=>[0,6].includes(new Date(d.day).getUTCDay()));
      const sum=wk.reduce((n,d)=>n+Math.round(d.netAmount*100),0);
      return [...lines,'Sabato e domenica · '+money(sum)+' su '+money(gross)+' · '+(gross?num(100*sum/gross)+'% del lordo':unavailable)];
    }
    if(mode==='dailyOutput'){
      const ref=ctx.catalog.recipes.find(r=>r.id===q.recipeId&&!r.preparation);
      if(!ref)throw new BusinessRuleError('Verifica la ricetta nella sede.');
      const rows=await productionHistory(p.from,p.to,[ref.id]);
      if(!rows.length)return [...lines,unavailable];
      const count=new Set(rows.filter(r=>r.produced>0).map(r=>r.day)).size;
      const pieces=rows.reduce((s,d)=>s+d.produced,0);
      return [...lines,ref.name+' · '+pieces+' pezzi · '+valid.length+' giornate con vendite · '+num(pieces/valid.length)+' pezzi per giornata con vendite.',
        count?count+' giornate di produzione · '+num(pieces/count)+' pezzi per giornata di produzione.':unavailable];
    }
    if (mode==='output'){
      const rows=await productionHistory(p.from,p.to);
      const n=total.receipts-total.reversedReceipts;
      if(!rows.length || !n)return [...lines,unavailable];
      const pieces=rows.reduce((s,d)=>s+d.produced,0);
      return [...lines,pieces+' pezzi prodotti, inclusi gli scartati · '+n+' scontrini · '+num(pieces/n)+' pezzi prodotti per scontrino.'];
    }
    const months=[...new Set(days.map(d=>d.day.slice(0,7)))];
    if (months.length<2) return ['Quali mesi vuoi confrontare?'];
    const table:{month:string;value:number;other:number}[]=[];
    for(const month of months){
      const group=days.filter(d=>d.day.startsWith(month));
      const count=group.filter(d=>d.receipts>d.reversedReceipts).length;
      const n=group.reduce((s,d)=>s+d.receipts-d.reversedReceipts,0);
      if(!count || !n)return [...lines,month+' · '+unavailable];
      if(mode==='average') table.push({month,value:n,other:summarizePeriod(group).netAmount*100/n});
      else {
        const r=await getPeriodResult(group[0].day,group[group.length-1].day);
        const value=mode==='result'?r.resultCents:mode==='staff'?r.staffCents:r.revenueCents;
        if(value==null || (mode==='staff'&&!r.revenueCents))return [...lines,month+' · '+unavailable];
        if (r.estimated)lines.push(month+' · stima gestionale');
        table.push({month,value:mode==='staff'?100*value/r.revenueCents!:value,other:value/count});
      }
    }
    function rank(field:'value'|'other',fmt:(x:number)=>string){
      const sorted=[...table].sort((a,b)=>b[field]-a[field]);
      return sorted.filter((r,i)=>i<2||r[field]===sorted[1][field]||r[field]===sorted[sorted.length-1][field])
        .map(r=>r.month+' '+fmt(r[field])).join(' · ');
    }
    if(mode==='staff')return [...lines,'Incidenza del personale sui ricavi netti e costo del personale per giorno con vendite, in ordine di incidenza.',
      ...table.sort((a,b)=>b.value-a.value).map(r=>r.month+' · '+num(r.value)+'% · '+money(r.other))];
    const title={revenue:'Ricavi netti',average:'Scontrini',result:'Risultato gestionale'}[mode];
    return [...lines,'Primi due e minimo, comprese le parità.',
      title+' · '+rank('value',mode==='average'?String:money),
      (mode==='average'?'Scontrino medio lordo':title+' per giornata')+' · '+rank('other',money)];
  },
};
