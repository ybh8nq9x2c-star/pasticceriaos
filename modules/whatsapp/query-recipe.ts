import { fold, unitOf, sameWord, numberWord, STOPWORDS } from './language';
import type { ReadInput, SpecialRead } from './query-special';

const decimal = (n:string) => Number(n.replace(',', '.'));
const asNumber = (n:string) => numberWord(n) ?? decimal(n);
const words = (s:string) => fold(s).replace(/[^\p{L}\d]+/gu,' ').trim().split(' ');
const nameQuestion = {ask:'Quale ricetta intendi? Scrivi il nome della scheda del prodotto finito.'};

function finishedIds(x:ReadInput) {
  const all = x.catalog.recipes.filter(r=>!r.preparation);
  const tokens = x.t.split(' ');
  const ids = x.recipeIds.filter(id=>all.some(r=>r.id===id));
  // Nomi coordinati con la parte comune detta una sola volta. Tutte le parole
  // significative devono esserci, comprese le qualifiche e gli eventuali numeri.
  const matches = all.flatMap(r=>{
    const name = words(r.name.split('·').at(-1)!).filter(w=>!STOPWORDS.has(w));
    if (name.length<2) return [];
    const positions = name.map(w=>tokens.findIndex(t=>sameWord(w,t)));
    return positions.every(i=>i>=0) ? [{id:r.id,positions}] : [];
  });
  const distinct = matches.filter(m=>!matches.some(a=>a.positions.length>m.positions.length &&
    m.positions.every(p=>a.positions.includes(p)))).sort((a,b)=>Math.max(...a.positions)-Math.max(...b.positions));
  if (distinct.length>=2 && /\b(?:fra|tra|sostituendo|confront\w*|dei due)\b/u.test(x.t)) return distinct.map(r=>r.id);
  if (ids.length) return ids;
  return distinct.map(r=>r.id);
}

