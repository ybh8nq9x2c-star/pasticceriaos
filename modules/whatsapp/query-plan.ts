// Piano puro. L'intero turno determina soggetto, filtro e periodi prima di scegliere una lettura.
import { fold, sameWord, numberWord, tokenize } from './language';
import { findMentions, type Ref } from './resolve';
import type { Catalog } from './frames';
import { PERIOD_REFERENCE, type QueryPeriod, type Period } from './query-period';
import { periodSchema, salesMetrics, type QueryMemory, type QueryPlan, type Metric } from './query-model';
import { dedicated, type SpecialRead } from './query-special';
import { refusalFor } from './guide';

const plain = (s:string) => fold(s).replace(/[^\p{L}\d]+/gu,' ').trim();
const follow = /^(?:e |invece |sempre |solo |anche |allora |rifai |nello stesso |per (?:le|gli|lo) stess|di quel|fra le stesse|se tolgo gli aperti|in che percentuale|con quel |di quei |dei due |per gli stessi |tra le stesse |di entrambi |quanto mi rimane di entrambi)|\b(?:quell[oaie]|quel|stess[oaie]|differenza|variazione|rispetto a prima|confrontali|percentualmente|considerando solo)\b/u;
const comparison = /\b(?:confront\w*|differenza|scarto percentuale|variazion\w*|aumentat\w*|calat\w*|cambiat\w*|crescit\w*|calo|rispetto|distanza|in piu|in meno|peggio|meglio)\b/u;
const weekend = /\b(?:week ?end|fine settimana|sabati|domeniche)\b/u;
const weekday = /\b(?:ferial\w*|lunedi (?:al|a) venerdi)\b/u;
const contextual = /\b(?:stess[oaie]|quel|quell[oaie]|entrambi|precedent[ei])\b/u;
const operative = /\b(?:registra(?:mi)?|inserisci|fattura a|accredita|rettifica|carica|cancella|modifica|aggiungi|imposta|ordina|annulla|conferma|programma|invia|salva|segna|scarica|prenota|emet(ti|tere)|crea|prendi nota)\b/u;
// I resoconti operativi con una data non diventano riepiloghi per il solo fatto di nominare un prodotto.
const operationLead = /^(?:(?:e |oggi |ieri |domani |per favore |mi )*)(?:(?:ho|abbiamo) (?:fatt[oaie]|prodott[oaie]|scartat[oaie]|sfornat[oaie]|buttat[oaie]|vendut[oaie]|ricevut[oaie]|contato|comprat[oaie]|preparat[oaie])|(?:sono |e )?arrivat[oaie]|(?:puoi|potresti) (?:mettere|registrare|ordinare|creare|segnare|aggiungere|prenotare|preparare)|inventario|ricetta|preventivo per|(?:ddt|fattura|preventivo|ordine|acconto|produzione|scarto) (?:n |numero |per )?\d+)\b/u;
const explicitTask = (t:string) => operative.test(t) || operationLead.test(t) ||
  /^(?:e |poi )?(?:\d+ (?:kg|g|l|ml|pezzi|pz|litri|chili)|(?:prepara|verifica iva|applica i prezzi|avvia|ricevi|archivia|associa|collega|chiudi|sforna|scarta|sposta|aggiorna|incassa|imposta|conta|trasforma|creami|segna|annullo))\b/u.test(t);
const business = /\b(?:scontrin\w*|ricav[oi]|incass\w*|vendut[oaie]|vendit[ae]|fatturat[oi]|util[ei]|risultato|guadagn\w*|costi|costo|giacenz\w*|saldo|scarti|preventiv\w*|prodott\w*|produzione|ddt|fatture|consegn\w*|acquist\w*|personale|incidenza|profitto|margine)\b/u;

export function possibleFollowUp(body: string, calendar: QueryPeriod) {
  const t = plain(body);
  if (explicitTask(t)) return false;
  return follow.test(t) || (calendar.explicit && t.length < 48 && !business.test(t)) || t.split(' ').length <= 4 && !operative.test(t);
}

export function wantsQuery(body: string, calendar: QueryPeriod) {
  const t = plain(body);
  return !explicitTask(t) && (calendar.explicit && business.test(t)
    || /^(?:e |nello stesso |invece |sempre |per gli stessi |solo (?:i|le) |differenza |confronta )/u.test(t));
}

