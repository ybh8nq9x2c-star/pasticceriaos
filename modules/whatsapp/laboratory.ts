// Le consultazioni passano dal registro. Una preparazione si carica solo con nome, dosi e resa effettiva.
// Nome e quantità non vengono mai ripresi da una consultazione per avviare un carico.
import type { Clause, InterpretContext, Outcome } from './interpret';
import { buildFrame, type Frame, type RecipeRef } from './frames';
import { guideReply } from './guide';
import { fold, type Quantity } from './language';

const ALLERGENS = 'production.allergens';
const BASES = 'production.preparations';
type Preparation = Extract<Frame, { kind: 'preparation' }>;
const read = (actionId: string, payload: Record<string, unknown> = {}): Outcome => ({ type: 'read', draft: { actionId, payload } });
const explain = (said: string): Outcome => ({ type: 'unknown', explained: true, said });
const ask = (said: string, actionId: string, payload = {}): Outcome =>
  ({ type: 'unknown', explained: true, said, topic: { actionId, payload } });
const ALLERGY = /\b(?:allerg\w*|tracc[ei]|contiene|contengono|puo contenere|intolleran\w*|celiac\w*)\b/u;
const LABEL = /\betichett[ae]\b/u;
const BASE = /\b(?:semilavorat[oi]|semi lavorat[oi]|bas[ei])\b/u;
const CHANGE = /\b(?:impost\w*|configur\w*|abilit\w*|trasform\w*|modific\w*|cambi\w*|aggiorn\w*|salv\w*|aggiungi|togli|rimuovi|elimina|crea|conferma)\b/u;
const MADE = /\b(?:(?:ho|abbiamo) (?:appena |gia )?(?:fatt[oaie]|preparat[oaie]|prodott[oaie]|ottenut[oaie]|sfornat[oaie])|registra(?:mi)?|carica(?:mi)?|segnami|segna|preparat[oaie]|ottenut[oaie])\b/u;
const STOCK = /\b(?:quant[oaie]|disponibil\w*|pront[ei]|rimast\w*|rimane|resta|restano|avanz\w*|giacenz\w*|scort\w*|frigo|lott[oi]|scad\w*|ho ancora|abbiamo ancora)\b/u;
const OTHER = /\b(?:ordin\w*|arrivat\w*|consegn\w*|ricev\w*|compr\w*|spreco|scart\w*|contat\w*|butt\w*|rettific\w*|inventario|vend\w*|prenot\w*|ritir\w*|simul\w*|costo|costano|margine|prezzo|usato|consumat\w*)\b/u;
const LOT = /^(?:SL-\d{8}-[A-F0-9]{8}|L-\d{8}-[A-F0-9]{8}-[A-F0-9]{4})$/iu;
const LAB_IDS = new Set([ALLERGENS, BASES, 'production.make_preparation']);

// I codici devono passare intatti anche quando Telegram usa la riformulazione con un modello.
export function laboratoryTurn(outcomes: Outcome[]) {
  return outcomes.some(o => {
    if (o.type === 'read' || o.type === 'write') return LAB_IDS.has(o.draft.actionId);
    if (o.type === 'ask') return o.pending.frame.kind === 'preparation';
    if (o.type === 'choice') return o.options.some(x => x.frame.kind === 'preparation');
    if (o.type === 'unknown') return o.said === example || (o.topic && LAB_IDS.has(o.topic.actionId)) ||
      o.said === guideReply('site.allergens') || o.said === guideReply('site.preparations');
    return false;
  });
}

/** Una correzione esplicita vale solo se identifica un singolo nome
 * esatto. Non si scarta mai un codice lotto per consultare la ricetta. */