function scale(x:ReadInput, selected:string[]): SpecialRead | undefined {
  const {t,previous}=x;
  const limited=/\b(?:coprire|riesco a fare|posso fare|riesco a preparare)\b/u.test(t)
    && /\b(?:resto disponibile|resto a disposizione|rese teoriche|resto illimitato)\b/u.test(t);
  const explicit=/\b(?:serv\w*|occor\w*|fabbisogno|distinta|ricalcol\w*|esplodi|esplosione|rimane|rimangono|avanza|avanzano|va nella dose|per dose)\b/u.test(t);
  const calculation=/\b(?:dos[ei]|ricetta|ingredient[ei]|fabbisogno|distinta|semilavorat[oi]|esplosione|esplodi)\b/u.test(t);
  if (!limited && !(explicit && (calculation || selected.length || /\b(?:stess\w*|quei)\b/u.test(t))) &&
      !(/\b(?:quante porzioni|quanti pezzi|che resa)\b/u.test(t) && /\bricetta\b/u.test(t))) return;
  if (/\b(?:prezz\w*|cost\w*|vend\w*|magazzino|scorte|giacenza|ordini|rimasti|scart\w*|fattur\w*|incass\w*|senza|tranne|esclud\w*)\b/u.test(t)) return;
  const references = /\b(?:stess\w*|quei|quell\w*|entrambi|precedent\w*)\b/u.test(t);
  const ids = selected.length ? selected : references && previous?.topic==='production' ? previous.recipeIds ?? [] : [];
  if (ids.length!==1) return ids.length || references || limited || calculation && /\d+|\bricetta\b/u.test(t) ? nameQuestion : undefined;
  const recipeId=ids[0];
  const body=fold(x.body);
  const call = (payload: Record<string,unknown>):SpecialRead=>({actionId:'analytics.telegram_recipe_scale',
    payload:{recipeId,...payload},topic:'production',recipeIds:ids,periods:[]});
  if (limited) {
    const stock = [...body.matchAll(/(?<![\d.,+−-])\b(\d+(?:[,.]\d+)?)\s*(kg|g|l|ml|pz)\b/gu)];
    const bases = x.catalog.recipes.flatMap(r=>r.preparation && (x.recipeIds.includes(r.id) ||
      x.ingredientProductIds.includes(r.preparation.productId)) ? [r.preparation.productId] : []);
    const candidates = [...new Set([...bases,...x.ingredientProductIds])];
    const after = stock.length===1 ? words(body.slice(stock[0].index!+stock[0][0].length).replace(/^\s*(?:di |d[’'])/u,'')) : [];
    const hits = x.catalog.ingredients.filter(r=>candidates.includes(r.id) &&
      words(r.name.split('·').at(-1)!).every((w,i)=>w===after[i]));
    const id = hits.length===1 ? hits[0].id : candidates.length===1 ? candidates[0] : null;
    if (!id || stock.length!==1 || !(decimal(stock[0][1])>0 && decimal(stock[0][1])<=1_000_000)) return {ask:'Quale ingrediente hai già pronto e in che quantità?'};
    return call({quantity:1,unit:'pieces',whole:'none',stock:{id,amount:decimal(stock[0][1]),unit:stock[0][2]}});
  }
  const whole = [...t.matchAll(/\b(\w+) inter[ae]\b/gu)].some(m=>unitOf(m[1])?.kind==='batch') ?
    (/\b(?:inter[ae] (?:di|per)|basi|semilavorati)\b/u.test(t) ? 'bases' : 'all') : 'none';
  const unit = [...body.matchAll(/\b\d+(?:[,.]\d+)?\s*([a-z]+)\b/gu)]
    .some(m=>unitOf(m[1])?.kind==='batch') ? 'batches' : 'pieces';
  if (/[-−]\s*\d|\d+\s*\/\s*\d+|\d+[,.]\d+[,.]\d+/u.test(body)) return {ask:'Indica una sola quantità positiva. Per le frazioni di dose usa la virgola.'};
  const amounts = [...body.matchAll(/(?<![\d.,-])\b(\d+(?:[,.]\d+)?)\b(?!\s*(?:kg|g|ml|l|%|euro|grammi|litri|chili)\b)/gu)]
    .filter(m=>!/^0\d/u.test(m[1]) && !/\d\s*%/u.test(body.slice(m.index!,m.index!+m[0].length+1)));
  if (!amounts.length && /\bmezza dose\b/u.test(t)) return call({quantity:0.5,unit:'batches',whole});
  if (!amounts.length && /\b(?:ricetta|per dose|nella dose|una dose|distinta)\b/u.test(t))
    return call({quantity:1,unit:'batches',whole});
  if (!amounts.length && !calculation) return;
  const quantity = amounts.length===1 ? decimal(amounts[0][1]) : 0;
  if (!(quantity>0 && quantity<=1_000_000) || (unit==='pieces' && !Number.isInteger(quantity)))
    return {ask:'Quanti pezzi o quante dosi vuoi calcolare? Indica una sola quantità.'};
  return call({quantity,unit,whole});
}

function pricing(x: ReadInput, ids:string[]):SpecialRead | undefined {
  const { t, previous } = x;
  const target = /\bmargine\b/u.test(t) && /\b(?:vendere|prezzo minimo|prezzo obiettivo|prezzo di vendita)\b/u.test(t);
  const compare = /\b(?:aument\w*|rincar\w*|variazion\w*|confront\w*|diminuit\w*)\b/u.test(t);
  const continued = previous?.topic==='production' && previous.metrics.includes('food') && /^e /u.test(t) && compare;
  if (!continued && !target &&
      !/\b(?:cost[oa] (?:della ricetta|diretto|standard|unitario|effettivo)|cost[oi] standard|costava|margine (?:diretto|standard|per pezzo|unitario)|margine percentuale sul prezzo|costo a pezzo)\b/u.test(t)) return;
  if (/\b(?:scart\w*|invendut\w*|fornitore|bollette|materie prime|dipendenti|percentuale dei ricavi|scontrini)\b/u.test(t)) return;
  if (!ids.length && continued) ids=previous.recipeIds ?? [];
  if (new Set(ids.map(id=>fold(x.catalog.recipes.find(r=>r.id===id)?.name ?? ''))).size!==ids.length) return nameQuestion;
  if (!ids.length && target) {
    // Solo un nome breve isolato. Non tagliare una variante sconosciuta.
    const short=/\bvendere (?:il |la |lo |l )?(\w{4,}) per (?:un |il )?margine\b/u.exec(t);
    if (short) {
      const matching=x.catalog.recipes.filter(r=>!r.preparation && sameWord(words(r.name.split('·').at(-1)!)[0],short[1]));
      if (matching.length===1) ids=[matching[0].id];
    }
  }
  if (!ids.length) return /\b(?:ricetta|per pezzo|a pezzo|margine diretto)\b/u.test(t) ? nameQuestion : undefined;
  const swap = /\bsostituendo\b/u.test(t);
  const keep = /\b(?:lasciare|mantenere|conservare)\b.*\bmargine\b/u.test(t);
  const margin = /\b(?:margine|margini|prezzo netto|euro per pezzo)\b/u.test(t);
  if (ids.length>4 || (keep || target) && ids.length!==1 || swap && ids.length!==2) return nameQuestion;
  if (ids.length>1 && !/\b(?:fra|tra|confront\w*|entrambi|due|tre|sostituendo|quale)\b/u.test(t)) return nameQuestion;
  const targetValue = target ? /\bmargine(?: diretto)? (?:del |di |al )?(\d+(?:[.,]\d+)?)\s*%/u.exec(fold(x.body)) : null;
  if (target && (!targetValue || !/\b(?:sul netto|sul ricavo|sul prezzo netto)\b/u.test(t) || decimal(targetValue[1])>=100))
    return {ask:'Quale percentuale di margine vuoi sul ricavo netto?'};
  const counts = swap ? [...t.matchAll(/\b(\d+) (?:vendite|pezzi|alla|al|di)\b/gu)].map(m=>Number(m[1])) : [];
  if (swap && (!counts.length || counts.some(n=>n!==counts[0] || n<1 || n>1_000_000)))
    return {ask:'Quante vendite vuoi spostare dal primo al secondo prodotto?'};
  if (x.calendar.issue) return {ask:x.calendar.issue};
  let periods=x.calendar.periods;
  if (/\bricetta di oggi\b/u.test(t) && periods.length>1) periods=periods.slice(0,1);
  if (continued && periods.length===1 && previous.periods.length) periods=[previous.periods.at(-1)!,periods[0]];
  if (periods.length>2 || (keep && periods.length!==2)) return {ask:'Quali due mesi devo confrontare?'};
  const dates=periods.map(p=>p.to);
  if (dates.length===1 && compare && periods[0].from.slice(0,7)!==dates[0].slice(0,7)) {
    const d=new Date(periods[0].from+'T12:00Z');
    dates.unshift(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1,0)).toISOString().slice(0,10));
  }
  const vat=/\biva (\d+(?:[,.]\d+)?)\s*%/u.exec(fold(x.body));
  return {actionId:'analytics.telegram_recipe_standard',topic:'production',recipeIds:ids,periods,metrics:['food'],
    payload:{recipeIds:ids,dates,margin,...(targetValue ? {target:decimal(targetValue[1])} : {}),
      ...(keep ? {keep:true} : {}),...(vat ? {vat:decimal(vat[1])} : {}),...(swap ? {swap:counts[0]} : {})}};
}

function output(x:ReadInput, ids:string[]):SpecialRead | undefined {
  const {t,periods}=x;
  const waste=/\b(?:scarto|scarti|buttat\w*)\b/u.test(t);
  const monthly=waste && /\b(?:in quale mese|per mese|mese per mese)\b/u.test(t) && /\b(?:percentuale|quota|incidenza)\b/u.test(t);
  const threshold=waste && /\bgiornat\w*\b/u.test(t) && /\balmeno\b/u.test(t) ?
    /almeno (?:il |l[’']\s*)?(\d+(?:[.,]\d+)?)\s*%/u.exec(fold(x.body)) : null;
  const top=/\b(?:quali |primi )?(\d+|\w+) semilavorati\b/u.exec(t);
  const ranking=top && /\b(?:prodotto|produzione)\b/u.test(t) && /\bkg\b/u.test(t) && /\b(?:maggior|piu|primi)\b/u.test(t);
  const flow=(/\b(?:preparat[oaie]|prodott[oaie])\b/u.test(t) && /\b(?:kg|chili|litri|grammi)\b/u.test(t)
    && x.catalog.recipes.some(r=>r.preparation && x.recipeIds.includes(r.id)) && !/\b(?:per|servono|dose|dosi)\b/u.test(t)) || /\bprodott[oaie]\b/u.test(t) && /\b(?:impiegat\w*|usato|utilizzat\w*)\b/u.test(t);
  if (!monthly && !threshold && !ranking && !flow) return;
  if (periods.length!==1) return {ask:'Quale periodo devo considerare per la produzione?'};
  const call=(payload:Record<string,unknown>,recipeIds?:string[]):SpecialRead=>({
    actionId:'analytics.telegram_recipe_output',topic:'production',periods,recipeIds,payload:{period:periods[0],...payload}});
  if (ranking) {
    const n=asNumber(top[1]);
    return n>=1 && n<=10 ? call({mode:'top',count:n}) : {ask:'Quanti semilavorati devo includere, da uno a dieci?'};
  }
  if (flow) {
    const bases=x.catalog.recipes.filter(r=>r.preparation && (x.recipeIds.includes(r.id) || x.ingredientProductIds.includes(r.preparation.productId)));
    if (bases.length!==1) return;
    return call({mode:'flow',recipeId:bases[0].id},[bases[0].id]);
  }
  if (!ids.length && x.previous?.topic==='production' && /\b(?:stess\w*|quei|quell\w*)\b/u.test(t)) ids=x.previous.recipeIds ?? [];
  if (ids.length!==1) return nameQuestion;
  return call({mode:monthly ? 'monthly' : 'threshold',recipeId:ids[0],...(threshold ? {minimum:decimal(threshold[1])} : {})},ids);
}

export function planRecipe(x: ReadInput): SpecialRead | undefined {
  if (/\b(?:crea|modifica|registra|aggiungi|salva|inserisci|ordina|annulla|scarica|prenota|imposta|conferma|programma|rettifica|invia)\b/u.test(x.t)) return;
  if (/\blotti\b/u.test(x.t) && /\b(?:valore|valevano|valgono|prezzi|costi|valorizza)\b/u.test(x.t)) {
    const ids=x.ingredientProductIds;
    const all=/\b(?:tutti|ingredienti in giacenza|lotti con residuo positivo|magazzino)\b/u.test(x.t);
    if ((!ids.length && !all) || ids.length>8) return {ask:'Di quali ingredienti vuoi il valore dei lotti residui?'};
    const [day,expires]=x.periods;
    if (expires && !/\b(?:scadon\w*|scadenz\w*|in scadenza)\b/u.test(x.t))
      return {ask:'Per quale singola data devo verificare i lotti residui?'};
    return {actionId:'analytics.telegram_lot_value',topic:'stock',ingredientProductIds:ids,periods:x.periods,
      payload:{...(ids.length?{ids}:{}),...(day ? {day:day.to}:{}),...(expires ? {expires}: {})}};
  }
  if (/\b(?:non|senza|tranne|eccetto|esclud\w*)\b/u.test(x.t) && !/\bsenza (?:contare|considerare) gli utilizzi\b/u.test(x.t)) return;
  if (/\b(?:finit[io]|usati|impiegati|utilizzati) (?:rispettivamente )?(?:in|nei|nel|nella|nelle)\b/u.test(x.t) &&
      /\b(?:rispettivamente|riparti\w*|per ricetta|separatamente)\b/u.test(x.t) && x.periods.length)
    return {ask:'Uno scarico complessivo non indica quanto è finito in ogni ricetta. Serve la registrazione dei consumi per singola preparazione.'};
  const ids=finishedIds(x);
  return output(x,ids) ?? pricing(x,ids) ?? scale(x,ids);
}
