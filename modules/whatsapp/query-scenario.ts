import { economicModel, productModel, type Field, type Change, type EconomicModel, type ProductModel } from '@/modules/reporting/scenario';
import { fold, numberWord } from './language';
import type { ReadInput, SpecialRead } from './query-special';

const askAmount = { ask:'Di quanto cambia ciascuna voce? Indica l’aumento o la riduzione in euro o in percentuale.' };
const askPeriod = { ask:'Quale periodo devo usare come base della simulazione?' };
const hypothesis = /\b(?:se|simul\w*|ipotizz\w*|avess\w*|avre\w+|sarebb\w*|fosse\w*|potre\w+|riducendo|aumentando|ridurrei|resterebb\w*|bastav\w*|dimezz\w*|obiettivo)\b/u;
const downward = /\b(?:riduc\w*|riduz\w*|ridott\w*|ridurr\w*|risparmi\w*|recuper\w*|tagli\w*|perso|perdess\w*|diminu\w*|abbass\w*|cal(?:a|o|are|asse|assero|avano|ato|ata)|in meno|sces\w*|scend\w*)\b/u;
const upward = /\b(?:aument\w*|increment\w*|alz\w*|rialz\w*|rincar\w*|saliss\w*|sal[eg]\w*|cresce\w*|in piu)\b/u;
const volume = /\b(?:pezz[io]|quantita|volum[ei]|vendut\w*|vendend\w*|vendess\w*|vend[oi])\b/u;
const price = /\b(?:prezz[io]|al pubblico|al banco|listino|alz\w*|rincar\w*)\b/u;
const costs: [Exclude<Field,'net'>,RegExp][] = [
  ['food',/\b(?:materie(?: prime)?|ingredienti|food ?cost)\b/u],
  ['packaging',/\b(?:imball\w*|confezioni)\b/u],
  ['energy',/\b(?:elettric\w*|corrente|luce|energia)\b/u],
  ['utilities',/\b(?:altre utenze|gas e acqua)\b/u],
  ['waste',/\b(?:scart[io]|invendut\w*|sprechi)\b/u],
];
const costFields = (t:string) => {
  const keys = costs.filter(([,test]) => test.test(t)).map(([key]) => key);
  // «Bollette» da solo comprende elettricità e altre utenze, due voci distinte.
  if (/\bbollette\b/u.test(t) && !/\b(?:gas|acqua|luce|corrente|elettric\w*|energia|utenze)\b/u.test(t))
    keys.push('energy','utilities');
  return keys;
};

type Figure = { value:number; unit:'cents'|'bp'; start:number; end:number; sign:number };
// Mai recuperare solo la parte decimale o la coda di un importo non valido.
function figures(t:string): Figure[] | undefined {
  const pattern = /(?<![\w.,])([+\-−]?)\s*(\d+(?:[.,]\d+)*|[a-z]+)\s*(%|per cento\b|€|euro\b|cent(?:esim[oi])?\b)/gu;
  const results:Figure[] = [];
  for (const match of t.matchAll(pattern)) {
    const [,sign,raw,unit] = match;
    const percent = unit === '%' || unit === 'per cento';
    const word = raw === 'mille' ? 1000 : numberWord(raw);
    if (word == null && !/^\d+$|^\d+[.,]\d{1,2}$|^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u.test(raw)) {
      if (/\d/u.test(raw)) return;
      continue;
    }
    const normalized = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u.test(raw) ? raw.replaceAll('.','') : raw;
    const amount = word ?? Number(normalized.replace(',','.'));
    if (unit.startsWith('cent') && !Number.isInteger(amount)) return;
    const value = unit.startsWith('cent') ? amount : Math.round(amount * 100);
    if (!Number.isSafeInteger(value)) return;
    results.push({value, unit:percent ? 'bp' : 'cents', start:match.index, end:match.index + match[0].length,
      sign:sign === '+' ? 1 : sign ? -1 : 0});
  }
  return results;
}

function direction(text:string, explicit:number) {
  const before = downward.test(text), after = upward.test(text);
  if (before && after && !explicit) return 0;
  if ((explicit > 0 && before) || (explicit < 0 && after)) return 0;
  return explicit || (before ? -1 : after ? 1 : 0);
}