// Il nome intero prevale su un suo prefisso. Il plurale italiano è ammesso, un refuso no.
function named<T extends Ref>(text: string, rows: T[], supplier=false) {
  const words = text.split(' ');
  const matches: T[] = [];
  let ambiguous = false;
  const names = rows.flatMap(r => {
    const full = plain(r.name);
    const short = plain(supplier ? r.name.split('·').at(-1)! : r.name.replace(/^Base\s*·\s*/iu,''));
    return [...new Set([full,short])].filter(Boolean).map(name=>({r,words:name.split(' ')}));
  });
  for (let i=0; i<words.length; i++) {
    const found = names.filter(x=>x.words.length+i<=words.length && x.words.every((w,j)=>w===words[i+j] || !supplier && sameWord(w,words[i+j])));
    if (!found.length) continue;
    const length = Math.max(...found.map(x=>x.words.length));
    const longest = found.filter(x=>x.words.length===length);
    const exact = longest.filter(x=>x.words.every((w,j)=>w===words[i+j]));
    const hits = exact.length ? exact : longest;
    if (hits.length !== 1) ambiguous = true;
    else if (!matches.includes(hits[0].r)) matches.push(hits[0].r);
    i += length-1;
  }
  return { ids: matches.map(r=>r.id), ambiguous };
}

const signals: [Metric, RegExp][] = [
  ['average',/\bscontrin\w* medi\w*|\bmedia (?:uno |di uno |dello )?scontrino\b/u],
  ['daily',/\b(?:al|per|a|ogni|costa|costo di) (?:un |una )?giorn(?:o|ata)\b|\bmedia giornaliera\b/u],
  ['days',/\b(?:aperture|chiusure|giorn\w* (?:aper\w*|chius\w*|di apertura|di chiusura))\b/u],
  ['receipts',/\b(?:scontrin\w*|quante vendite)\b/u],
  ['gross',/\b(?:lord[oaie]|incass\w*|fatturato|vendit[ae]|vendut[oaie])\b/u],
  ['net',/\b(?:fatturato|ricav[oi]|nett[oi])\b/u],
  ['result',/\b(?:utile|profitto|risultato|guadagn\w*|quanto (?:mi |ci )?resta)\b/u],
  ['margin',/\b(?:margine (?:operativo|gestionale)|calcola il margine)\b/u],
  ['costs',/\b(?:costi (?:operativi|totali|complessivi)|totale dei costi|spese complessive|(?:costa|costo di) (?:un |una )?giorn\w* di apertura)\b/u],
  ['staff',/\b(?:personale|costo del lavoro)\b/u],
  ['utilities',/\b(?:gas|acqua|utenze)\b/u],
  ['packaging',/\b(?:imball[oi]|imballagg\w*|confezion[ei])\b/u],
  ['monthly_average',/\bmedie mensili\b/u],
  ['energy',/\b(?:bollett\w*|elettricit\w*|energia)\b/u],
  ['food',/\b(?:food ?cost|materie prime|ingredienti (?:confezioni|e imballaggi))\b/u],
  ['rent',/\baffitto\b/u],
  ['waste',/\bscart[oi]\b/u],
  ['other',/\baltre (?:spese|voci)\b/u],
];
function measures(t: string): Metric[] {
  const keys = signals.filter(([,test])=>test.test(t)).map(([k])=>k);
  if (/\b(?:incasso|lordo) medio|\bmedio lordo per gruppo\b/u.test(t) && !keys.includes('average') && !keys.includes('daily'))keys.push('daily');

  if (/\b(?:variazione dei costi|effetto dei costi|aumentati i costi)\b/u.test(t)&&!keys.includes('costs')) keys.push('costs');
  if (keys.includes('monthly_average') && !keys.includes('daily')) keys.push('daily');
  if (keys.includes('margin') && !keys.includes('result')) keys.push('result');
  if (keys.includes('gross') && !keys.includes('receipts') && /\bvendite\b/u.test(t)) keys.push('receipts');
  return keys;
}
type PlanResult = { read?:Exclude<SpecialRead,{ask:string}>; plan?:QueryPlan; prior?:Period; ask?:string; limit?:string };
export const needPeriod = 'Per quale periodo? Indica il giorno o le date di inizio e fine.';
const needArticle = 'Quale prodotto intendi? Indicami il nome completo della scheda.';
const tooWide = 'Posso confrontare due periodi al massimo, ciascuno fino a 366 giorni. Quali date devo usare?';

