import { numberWord } from './language';
import { planRecipe } from './query-recipe';
import { planScenario } from './query-scenario';
import { planReceipts } from './query-receipts';

import type { Catalog } from './frames';
import type { QueryPeriod, Period } from './query-period';
import type { QueryPlan } from './query-model';

export type ReadInput = {
  body:string; t:string; calendar:QueryPeriod; catalog:Catalog; previous?:QueryPlan;
  periods:Period[]; recipeIds:string[]; ingredientProductIds:string[]; supplierId?:string;
};
export type SpecialRead = { ask:string } | {
  limit?:string; actionId:string; payload:Record<string,unknown>; topic:QueryPlan['topic'];
  metrics?:QueryPlan['metrics']; recipeIds?:string[]; ingredientProductIds?:string[]; periods?:Period[];
};

function detail(x:ReadInput):SpecialRead|undefined {
  const {t,periods}=x;
  if (periods.length!==1) return;
  const period=periods[0];
  const grouped=(mode:string,topic:QueryPlan['topic'],days?:number):SpecialRead=>({
    topic,actionId:'analytics.telegram_groups',payload:{mode,period,days},
  });
  if (/\bpreventiv\w*\b/u.test(t)) {
    if (x.recipeIds.length) return;
    if (/\b(?:accont\w*|sald[oi])\b/u.test(t)) return grouped('payments','quotes');
    if (/\brifiutat\w*\b/u.test(t) && /\bprodotto\b/u.test(t)) return grouped('offerLoss','quotes');
    const lead=/\b(?:almeno|minimo) (\w+) giorni\b/u.exec(t);
    if (lead && /\b(?:anticipo|ritiro)\b/u.test(t)) {
      const n=numberWord(lead[1])??Number(lead[1]);
      return Number.isInteger(n) && n>=0 && n<=365 ? grouped('offerLead','quotes',n) : {ask:'Quanti giorni di anticipo devo considerare?'};
    }
    return;
  }
  if (/\b(?:consegnato piu spesso|prime? \w+ fornitor\w*|prim[oi] (?:\w+ )?fornitor\w*)\b/u.test(t) && /\b(?:imponibile|fatturato|ddt)\b/u.test(t) && !x.supplierId && !x.ingredientProductIds.length){
    const count=/\bprim[ie] (\w+) fornitor/u.exec(t)?.[1];
    const maxRows=count ? numberWord(count)??Number(count) : 1;
    if(!Number.isInteger(maxRows)||maxRows<1||maxRows>10)return {ask:'Quanti fornitori vuoi confrontare, da uno a dieci?'};
    const frequency=t.includes('spesso');
    return {actionId:'purchases.history',topic:'purchases',payload:{...period,basis:frequency?'delivery':'invoice',rank:frequency?'frequency':'amount',maxRows}};
  }
  if (x.recipeIds.length || x.ingredientProductIds.length || /\b(?:esclud\w*|senza|soltanto|tranne|fornitor\w*|ddt|fattur[ae])\b/u.test(t))return;
  if (/\b(?:produzion\w*|prodott[ie]|finiti|usciti)\b/u.test(t) && /\b(?:ogni |per )scontrino\b/u.test(t))return grouped('output','production');
  if (/\b(?:meno|minimo di) scontrini\b/u.test(t) && /\b(?:giornat\w*|giorno)\b/u.test(t)) return grouped('quiet','sales');
  if (/\b(?:quota|percentuale)\b/u.test(t) && /\b(?:week ?end|fine settimana)\b/u.test(t) && /\b(?:lordo|incasso)\b/u.test(t))return grouped('weekend','sales');
  if (/\bmes[ei]\b/u.test(t)&&/\b(?:vince|massim\w*|graduator\w*|di piu|miglior\w*|piu scontrini)\b/u.test(t)){
    if(t.includes('personale')) return grouped('staff','economy');
    if(t.includes('ricavi netti')) return grouped('revenue','economy');
    if(t.includes('scontrin')) return grouped('average','sales');
    if(t.includes('risultato')) return grouped('result','economy');
  }

}

export function dedicated(x:ReadInput):SpecialRead|undefined {
  const {t,periods,ingredientProductIds}=x;
  if (/\b(?:scort[ea]|magazzino|giacenza|soglia|lotti)\b/u.test(t) && /\b(?:aperture|durata|sarebbe bastat\w*)\b/u.test(t))
    return {ask:'La copertura richiede il saldo alla data e il consumo per giornata di apertura. Non posso stabilire le aperture dai soli scontrini.'};
  if (/\b(?:salvo|tranne|senza(?! trattarl)|eccetto|escludendo)\b/u.test(t) &&
      /\b(?:fornitor\w*|ddt|preventiv\w*|esclus[oi] i prodotti)\b/u.test(t) && !/\bsenza (?:gli )?aperti\b/u.test(t))
    return {ask:'Quale sottoinsieme devo includere? Non posso applicare questa esclusione al totale.'};
  if (periods.length===1 && x.recipeIds.length===1 && /\b(?:per giornata|al giorno|per giorno)\b/u.test(t)
      && /\b(?:prodotto|produzione|ho fatto)\b/u.test(t) && !/\b(?:vendut\w*|scart\w*|esclud\w*|senza|weekend|ferial\w*)\b/u.test(t))
    return {actionId:'analytics.telegram_groups',topic:'production',recipeIds:x.recipeIds,
      payload:{period:periods[0],mode:'dailyOutput',recipeId:x.recipeIds[0]}};
  if (/\blistin\w*\b/u.test(t) && /\b(?:risparmi\w*|alternativ\w*)\b/u.test(t) && !/\bvendit\w*\b/u.test(t))
    return {ask:'Per stimare un risparmio di acquisto occorrono i due listini in vigore, formati e quantità confrontabili. Il prezzo di vendita non è una base valida.'};
  const specialized=planScenario(x)??planRecipe(x)??planReceipts(x)??detail(x);
  if (specialized) return specialized;
  if (periods.length && ingredientProductIds.length===1 &&
    /\b(?:prezzo|costa(?:va)? al|costo al|rincara\w*)\b/u.test(t)
    && !/\b(?:medi\w*|pagato|lista|listin\w*|lott\w*|ricett\w*|scontrin\w*|vendit\w*|margine|sconto|confezio\w*)\b/u.test(t))
    return {actionId:'analytics.telegram_price_history',topic:'stock',ingredientProductIds,
      payload:{periods,id:ingredientProductIds[0]}};
}