function pricePlan(x:ReadInput, raw:string, values:Figure[]): SpecialRead {
  if (!x.periods.length) return askPeriod;
  if (x.periods.length !== 1) return {ask:'Quale dei periodi devo usare per le vendite di partenza?'};
  const ids = x.recipeIds.length ? x.recipeIds : /\b(?:quel|quello|stesso|stessa)\b/u.test(x.t) && x.previous?.topic === 'products'
    ? x.previous.recipeIds ?? [] : [];
  if (ids.length !== 1 || !x.catalog.recipes.some(r => r.id === ids[0] && !r.preparation))
    return {ask:'Per quale prodotto venduto al pezzo devo simulare la variazione?'};
  if (!values.length) {
    // Solo la base di vendita osservata. Nessun prezzo ipotetico in memoria.
    const prev=x.previous;
    if (prev?.topic==='products' && prev.recipeIds?.length===1 && prev.recipeIds[0]===ids[0] &&
        /\b(?:quel|questo|stesso) (?:nuovo )?prezzo\b/u.test(x.t) && /\blordo\b/u.test(x.t) &&
        /\b(?:pezz[oi]|minimo|quantita)\b/u.test(x.t) &&
        !/\b(?:solo|soltanto|senza|escludi|esclus[oi]|tranne|weekend|fine settimana|netto|iva|margine)\b/u.test(x.t))
      return {topic:'products',actionId:'analytics.telegram_receipts',recipeIds:ids,
        payload:{...x.periods[0],view:'products',recipeIds:ids},
        limit:'Queste sono le vendite effettive. Per stimare i pezzi necessari ripeti il prezzo lordo al pezzo. Non conservo il prezzo simulato.'};
    return {ask:'Quale prezzo lordo al pezzo vuoi provare?'};
  }
  if (values.length > 2 || /\b(?:oppure|iva|netto|margine)\b/u.test(x.t)) return {ask:'Posso stimare il lordo di un prodotto con un prezzo e una variazione dei pezzi. Quali valori devo usare?'};
  const model:ProductModel = {recipeId:ids[0]};
  for (const [i,f] of values.entries()) {
    const before = raw.slice(i ? values[i-1].end : 0, f.start).split(/\s+e\s+|[?!]/u).at(-1) ?? '';
    const after = raw.slice(f.end,values[i+1]?.start).split(/\s+e\s+|[,?!]/u)[0];
    const clause = before + ' ' + after;
    const kind = f.unit === 'bp' && (volume.test(clause) && !price.test(clause) || /\b(?:pezzi|quantita|volumi)\b/u.test(clause));
    const sign = direction(clause, f.sign);
    if (kind) {
      if (!sign || model.volumeBp != null) return askAmount;
      model.volumeBp = sign * f.value;
    } else {
      if (model.price || (!sign && !(f.unit === 'cents' && /(?:\ba|\bdi|\bprezzo)\s*$/u.test(before)))) return askAmount;
      model.price = f.unit === 'bp' ? {bp:sign*f.value} : sign ? {addCents:sign*f.value} : {setCents:f.value};
    }
  }
  if (!productModel.safeParse(model).success) return askAmount;
  return {topic:'products', actionId:'analytics.telegram_price_scenario', recipeIds:ids,
    payload:{period:x.periods[0],model}};
}