export function planQuery(body:string, calendar:QueryPeriod, catalog:Catalog, old?:QueryMemory): PlanResult | null {
  const t = plain(body);
  const memory = possibleFollowUp(body,calendar) ? old : undefined;
  const previous = memory?.plan;
  const hasBackRef = contextual.test(t);
  const delta = comparison.test(t);
  const tue=/\bmartedi (?:al|a) venerdi\b/u.test(t);
  const filter = weekend.test(t) ? tue ? 'tue_split' : weekday.test(t) ? 'split' : 'weekend' : weekday.test(t) ? 'weekday' : undefined;
  const metrics = measures(t);
  const top = /\b(?:(\d+|[a-z]+) giorni|giorno) (?:con (?:il |l )?(?:piu|maggior|massimo) incasso|miglior[ei] per incasso)\b/u.exec(t);
  const removeDays = /\b(?:esclud\w*|tolg\w*|senza|tolti)\b.*\b(?:giorni|giornate|giorno)\b/u.test(t);
  if (refusalFor(t) || /\b(?:stipend\w*|retribuzion\w*|per persona|singol\w* dipendente|busta paga|credenzial\w*|compens\w*)\b/u.test(t))
    return null;
  if (explicitTask(t) && (!body.includes('?') || operative.test(t) || /^(?:puoi|potresti) /u.test(t))) return null;
  if (/\bfattur[ae]\b/u.test(t) && /\b(?:ddt|bolle)\b/u.test(t) &&
      /\b(?:raggrupp\w*|riunisc\w*|riepilogativ\w*|comprendon\w*)\b/u.test(t))
    return {ask:'Per contare le fatture riepilogative occorre verificare i DDT distinti collegati a ogni fattura. Il totale dei documenti in archivio non basta.'};
  if (!calendar.explicit && /\bordini ricevuti\b/u.test(t) && /\b(?:a chi|quale fornitore)\b/u.test(t))
    return {ask:'Per quale periodo di consegna vuoi confrontare gli acquisti per fornitore? Gli ordini ricevuti non provano i pagamenti.'};
  // Una causa di scarto non è una categoria di spesa. Non allargare
  // una richiesta filtrata al totale aziendale.
  if (/\b(?:rott[ei]|rottur[ae]|danneggiat[ei]|caus[ae] di scarto|scadenz[ae] all apertura|stesse cause)\b/u.test(t)
    && /\b(?:cost\w*|confezion\w*|scart\w*|pers\w*|frequente|valore)\b/u.test(t))
    return {ask:'Non posso attribuire con certezza gli scarti a questa causa. Il costo totale degli acquisti o degli imballaggi non misura la perdita richiesta.'};
  if (/\b(?:fornitor\w*|fattur[ae])\b/u.test(t) && /\b(?:da pagare|debit\w*|scadut\w*|scadenze|saldare)\b/u.test(t))
    return {ask:'Le scadenze delle fatture non dimostrano il debito residuo. Servono i pagamenti e gli storni alla data richiesta.'};
  if (/\b(?:conversioni|unico totale in kg)\b/u.test(t) && /\b(?:litri|latte|sacchetti|pezzi|uova)\b/u.test(t))
    return {ask:'Non posso sommare kg, litri e pezzi. Occorrono densità e peso per unità documentati per ciascun articolo.'};
  if (/\b(?:per ora lavorata|ore lavorate)\b/u.test(t) && /\b(?:pasticcer\w*|prodott\w*)\b/u.test(t))
    return {ask:'Le quantità per giornata non provano la produttività individuale. Servono ore lavorate e produzioni attribuibili alla stessa persona.'};
  if (/\b(?:qualita|puntualita)\b/u.test(t) && /\blistin\w*\b/u.test(t))
    return {ask:'Il listino dimostra il prezzo offerto. Per stabilire la convenienza servono anche qualità comparabile, puntualità e costo di trasporto.'};
  if (/\b(?:perche|causa)\b/u.test(t) && /\brifiutat\w*\b/u.test(t) && /\bpreventiv\w*\b/u.test(t))
    return {ask:'Prezzo e rifiuto insieme non provano la causa. Occorrono motivazioni documentate e un confronto tra offerte equivalenti.'};
  if (/\b(?:previsione|preved\w*|dimostrami|garanti\w*)\b/u.test(t) && /\b(?:vender\w*|incassero|fatturero|guadagnero)\b/u.test(t))
    return {ask:'Le vendite storiche non dimostrano quelle future. Serve una serie di stagioni comparabili e vanno esplicitate le ipotesi su prezzi, aperture e domanda.'};
  if (/\b(?:sotto il minimo|scorta minima|tornare alla soglia|soglia di scorta|soglia minima)\b/u.test(t) && calendar.explicit)
    return {ask:'La soglia attuale non dimostra quella in vigore alla data richiesta. Per calcolare la differenza indicami il minimo di allora.'};
  if (/\bscart\w*\b/u.test(t) && /\b(?:sole materie|solo materie|soli ingredienti|sole confezioni|singolo giorno con il costo)\b/u.test(t))
    return {ask:'Il totale degli scarti non separa in modo verificabile quella quota. Occorre il costo di ciascun episodio.'};
  if (!calendar.explicit && !previous && /\b(?:mese migliore|peggior mese|miglior mese|oltre \d+|superato \d+|giorno ho fatto piu|al giorno di apertura)\b/u.test(t))
    return {ask:needPeriod};
  if (/\b(?:senza|tranne|escludendo|escludi|eccetto|non contare)\b/u.test(t) &&
      /\b(?:prodott\w*|vendit\w*|incass\w*|fatturato|ricav[oi])\b/u.test(t) &&
      !/\b(?:giorni|giornate|giorno|esatti|senza cambiare|senza modificare|senza variare|senza costi|senza (?:contare|considerare) gli utilizzi|senza iva|senza trattarl\w*)\b/u.test(t))
    return {ask:'Non posso verificare questa esclusione sul totale. Indica il gruppo da includere.'};
  const wantsMoney = /\b(?:cost\w*|valgon\w*|valev\w*|euro|risultato|spes\w*|valore|ricav[oi]|percentuale dei ricavi)\b/u.test(t);
  const supplierQuery = /\b(?:ddt|bolle|fattur[ae]|consegne|consegnato|consegnati|acquist\w*|ordini ricevuti)\b/u.test(t);
  const preparation = /\b(?:dose|dosi|ricetta|impasto|resa|preparare)\b/u.test(t);
  const sales = /\b(?:vendit[ae]|vendut\w*|scontrin\w*|incass\w*|fatturato|giorni di apertura|giorni di chiusura)\b/u.test(t);
  const physical = /\b(?:giacenz\w*|scort\w*|rimanenz\w*|saldo|rimast\w*|avevo|c era|c erano|magazzino|disponibil[ei])\b/u.test(t);
  const waste = /\b(?:scart\w*|buttat\w*|invendut\w*)\b/u.test(t);
  const usage = /\b(?:usat\w*|consum\w*|moviment\w*|impiegat\w*)\b/u.test(t);
  const produced = !metrics.includes('margin') && /\b(?:prodott[oaie]|produzione|sfornat\w*|uscit\w*|fatto|fatti|fatte)\b/u.test(t);
  const projected = /\b(?:avrei|avremmo|fosse|avessi|avessimo|riduc\w*|dimezz\w*|ipotizza\w*|sarebb\w*|con quel nuovo prezzo|risparmi\w*|potut\w*)\b/u.test(t);
  const ingredients = named(t, catalog.ingredients);
  // Un nome commerciale può essere una sequenza interna al nome di scheda.
  // Non si sceglie mai fra più risultati solo per somiglianza.
  if (!ingredients.ids.length && !ingredients.ambiguous) {
    const alternatives = catalog.ingredients.filter(i=>{
      const words=plain(i.name).split(' ');
      return words.slice(1).some((word,j)=>word.length>=3 && !/^(?:per|con|alla|della|del|allo|dei|degli|delle)$/u.test(word) &&
        words[j+2] && (' '+t+' ').includes(' '+word+' '+words[j+2]+' '));
    });
    if (alternatives.length===1) ingredients.ids=[alternatives[0].id];
    else if (alternatives.length>1) ingredients.ambiguous=true;
  }
  if ((physical || previous?.pending==='article') && !ingredients.ids.length && !waste && !sales && !usage) {
    const group=catalog.ingredients.filter(i=>{
      const names=plain(i.name).split(' ');
      return names.some((a,k)=>a.length>=4 && !/^(?:base|della|delle|alla|allo|senza|confezione|pezzi|intero|tipo|kg)$/u.test(a) &&
        (!k || previous?.pending==='article') && (' '+t+' ').includes(' '+a+' '));
    });
    const requested=/^(?:solo |soltanto )?(?:i|le|gli) (\w+)\b/u.exec(t)?.[1];
    if (group.length>1 && previous?.pending==='article' && requested && (numberWord(requested)??Number(requested))===group.length && group.length<=8)
      ingredients.ids=group.map(g=>g.id);
    else if (group.length>1 && !calendar.issue && calendar.periods.length===1)
      return {ask:'Quali schede intendi? '+group.slice(0,8).map(i=>i.name).join(' · '),plan:{topic:'stock',metrics:[],pending:'article',periods:calendar.periods}};
  }
  const finished = catalog.recipes.filter(r=>!r.preparation);
  const recipes = named(t, finished);
  // Soggetto comune con varianti coordinate, in ordine di menzione.
  if (sales || /\b(?:prezz\w*|margine|costo|rincaro)\b/u.test(t)) {
    const words=t.split(' ');
    const hits=finished.flatMap(r=>{
      const [head,...tail]=plain(r.name).split(' ');
      const start=words.findIndex(a=>a===head||sameWord(a,head));
      if(start<0 || !tail.length) return [];
      const distinctive=tail.filter(w=>!/^(?:a|al|alla|di|alle|con|per|ai|all|allo)$/u.test(w));
      const pos=words.findIndex((a,k)=>k>start && distinctive.length && distinctive.every((v,n)=>words[k+n]===v));
      return pos<0 || pos-start>12 ? [] : [{r,pos}];
    });
    const coordinated=hits.filter(h=>hits.filter(o=>o.pos===h.pos).length===1).sort((a,b)=>a.pos-b.pos);
    if (coordinated.length>=2 && coordinated.length<=8 && recipes.ids.every(id=>coordinated.some(h=>h.r.id===id))
        && /\b(?:fra|tra|confront\w*|entrambi|due|tre|quale|chi vince)\b/u.test(t))
      recipes.ids=coordinated.map(h=>h.r.id);
  }
  if (sales && !recipes.ambiguous && !recipes.ids.length) {
    // Solo un nome abbreviato riconoscibile in modo univoco. Nessuna correzione automatica del gusto.
    const short = findMentions(tokenize(body), finished);
    const valid = short.mentions.filter(m=>!m.fuzzy && !m.qualifier);
    if (valid.length) recipes.ids=[...new Set(valid.map(m=>m.ref.id))];
    if (short.ambiguous.length || short.mentions.some(m=>m.qualifier)) recipes.ambiguous=true;
  }
  const supplier = supplierQuery || previous?.topic==='purchases' ? named(t,catalog.suppliers,true) : undefined;
  if (!calendar.explicit && !previous && /\b(?:preventivi chiusi|acconti)\b/u.test(t)
      && /\b(?:quanti euro|che percentuale|totale|quanto)\b/u.test(t) && !recipes.ids.length && !ingredients.ids.length)
    return {ask:'Quale periodo di emissione dei preventivi vuoi considerare?'};
  const periods=calendar.periods.length ? calendar.periods : previous?.periods ?? [];
  if (/\b(?:prezz\w*|costa\w*|rincar\w*)\b/u.test(t) && ingredients.ambiguous && !recipes.ids.length)
    return {ask:'Quale articolo intendi? Specifica la variante o il marchio.'};
  const input={body,t,calendar,catalog,previous,periods,recipeIds:[...new Set([...recipes.ids,...named(t,catalog.recipes.filter(r=>r.preparation)).ids])],
    ingredientProductIds:ingredients.ids,supplierId:supplier?.ids[0]};
  if ((!calendar.issue || (calendar.issue===PERIOD_REFERENCE && previous)) && !ingredients.ambiguous && !supplier?.ambiguous) {
    const read=dedicated(input);
    if (read) {
      if ('ask' in read) return read;
      const used=read.periods??periods;
      if (used.length>2 || used.some(p=>!periodSchema.safeParse(p).success)) return {ask:tooWide};
      return {read,limit:read.limit,plan:{topic:read.topic,metrics:read.metrics??[],periods:used,
        recipeIds:read.recipeIds,ingredientProductIds:read.ingredientProductIds}};
    }
  }
  const oldArticle = previous?.pending==='article';
  const resolving = previous?.pending && (calendar.explicit || ingredients.ids.length || recipes.ids.length || supplier?.ids.length);
  if (previous?.pending==='article' && /^\d+\b/u.test(t) && !calendar.explicit) return null;
  const followOnly = previous && (follow.test(t) || resolving || (calendar.explicit && !business.test(t)));
  let topic: QueryPlan['topic'] | undefined;
  if (/\bpreventi?v[oi]\b/u.test(t)) topic='quotes';
  else if (supplierQuery && (!/\bfatturato\b/u.test(t) || /\b(?:acquisti|imponibile fatturato)\b/u.test(t))) topic='purchases';
  else if (previous?.pending==='article' && ingredients.ids.length && !sales && !usage && !waste && !preparation) topic=previous.topic;
  else if ((physical || ingredients.ids.length && calendar.explicit && /(?:^e di|\bal \d{1,2}\b|\balla fine (?:del|di)) /u.test(t)) &&
      !sales && !waste && !usage && !/\b(?:prezz\w*|cost\w*|fatturato)\b/u.test(t)) topic='stock';
  else if ((waste || usage) && !wantsMoney && !recipes.ids.length && !sales) topic='movements';
  else if ((produced || waste) && !preparation && !wantsMoney && (!sales || recipes.ids.length && /\bprodott[oi]\b/u.test(t))
    && !/\b(?:scontrin\w*|giorno di apertura|produzione prevista)\b/u.test(t)) topic='production';
  else if (sales && (recipes.ids.length || recipes.ambiguous || /\b(?:quanti|piu) (?:prodotti|pezzi)|\bprodotto piu venduto\b/u.test(t))) topic='products';
  else if (metrics.some(k=>!salesMetrics.has(k)) && !preparation && !/\b(?:listino|prezzo (?:al|netto)|cost[oa] della ricetta|cost[oi] (?:standard|dirett\w*)|margine unitario)\b/u.test(t)) topic='economy';
  else if (sales || filter && !previous || /\b(?:giornate|giorni) (?:apert\w*|chius\w*)\b/u.test(t)) topic='sales';
  if (followOnly && previous) {
    if (previous.topic==='purchases' && supplier?.ids.length && !sales) topic='purchases';
    if (resolving && (!topic || oldArticle && !business.test(t))) topic=previous.topic;
    if (!topic || (previous.topic==='production' && (waste || hasBackRef) && !recipes.ids.length)
      || (previous.topic==='quotes' && /\b(?:apert\w*|chius\w*)\b/u.test(t))
      || (previous.topic==='movements' && waste && !recipes.ids.length && !wantsMoney)) topic=previous.topic;
  }
  if (hasBackRef && !previous && !calendar.periods.length) return { ask:'A quale richiesta ti riferisci? Ripeti argomento e periodo.' };
  if (!topic) {
    if (!previous && calendar.explicit && follow.test(t))
      return {ask:'Quale dato vuoi consultare per questo periodo?'};
    if (delta && !previous && !calendar.explicit) return {ask:'Quale dato e quali due periodi vuoi confrontare?'};
    return null;
  }
  if (!calendar.explicit && !previous && !delta && !filter && !/\b(?:nei sei mesi|nel semestre)\b/u.test(t)) return null;
  const related = previous && (previous.topic===topic || ['sales','economy'].includes(topic) && ['sales','economy'].includes(previous.topic)) ? previous : undefined;
  const plan:QueryPlan = {topic, metrics:[], periods:calendar.periods};
  if (topic==='economy' || topic==='sales') {
    plan.metrics = metrics.length ? metrics : related?.metrics.length ? related.metrics : ['gross','receipts'];
    plan.filter = filter ?? related?.filter;
    if (top) {
      const count = top[1] ? numberWord(top[1]) ?? Number(top[1]) : 1;
      if (!(count >= 1 && count <= 10)) return {ask:'Quanti giorni devo considerare? Scegli un numero fra uno e dieci.'};
      plan.ranking = {count,exclude:removeDays};
    } else if (removeDays) {
      if (!related?.ranking) return {ask:'Quali giornate vuoi escludere dal periodo?'};
      plan.ranking = {...related.ranking,exclude:true};
    } else if (related?.ranking && !metrics.length) plan.ranking=related.ranking;
    if (plan.ranking && plan.metrics.some(k=>!salesMetrics.has(k)))
      return {ask:'Posso ordinare le giornate per incasso lordo. Vuoi usare questo criterio?'};

    if (plan.metrics.some(k=>!salesMetrics.has(k))) plan.topic='economy';
  }
  // Un nuovo nome non risolto non può ereditare l'articolo o il fornitore della risposta precedente.
  const replacesArticle = /^(?:e |invece )(?:di |del |della |per |il |la |lo |i |gli |le |l )(?!quel|stess|sempre|solo|giorn|mese|anno|settimana|trimestre|semestre|fine settimana|weekend|ferial|sabato|domenica|\d)/u.test(t)
    && !hasBackRef && !delta && !business.test(t) && !waste && !usage;
  if (topic==='stock' || topic==='movements') {
    plan.ingredientProductIds = ingredients.ids.length ? ingredients.ids : replacesArticle ? undefined : related?.ingredientProductIds;
    if (topic==='movements') plan.kind = waste ? 'waste' : usage && !/moviment/u.test(t) ? 'usage' : related?.kind ?? 'all';
  }
  if (topic==='products' || topic==='production') plan.recipeIds = recipes.ids.length ? recipes.ids : replacesArticle ? undefined : related?.recipeIds;
  if (topic==='quotes' && /\b(?:apert\w*|in sospeso)\b/u.test(t) && /\bal(?:la)? (?:fine |\d)/u.test(t) && !related)
    return {ask:'Lo stato attuale delle offerte non dimostra quali fossero aperte a quella data. La data di emissione non è la data del saldo e il valore di una proposta non prova un incasso.'};
  if (topic==='quotes' && /\b(?:rimast\w*|apert\w*|ancora|in sospeso)\b.*\bal(?:la)? \d/u.test(t) &&
      plan.periods.length===1 && plan.periods[0].from===plan.periods[0].to) {
    const range=related?.periods[0];
    if (!range || range.from>plan.periods[0].to) return {ask:'Da quale data devo contare le offerte emesse? Posso verificarne lo stato attuale.'};
    plan.periods=[{from:range.from,to:plan.periods[0].to}];
  }
  if (topic==='quotes' && recipes.ids.length) plan.recipeIds=recipes.ids;
  else if (topic==='quotes' && related?.recipeIds && hasBackRef) plan.recipeIds=related.recipeIds;
  if (topic==='quotes' && !recipes.ids.length && /\b(?:per (?:le|i|gli) |tort[ae] |del prodotto |per il prodotto )/u.test(t) && !/per (?:le|i|gli) (?:preventivi|offerte|stati|mesi|giorni)/u.test(t))
    return {ask:needArticle};
  if (topic==='quotes') plan.closedOnly = /\b(?:chiusi|chiuse|tolgo gli aperti|senza (?:gli )?aperti)\b/u.test(t) || related?.closedOnly;
  if (topic==='purchases') {
    const bills = /\b(?:fattur[ae]|imponibile fatturato)\b/u.test(t);
    const deliveries = /\b(?:ddt|bolle|consegne|consegna)\b/u.test(t);
    plan.basis = bills ? deliveries ? 'both':'invoice' : deliveries ? 'delivery' : related?.basis ?? 'delivery';
    plan.supplierId = supplier?.ids[0] ?? (replacesArticle ? undefined : related?.supplierId);
    if ((replacesArticle && !/^(?:e |invece )(?:le |i )?(?:fatture(?: di acquisto)?|ddt|consegne)$/u.test(t) && !plan.supplierId) || supplier?.ambiguous || (supplier?.ids.length ?? 0)>1 || (!supplier?.ids.length && (/\b(?:fornitore|ditta|azienda) \w+/u.test(t)
        || /^(?:e )?per (?!il |lo |i |gli |le |la |data |mese |giorno |ogni |ciascun|quanto |quale |quest|tutt|consegna |fattur|imponibile |\d)\p{L}+/u.test(t)
        || /\b(?:acquist\w*|fatture|ddt|consegne) (?:da|di|della) (?!ieri|oggi|quest|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|tutt|acquisto|vendita|trasporto|\d)\p{L}/u.test(t))))
      return {ask:'Per quale fornitore? Scrivi la denominazione completa.',plan:{...plan,pending:'supplier'}};
    if (/\b(?:debito|pagare|saldare|scad\w*|residuo|pagat\w*)\b/u.test(t))
      return {ask:'Posso verificare i documenti emessi. Le sole scadenze non dimostrano quali fatture sono state pagate.'};
    if (/\b(?:competenza|importazione|caricamento|inserimento)\b/u.test(t))
      return {ask:'Posso sommare gli imponibili per consegna dei DDT o per data delle fatture. Importazione e competenza economica sono date distinte. Quale base vuoi usare?'};
  }
  const ask = (pending:NonNullable<QueryPlan['pending']>, message:string):PlanResult => ({ask:message,plan:{...plan,pending}});
  if (calendar.issue && !(calendar.issue===PERIOD_REFERENCE && related)) return ask('period',calendar.issue);
  if (!plan.periods.length && related) plan.periods=related.periods;
  if (!plan.periods.length) return ask('period',needPeriod);
  if (plan.periods.length===2 && /\brispetto (?:a|al|alla|ad)\b/u.test(t))
    plan.periods=[plan.periods[1],plan.periods[0]];
  if (plan.periods.some(p=>!periodSchema.safeParse(p).success) || plan.periods.length>2) return {ask:tooWide};
  const prior = related?.periods[0];
  const changed = prior && (prior.from!==plan.periods[0].from || prior.to!==plan.periods[0].to);
  if (related?.pending==='comparison' && prior && changed) plan.periods=[prior,plan.periods[0]];
  if (delta && plan.periods.length===1 && (topic==='economy'||topic==='sales')) {
    if (prior && changed) plan.periods=[prior,plan.periods[0]];
    else if (memory?.prior && related) plan.periods=[memory.prior,plan.periods[0]];
    else if (!calendar.explicit || hasBackRef) return ask('comparison','Qual è il secondo periodo per il confronto?');
  }
  if (projected && !['products','sales','economy','quotes'].includes(topic))
    return {ask:'La domanda contiene un’ipotesi. Per quale dato registrato vuoi un confronto?'};
  if (projected && topic==='economy' && !plan.metrics.includes('result')) plan.metrics.push('result');
  if ((topic==='stock' || topic==='movements') && (ingredients.ambiguous || !plan.ingredientProductIds?.length ||
    plan.ingredientProductIds.length > (topic==='stock'?8:5))) return ask('article', needArticle);
  if ((topic==='production' || topic==='products') && (recipes.ambiguous || (!plan.recipeIds?.length && !/\b(?:giorn\w* (?:abbiamo |ho )?prodott\w*|prodott\w* piu vendut\w*|piu vendut\w*|classifica)\b/u.test(t))))
    return ask('article',needArticle);
  if (topic==='products' && filter) return {ask:'Per prodotto posso leggere le quantità di un periodo continuo. Quale intervallo vuoi usare?'};
  if (topic==='stock' && /\b(?:minim\w*|soglia|prezz\w*|valore|valevano|lott\w*)\b/u.test(t))
    return {ask:'Posso ricostruire la quantità alla data. Per soglie o valorizzazione storica dei lotti mancano dati verificabili in questa lettura.'};
  let limit: string | undefined;
  if (topic==='economy' && /\b(?:prelev\w*|preliev\w*|liquidita|disponibilita di cassa)\b/u.test(t))
    limit='Il risultato economico non dimostra la disponibilità di cassa e non autorizza prelievi.';
  if (topic==='movements' && waste && (usage || produced))
    limit='Ho verificato gli scarti. Quantità prodotte, impieghi e saldo richiedono letture distinte.';
  if (topic==='purchases' && /\b(?:graduatoria|primi|raggrupp\w*|listin\w*|kg|prezz\w*|spesso|piu soldi)\b/u.test(t))
    limit='Riporto i totali documentali. Non ho calcolato il dettaglio per articolo, collegamento o graduatoria.';
  if ((topic==='sales'||topic==='economy') && /\b(?:scont[oaie]|scontat\w*|carta|contanti|buoni|cliente|clienti|ora di punta|piu scontrini|migliore|classifica|quale mese|sopra|superano|dettagli\w*)\b/u.test(t))
    limit='Questi sono i totali del periodo. Il dettaglio o filtro aggiuntivo richiesto non è disponibile in questo riepilogo.';
  if (projected && topic!=='quotes') limit='Ho riportato i valori registrati del periodo. Non ho applicato le variazioni ipotizzate.';
  return { plan, prior:plan.periods.length===1 && changed ? prior : undefined, limit };
}