export function correctedAllergy(raw: string, ctx: InterpretContext): Outcome | null {
  const text = fold(raw);
  if (!ALLERGY.test(text) || CHANGE.test(text) || LABEL.test(text)) return null;
  const correction = /\b(?:per sbaglio|per errore|intendo|anzi|mi correggo|volevo dire)\b/u.exec(text);
  const excluded = /[,;]\s*non (?:quella |dell[ao] |del |la |il )/u.exec(text);
  const prefix = /^non .+?[,;]\s*(?:chiedo|intendo)\b/u.exec(text);
  if (!correction && !excluded && !prefix) return null;
  const clarify = () => ask('Per quale prodotto devo controllare gli allergeni? Scrivi il nome completo o il codice del lotto.', ALLERGENS);
  if (/\b(?:lott[oi]|oggi|ieri|stamattina|(?:sl|l)-\d)|\[/u.test(text)) return clarify();
  const target = excluded ? text.slice(0, excluded.index)
    : prefix ? text.slice(prefix[0].length)
      : text.slice(correction!.index + correction![0].length);
  const words = target.replace(/[^\p{L}\d]+/gu, ' ').trim();
  if (/\b(?:oppure|o|non|tranne|senza|con|altro|altra)\b/u.test(words)) return clarify();
  const requested = words.replace(/\s+che allergeni ha$/u, '').replace(/^(?:(?:voglio|gli|che|quali|sono|allergen[ei]|della|dell|del|delle|di|la|il|ha|quella|nella|ricetta|per)\s+)+/u, '');
  const matches = ctx.catalog.recipes.filter(r => {
    const name = fold(r.name).replace(/[^\p{L}\d]+/gu, ' ').trim();
    if (!name) return false;
    if (requested === name) return true;
    // «Crema al limone per sbaglio ... della catalana» riprende «crema».
    const [noun, ...rest] = name.split(' ');
    return rest.length > 0 && text.split(/\s+/u).includes(noun) && requested === rest.join(' ');
  });
  if (matches.length !== 1 || ctx.catalog.ingredients.some(i => fold(i.name) === requested)) return clarify();
  return read(ALLERGENS, { recipeId: matches[0].id });
}

function subjects(c: Clause, ctx: InterpretContext) {
  const bases = ctx.catalog.recipes.filter(r => r.preparation);
  const byProduct = new Map(bases.map(b => [b.preparation!.productId, b]));
  const recipes = new Map(c.recipes.map(m => [m.ref.id, m.ref]));
  // Tutti i prodotti interni nascono come «Base · …». La parola «base» da sola
  // non identifica nessuno di loro, neppure se ne esiste uno soltanto.
  const generic = (m: { start: number; end: number }) =>
    m.end === m.start + 1 && /^bas[ei]$/u.test(c.tokens[m.start].norm);
  const ingredientDoubts = c.ingredientDoubts.filter(m =>
    !generic(m) || !m.candidates.every(x => byProduct.has(x.id)));
  const raw = c.ingredients.filter(m => !byProduct.has(m.ref.id));
  for (const mention of c.ingredients) {
    const base = byProduct.get(mention.ref.id);
    if (base && (mention.full || !generic(mention))) recipes.set(base.id, base);
  }
  return { bases, recipes: [...recipes.values()], raw, ingredientDoubts };
}

function allergyQuery(c: Clause, ctx: InterpretContext, follow: boolean, last?: RecipeRef | null, ingredientIds?: string[]): Outcome | null {
  const t = c.text;
  const previous = ctx.previous?.actionId === ALLERGENS ? ctx.previous.payload : null;
  const codes = c.tokens.filter(x => x.kind === 'code');
  const code = codes.find(x => LOT.test(x.raw));
  const explicit = ALLERGY.test(t) || LABEL.test(t) || /\b(?:scheda del fornitore|dichiarazione del fornitore)\b/u.test(t)
    || (c.question && /\b(?:senza (?:glutine|latte|uova|lattosio|noci|frutta a guscio)|c e (?:del |dell |il |la )?(?:latte|glutine|uova|frutta a guscio))\b/u.test(t));
  const recent = follow && !!previous;
  if (!explicit && !recent && !(code && !OTHER.test(t) && !MADE.test(t))) return null;
  if (CHANGE.test(t) && !LABEL.test(t)) return explain(guideReply('site.allergens')!);
  const { recipes, raw, ingredientDoubts } = subjects(c, ctx);
  const label = LABEL.test(t) || ((recent || !!code) && previous?.label === true);
  const today = /\b(?:oggi|odiern[oi]|al banco|a banco|stamattina)\b/u.test(t) || (recent && previous?.today === true);
  const filter = { ...(label ? { label: true } : {}), ...(today ? { today: true } : {}) };
  const doubts = [...c.recipeDoubts, ...ingredientDoubts];
  if (doubts.length || recipes.length > 1 || c.hasHole) {
    const candidates = doubts[0]?.candidates ?? recipes;
    return ask('Quale prodotto intendi? ' + candidates.slice(0, 4).map(r => r.name).join(' · ') + '. Puoi anche scrivere il codice del lotto.', ALLERGENS, filter);
  }
  const recipe = recipes.at(0);
  const identity = recipe ? { recipeId: recipe.id } : {};
  const needCode = () => ask('Scrivimi il codice completo del lotto sul vassoio (L-…) o sulla base (SL-…).',
    ALLERGENS, { ...identity, ...filter });
  if (code && codes.length === 1) {
    const awaitingCode = previous && ctx.previous?.asked && !recipe;
    const constraint = awaitingCode && typeof previous.recipeId === 'string' ? { recipeId: previous.recipeId } : identity;
    return read(ALLERGENS, { lot: code.raw.toUpperCase(), ...constraint, ...filter,
      ...(awaitingCode && previous.today === true ? { today: true } : {}) });
  }
  if (codes.length || /\b(?:questo lotto|quel lotto|lotto numero)\b/u.test(t) || c.dates.some(d => d.iso !== ctx.today)) return needCode();
  // «La brioche contiene latte?» riguarda la brioche, non la scheda del latte.
  const ingredientOnly = /\b(?:ingrediente|scheda del fornitore|dichiarazione del fornitore)\b/u.test(t);
  const exactPair = recipe && raw.some(m => c.recipes.some(r => r.start === m.start && r.ref.id === recipe.id));
  if (exactPair && !ingredientOnly && !/\bricetta\b/u.test(t)) return ask('Intendi la ricetta o l’ingrediente? Specifica quale insieme al nome.', ALLERGENS, filter);
  if (recipe && !ingredientOnly) return read(ALLERGENS, { recipeId: recipe.id, ...filter, ...(/\blott[oi]\b/u.test(t) && { label: true }) });
  // Dopo la scheda di un lotto «e le tracce di latte?» chiede ancora quel lotto.
  // Non si restringono i risultati all’allergene nominato, né si certifica l’assenza degli altri.
  const riskFollow = /^(?:e )?(?:(?:le |ha |puo contenere |delle |possibili |ci sono )*tracce di |contiene |contengono )/u.test(t);
  const short = /^(?:e |gli |le |l |mi |mostrami |stampa |stampami |che |quali |possibili |puo |contenere |ci sono |ha |sono |delle |del |i |di |della |la |anche |sua )*(?:allergen[ei]|tracce|etichett[ae])(?: di oggi)?$/u.test(t);
  // Una domanda successiva sullo stesso oggetto conserva TUTTI i vincoli. Se la prima
  // verifica ha rifiutato il lotto di un’altra ricetta, il secondo controllo deve fare altrettanto.
  const same = (!raw.length && short) || riskFollow;
  if (same && previous && !ctx.previous?.asked && !today && !previous.ingredientProductId) {
    return read(ALLERGENS, { ...previous, ...filter });
  }
  if (same && last && !today && !ctx.previous?.asked) return read(ALLERGENS, { recipeId: last.id, ...filter });
  if (riskFollow && ingredientIds?.length === 1 && !today && !label) {
    return read(ALLERGENS, { ingredientProductId: ingredientIds[0] });
  }
  const ingredientId = raw.length === 1 ? raw[0].ref.id
    : short && raw.length === 0 && ingredientIds?.length === 1 ? ingredientIds[0] : null;
  if (ingredientId && !label && !today && !/\b(?:lott[oi]|contiene|tracce di|contengono|senza|allergi[ae]|allergic\w*|intolleran\w*)\b/u.test(t)) {
    return read(ALLERGENS, { ingredientProductId: ingredientId });
  }
  if (/\blotto\b/u.test(t)) return needCode();
  if ((today || label) && !raw.length && !c.strangers.length && c.tokens.every(x => x.kind === 'punct' || /^(?:mostra\w*|dammi|vedi|voglio|stampa\w*|cerca|le|gli|del|delle|dei|il|per|a|al|da|i|in|l|di|e|oggi|allergen[ei]|etichett[ae]|lott[oi]|prodotti|banco|produzione|laboratorio|recenti|stamattina|disponibili|tutte|tutti|quali|sono)$/u.test(x.norm))) {
    return read(ALLERGENS, filter);
  }
  return ask('Scrivimi il nome della ricetta, dell’ingrediente o il codice completo del lotto. Per un’allergia verifica sempre la scheda del lotto con il laboratorio.', ALLERGENS, filter);
}

function quantities(values: Quantity[], pending?: string, defaultUnit?: RecipeRef['preparation']) {
  const result: Partial<Pick<Preparation, 'doses' | 'actual' | 'unit'>> = {};
  for (const q of values) {
    if (!q.amount || q.unitHole) return null;
    if (q.unit?.kind === 'batch' || (!q.unit && pending === 'base_doses')) {
      if (result.doses || q.amount !== Number(q.amount.toFixed(4)) || q.amount > 100000) return null;
      result.doses = q.amount;
    } else {
      const unit = q.unit?.unit ?? (!q.unit && pending === 'base_actual' ? defaultUnit?.unit : null);
      if (result.actual || !unit || !['kg', 'g', 'l', 'ml', 'pz'].includes(unit)) return null;
      result.actual = q.amount;
      result.unit = unit;
    }
  }
  return result;
}

const example = 'Indica le dosi e il totale ottenuto per una sola base. Ad esempio «Ho preparato 2 dosi di crema, ottenuti 8 kg».';
export function laboratoryIntent(c: Clause, ctx: InterpretContext, follow: boolean, last: RecipeRef | null, ingredientIds: string[]): Outcome | null {
  const t = c.text;
  const allergens = allergyQuery(c, ctx, follow, last, ingredientIds);
  if (allergens) return allergens;
  const { recipes, bases, raw, ingredientDoubts } = subjects(c, ctx);
  const named = recipes.filter(r => r.preparation);
  const specific = BASE.test(t);
  if (specific && CHANGE.test(t) && !/\bpiano\b/u.test(t)) return explain(guideReply('site.preparations')!);
  const again = follow && ctx.previous?.actionId === BASES;
  const doubts = c.recipeDoubts.flatMap(m => m.candidates.filter(r => r.preparation));
  const measured = c.quantities.some(q => q.unit?.unit && ['g', 'kg', 'l', 'ml'].includes(q.unit.unit));
  const made = MADE.test(t) && !c.question && !/\b(?:devo|devi|dobbiamo|posso|vorrei|se|non|da fare|domani|al banco|a banco|per il banco|vendita|piano)\b/u.test(t);
  if (last?.preparation && /^e quant[oaie] (?:me )?ne (?:ho|abbiamo|resta|rimane)$/u.test(t)) return read(BASES, { recipeId: last.id });
  if (!specific && !named.length && !doubts.length && !again && !(made && measured && recipes.length)) return null;
  if (OTHER.test(t)) return null;
  if (named.length && /\b(?:copertur\w*|fabbisogno|simul\w*|basta|bastano)\b/u.test(t)) return null;
  if (specific && /\b(?:piano|mancano|manca|servono|da preparare|devo preparare|devo fare)\b/u.test(t)) {
    return read('production.requirements', { date: c.dates[0]?.iso ?? ctx.defaultDay ?? ctx.today });
  }
  if (made && (specific || measured || !/\b(?:sfornat\w*|pezzi|pz)\b/u.test(t))) {
    if (c.dates.some(d => d.iso !== ctx.today)) return explain('Il carico del semilavorato si registra nel giorno di produzione.');
    const perDose = c.quantities.some(q => q.unit?.kind === 'stock' && c.tokens[q.start - 1]?.norm === 'da');
    if (perDose || c.hasHole || c.strangers.length || raw.length || recipes.length > 1 || c.tokens.some(x => x.negative) ||
      /\b(?:circa|oppure|per (?:ogni |ciascuna )?dose|a dose|ciascun\w*|l una)\b/u.test(t)) return explain(example);
    const amounts = quantities(c.quantities);
    if (!amounts) return explain(example);
    if (!bases.length || (recipes.length && !named.length)) return explain(guideReply('site.preparations')!);
    const make = (recipeId: string | null): Preparation => ({ kind: 'preparation', recipeId, doses: null, actual: null, unit: null, ...amounts });
    if (doubts.length > 1 && !recipes.length) return {
      type: 'choice', question: 'Quale semilavorato hai preparato?', notes: [],
      options: doubts.slice(0, 3).map(r => ({ label: r.name.slice(0, 20), frame: make(r.id) })),
    };
    if (c.recipeDoubts.length || ingredientDoubts.length) return explain(example);
    return buildFrame(make(named[0]?.id ?? null), ctx.catalog);
  }
  if (again || (specific && !/\b(?:facciamo|produciamo|simula|posso|prepariamo|pianifica)\b/u.test(t)) ||
      (STOCK.test(t) && !/\b(?:posso|possiamo|basta|bastano|devo|deve|servono|fare|produrre|preparare|piano)\b/u.test(t))) {
    if (doubts.length || named.length > 1 || ingredientDoubts.length) return ask('Di quale semilavorato vuoi sapere la disponibilità? Scrivimi il nome completo.', BASES);
    const target = named[0];
    return read(BASES, target ? { recipeId: target.id } : {});
  }
  return null;
}

// Una risposta breve può completare solo la domanda aperta. Altre operazioni passano al normale interprete.
export function preparationReply(frame: Preparation, c: Clause, ctx: InterpretContext, field: string): Outcome | null {
  const { recipes, raw, ingredientDoubts } = subjects(c, ctx);
  if (c.question || c.dates.length || c.strangers.length || c.recipeDoubts.length || ingredientDoubts.length ||
      c.hasHole || c.tokens.some(x => x.negative) || OTHER.test(c.text) || /\b(?:non|forse|senza|se|annulla|per dose|circa)\b/u.test(c.text)) return null;
  if (raw.length || recipes.length > 1 || (recipes.length && frame.recipeId && recipes[0].id !== frame.recipeId)) return null;
  const recipe = ctx.catalog.recipes.find(r => r.id === (frame.recipeId ?? recipes[0]?.id));
  if (!recipe?.preparation || (field !== 'base_recipe' && !c.quantities.length)) return null;
  const covered = [...c.quantities, ...c.recipes, ...c.ingredients];
  if (c.tokens.some((x, i) => x.kind !== 'punct' && !covered.some(m => i >= m.start && i < m.end)
    && !/^(?:di|del|della|il|la|le|in|e|ne|sono|ho|ottenut[oaie]|totale|fatto|preparato|rettifica|anzi|erano)$/u.test(x.norm))) return null;
  const changes = quantities(c.quantities, field, recipe.preparation);
  if (!changes || (field === 'base_actual' && !changes.actual) || (field === 'base_doses' && !changes.doses)) return null;
  return buildFrame({ ...frame, recipeId: recipe.id, ...changes }, ctx.catalog);
}