// Si ammettono solo voci esplicite del conto. Due percentuali hanno ciascuna
// il proprio complemento. Una voce fissa o non risolta non diventa un taglio.
function changesFor(raw:string, values:Figure[]):Change[] | undefined {
  const changes:Change[] = [];
  const clauses = raw.split(/\b(?:oppure|o in alternativa)\b|[?!]|\s+e\s+(?=(?:(?:avessi|avessimo|solo) )?(?:(?:del|del[l]?['’]|di|il|la)\s*\d|riduc|risparmi|aument|tagli|dimezz|azzer|elimin|perso|abbass|con (?:il|la) ))/u);
  let lastSign = 0;
  for (const clause of clauses) {
    const fs = figures(clause);
    if (!fs || fs.length > 1) return;
    if (!fs.length && !/\b(?:azzer\w*|elimin\w*|dimezz\w*)\b/u.test(clause)) {
      if (costFields(clause).length && (upward.test(clause) || downward.test(clause))) return;
      continue;
    }
    const rateText = clause.split(/[,?]\s*(?:quanto|quale|come|che |cosa|di quanto|quanti)/u)[0];
    const keys:Field[] = costFields(rateText);
    if (/\b(?:ricavi|fatturato netto)\b/u.test(rateText) &&
        !/\b(?:non (?:cambiar\w*|toccar\w*) (?:i )?ricavi|ricavi (?:fermi|invariati)|a parita di ricavi)\b/u.test(rateText)) keys.push('net');
    if (!keys.length || /\b(?:personale|affitto|manutenzione|stipendi|fornitor\w*|acquisti|gasolio)\b/u.test(rateText)) return;
    if (/\b(?:gas|acqua)\b/u.test(rateText) && !keys.includes('utilities')) return;
    const f = fs[0];
    let amount:Change['amount'];
    if (f) {
      const sign = direction(rateText, f.sign) || (!f.sign && !downward.test(rateText) && !upward.test(rateText) ? lastSign : 0);
      if (!sign) return;
      lastSign = sign;
      amount = f.unit === 'bp' ? {bp:sign*f.value} : {cents:sign*f.value};
    } else amount = {bp:/\bdimezz/u.test(clause) ? -5000 : -10000};
    if (keys.length > 1 && 'cents' in amount) return;
    for (const field of keys) changes.push({field,amount});
  }
  if (!changes.length || values.length > changes.length) return;
  return changes;
}

export function planScenario(x:ReadInput):SpecialRead | undefined {
  const {t,periods,previous} = x;
  if (/\b(?:registra|salva|modifica|imposta|annulla|cancella|ordina|conferma|aggiungi|crea|inserisci|prenota|invia|aggiorna)\b/u.test(t)) return;
  const raw = fold(x.body);
  const target = /\bmargine (?:operativo|gestionale|obiettivo)|\b(?:obiettivo|raggiung\w*) (?:di |un |il )*margine\b/u.test(t);
  const duplicate = /\bscart[io]\b/u.test(t) && /\b(?:sottraess\w*|doppio conteggio|sottra\w* (?:di nuovo|ancora))\b/u.test(t);
  const balance = /\b(?:pareggio|tornare a zero|break even)\b/u.test(t);
  const days = /\b(?:apert\w*|giorn[ie] di apertura)\b/u.test(t) && /\b(?:tanti|stess\w*|ugual\w*) giorn\w*\b/u.test(t) && /\b(?:media netta|ricavi netti)\b/u.test(t);
  const wanted = hypothesis.test(t) || (target && /\b(?:raggiung\w*|ottenere|arrivare|mantenere)\b/u.test(t)) ||
     /\b(?:quel|questo) (?:nuovo )?prezzo\b/u.test(t) || /\b(?:di quanto|quanto)\b.*\b(?:prima di|al massimo)\b/u.test(t);
  if (!wanted && !balance && !duplicate && !days) return;
  if (/\b(?:preventiv\w*|scontrini scontati|dosi|ricetta|impasto|resa|margine (?:unitario|diretto)|conto le righe)\b/u.test(t)) return;
  const fields = costFields(t);
  const priceQuery = (price.test(t) || volume.test(t) || /\b(?:lordo|incasserei)\b/u.test(t)) &&
    !fields.length && !target && !balance && !days && !/\b(?:costo standard|fornitor\w*|listino di|acquist\w*)\b/u.test(t);
  const vsPrice = /\b(?:quel|questo|nuovo) (?:nuovo )?prezzo\b/u.test(t);
  const units = figures(raw);
  const excludes = /\b(?:non (?:riduc|alz|aument|abbass|tagli|dimezz|elimin|vend|cala|scend)|tranne|esclus[oi]|eccetto|anziche|invece di|anzi)\w*\b/u.test(t);
  if (priceQuery && excludes) return askAmount;
  if (priceQuery && (vsPrice || (units?.length && (price.test(t) || x.recipeIds.length || volume.test(t)))))
    return pricePlan(x,raw,units ?? []);
  const waste = /\b(?:scart[io]|perdita|avanzi|avanzat[ie]|sprechi)\b/u.test(t) && /\b(?:riduc\w*|diminu\w*|risparmi\w*|tagli\w*)\b/u.test(t);
  if (!duplicate && !days && !balance && !target && !fields.length && !waste && !/\bricavi netti\b/u.test(t)) return;
  if (!periods.length) return askPeriod;
  if (!units) return askAmount;
  if (excludes || /\b(?:raddopp\w*|triplic\w*|quadruplic\w*)\b/u.test(t)) return askAmount;
  if (waste && periods.length === 1 && units.length === 1 && units[0].unit === 'bp' &&
      units[0].value <= 10_000 && units[0].sign <= 0 && fields.every(f => f === 'waste') &&
      !x.supplierId && !/\b(?:ricavi|personale|affitto|incassi)\b/u.test(t)) {
    const bases = x.catalog.recipes.filter(r => x.recipeIds.includes(r.id) && r.preparation);
    const ids = [...new Set([...x.ingredientProductIds,...bases.map(r => r.preparation!.productId)])];
    if (ids.length === 1 && bases.length === x.recipeIds.length)
      return {topic:'movements',actionId:'analytics.telegram_scenario',recipeIds:x.recipeIds,
        ingredientProductIds:x.ingredientProductIds,payload:{period:periods[0],model:{mode:'articleWaste',productId:ids[0],reduction:units[0].value}}};
  }
  if (x.recipeIds.length || x.ingredientProductIds.length || x.supplierId)
    return {ask:'Il conto aggregato non separa il costo di un singolo articolo. Quale importo documentato devo usare per quella voce?'};
  const build = (model:EconomicModel, metrics:Field[] = [], compare=false):SpecialRead => {
    if (!economicModel.safeParse(model).success) return askAmount;
    if (periods.length > (compare ? 2 : 1)) return {ask:'Su quale periodo devo applicare la variazione?'};
    return {topic:'economy',actionId:'analytics.telegram_scenario',metrics,
      payload:{period:periods[0],model,...(compare && periods[1] ? {compare:periods[1]} : {})}};
  };
  if (days) {
    const distinct = periods.filter((p,i) => periods.findIndex(v => v.from===p.from && v.to===p.to)===i);
    if (distinct.length !== 2) return {ask:'Quali due periodi vuoi confrontare per giorni di attività?'};
    return {topic:'economy',actionId:'analytics.telegram_scenario',periods:distinct,
      payload:{period:distinct[0],compare:distinct[1],model:{mode:'days'}}};
  }
  if (duplicate) return build({mode:'duplicateWaste'});
  if (target && units.length === 1 && units[0].unit === 'bp' && /\b(?:obiettivo|raggiung\w*|prima di|al massimo|voluto|otten\w*|dov\w*|arrivare|mantenere)\b/u.test(t)) {
    const room = /\b(?:crescere|aument\w*|spendere in piu|al massimo)\b/u.test(t);
    if (room && fields.length !== 1) return {ask:'Quale voce di costo vuoi aumentare mantenendo il margine?'};
    return build({mode:'target',target:units[0].value,...(room ? {headroom:fields[0]} : {})});
  }
  const action = /\b(?:azzer\w*|elimin\w*|dimezz\w*)\b/u.test(t);
  if (balance && !action && !units.length) {
    const same = /\b(?:stess\w*|quelle|queste)\b.*\bvoci\b/u.test(t);
    const inherited = previous?.topic === 'economy' ? previous.metrics.filter((k): k is Exclude<Field,'net'> =>
      costs.some(([key]) => key === k)) : [];
    if (same && !fields.length && !inherited.length) return {ask:'Quali costi seguono i ricavi nel calcolo del pareggio?'};
    const proportional = fields.length ? fields : same ? inherited : /\b(?:costi fissi|costi invariati)\b/u.test(t) ? [] : ['food','packaging'] as const;
    return build({mode:'breakEven',proportional:[...proportional],gross:/\blord\w*\b/u.test(t)},[...proportional]);
  }
  if (!action && !units.length) return target || (fields.length && (upward.test(t) || downward.test(t))) ? askAmount : undefined;
  if (!fields.length && !/\bricavi netti\b/u.test(t)) return;
  if (/\b(?:scart[io]|materie prime|ingredienti) (?:di|del|della|dell|dei|degli|delle) (?!\d|venduto|periodo|mese|anno|settimana|semestre|produzione|laboratorio|pasticceria)/u.test(t))
    return {ask:'Ho solo il costo complessivo della voce. Vuoi simulare una variazione sull’intero totale?'};
  const goal = units.find(f => f.unit === 'cents' && /^\s*(?:al mese|mensili)\b/u.test(raw.slice(f.end)));
  const text = goal ? raw.slice(0,goal.start) + raw.slice(goal.end) : raw;
  const changes = changesFor(text,units.filter(f => f !== goal));
  if (!changes) return askAmount;
  const alternatives = /\b(?:oppure|o in alternativa)\b/u.test(t);
  return build({mode:'changes',changes,alternatives,...(goal ? {monthlyGoal:goal.value} : {})},changes.map(c => c.field),
    !alternatives && /\b(?:rispetto|livello|confront\w*)\b/u.test(t));
}