export function callsFor(p:QueryPlan,today?:string) {
  const [first, compare] = p.periods;
  const call = (actionId:string, payload:Record<string,unknown>)=>({actionId,payload});
  if (p.topic==='economy'||p.topic==='sales') return [call(p.topic==='economy'?'analytics.telegram_report':'analytics.telegram_sales',
    {...first, compare, metrics:p.metrics, filter:p.filter, ranking:p.ranking})];
  if (p.topic==='stock' && (compare || first.from!==first.to)) {
    const dates = [first.to,compare?.to ?? first.from].sort();
    return [call('analytics.telegram_stock_delta',{from:dates[0],to:dates[1],ingredientProductIds:p.ingredientProductIds})];
  }
  return p.periods.map(range=>{
    const label=range.from===range.to ? range.to : range.from+' – '+range.to;
    switch(p.topic) {
      case 'stock': return call('inventory.stock',{asOf:range.to===today ? undefined : range.to,ingredientProductIds:p.ingredientProductIds});
      case 'movements':return call('inventory.movements',{...range,label,kind:p.kind,ingredientProductIds:p.ingredientProductIds});
      case 'products':return call('sales.top_products',{...range,label,recipeIds:p.recipeIds});
      case 'production':return call('analytics.telegram_production',{...range,recipeIds:p.recipeIds});
      case 'quotes':return call('analytics.telegram_quotes',{...range,closedOnly:p.closedOnly,recipeIds:p.recipeIds});
      case 'purchases':return call('purchases.history',{...range,basis:p.basis,supplierId:p.supplierId});
      default: throw new Error('Tipo di lettura non supportato');
    }
  });
}

// Anche il percorso ordinario deve dimostrare di rispettare l'intervallo specificato.
export function respectsPeriod(actionId:string, payload:Record<string,unknown>, calendar: QueryPeriod, today:string) {
  if (!calendar.explicit) return true;
  if (calendar.issue || calendar.periods.length!==1) return false;
  const [p]=calendar.periods;
  if (payload.from!==undefined || payload.to!==undefined) return payload.from===p.from && payload.to===p.to;
  if (p.from!==p.to) return false;
  const day = payload.asOf ?? payload.day ?? payload.date ?? payload.targetDay ?? payload.planDay ?? payload.pickupDate;
  if (day!==undefined) return day===p.from;
  return p.from===today && !actionId.startsWith('purchases.');
}
