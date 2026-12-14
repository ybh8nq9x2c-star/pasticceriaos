import { buildFrame, type Built, type Frame, type Pending } from './frames';
import type { Clause, InterpretContext, Outcome } from './interpret';
import { fold, numberWord, ofDate, words } from './language';

const product = /\b(?:prodott[oi]|ricett[ae]|referenz[ae]|tipi di dolci)\b/u;
const stock = /\b(?:scorte|magazzino|ingredienti|quello che (?:ho|abbiamo)|disponibil[ei])\b/u;
const create = /\b(?:crea(?:mi)?|fammi|fai|prepara(?:mi)?|proponi(?:mi)?|suggerisci(?:mi)?|scegli(?:mi)?|organizza(?:mi)?|imposta(?:mi)?|pianifica(?:mi)?|compila(?:mi)?|genera(?:mi)?|mi (?:prepari|crei|proponi)|(?:vorrei|voglio|puoi|potresti|dobbiamo) (?:creare|preparare|fare|proporre))\b/u;

function guide(date: string, ctx: InterpretContext, field: 'plan_start' | 'plan_count' | 'plan_manual'): Built {
  const day = ofDate(date, ctx.today);
  const example = ctx.catalog.recipes.find(recipe => !recipe.preparation)?.name;
  const question = field === 'plan_start' ? `Come vuoi preparare il piano ${day}? Posso scegliere dalle scorte oppure puoi indicarmi i prodotti e le dosi.`
    : field === 'plan_count' ? `Quanti prodotti diversi vuoi nel piano ${day}? Scrivi un numero da 1 a 40. Provo una dose per ricetta.`
    : `Quali prodotti vuoi nel piano ${day}? ${example ? `Scrivi ad esempio «2 dosi di ${example}».` : 'Aggiungi prima una ricetta al ricettario.'}`;
  const options = field === 'plan_start'
    ? [{ label: 'Scegli dalle scorte', value: 'scorte' }, { label: 'Li indico io', value: 'manuale' }]
    : field === 'plan_count' ? ['2', '3', '4'].map(value => ({ label: `${value} prodotti`, value })) : undefined;
  return { type: 'ask', question, notes: [],
    pending: { field, frame: { kind: 'plan', date, items: [] }, options } };
}

function selection(date: string, token: string | undefined, ctx: InterpretContext): Built {
  const n = token && /^\d+$/u.test(token) ? Number(token) : numberWord(token ?? '');
  if (!n || !Number.isInteger(n) || n > 40 || n < 1) return guide(date, ctx, 'plan_count');
  return buildFrame({ kind: 'plan', date, stockCount: n, items: [] }, ctx.catalog, []);
}

/** Un numero di prodotti diversi non indica né dosi né pezzi di una ricetta. */
export function planRequest(clause: Clause, date: string, ctx: InterpretContext): Built | null {
  if (clause.recipes.length || clause.recipeDoubts.length || clause.ingredients.length || clause.ingredientDoubts.length ||
      clause.suppliers.length || clause.hasHole || clause.dates.length > 1 || clause.dates.some(d => d.past)) return null;
  const t = words(clause.tokens.filter((_, i) => !clause.dates.some(d => i >= d.start && i < d.end)))
    .replace(/\bche (?:posso|possiamo|riesco a|riusciamo a) (?:fare|produrre|preparare)\b/u, 'disponibili');
  if (!create.test(t) || /\b(?:se|non|mai|senza|vedere|leggere|mostra\w*|dimmi|controll\w*|esiste|come|quanto|cosa|quali|posso|possiamo|potrei|potremmo|riusciamo|riesco|devo|simula\w*|settimana\w*|ordine|ritiro|fattura|gia|annulla\w*|copia\w*)\b/u.test(t)) return null;
  const plan = /\bpiano\b/u.test(t);
  if (!plan && !(stock.test(t) && product.test(t))) return null;
  if (product.test(t)) {
    const count = t.match(/\b(\d+|[a-z]+) (?:divers[ie] )?(?:prodott[oi]|ricett[ae]|referenz[ae]|tipi di dolci)\b/u)?.[1];
    if (clause.quantities.length > 1 || clause.tokens.some(x => x.negative) || /\d[.,]\d/u.test(clause.said)) return guide(date, ctx, 'plan_count');
    return selection(date, count, ctx);
  }
  if (clause.quantities.length || /\b(?:dos[ei]|pezzi|pz|in piu)\b/u.test(t)) return null;
  return guide(date, ctx, stock.test(t) ? 'plan_count' : 'plan_start');
}

export function stockRecovery(frame: Extract<Frame, { kind: 'plan' }>, reason: string): Extract<Built, { type: 'ask' }> {
  const options = [{ label: 'Ricalcola', value: 'ricalcola' }, { label: 'Li indico io', value: 'manuale' }];
  return { type: 'ask', notes: [], pending: { field: 'plan_retry', frame, options },
    question: `${reason}\nPuoi indicarmi i prodotti, scegliere un altro numero o ricalcolare dopo aver aggiornato le scorte.` };
}

export function planReply(pending: Pending, reply: string, ctx: InterpretContext,
  interpret: (body: string, ctx: InterpretContext) => Outcome[]): Outcome | null {
  if (pending.frame.kind !== 'plan' || !['plan_start', 'plan_count', 'plan_manual', 'plan_retry'].includes(pending.field)) return null;
  const date = pending.frame.date;
  const t = fold(reply).trim().replace(/[.!]+$/u, '');
  if (pending.field === 'plan_retry' && /^(?:ricalcola|riprova)$/u.test(t)) {
    if (pending.frame.items.some(i => !ctx.catalog.recipes.some(r => r.id === i.recipeId))) return guide(date, ctx, 'plan_start');
    return buildFrame(pending.frame, ctx.catalog, []);
  }
  if (/^(?:scegli dalle scorte|scorte|scegli tu|fai tu|dal magazzino|usa le scorte)$/u.test(t)) return guide(date, ctx, 'plan_count');
  if (/^(?:manuale|li indico io|scelgo io|ti dico io)$/u.test(t)) return guide(date, ctx, 'plan_manual');
  const n = t.match(/^(?:(?:fai|fammi|scegli|ne voglio) )?(\d+|[a-z]+)(?: (?:prodott[oi]|ricett[ae]))?$/u)?.[1];
  if (n && (/^\d+$/u.test(n) || numberWord(n) !== null)) return selection(date, n, ctx);
  // Solo un elenco breve può ereditare il piano. Domande e operazioni autonome
  // passano all'interprete con il loro giorno e senza il prefisso.
  if (!/^(?:\d|[a-z]+ dos[ei]\b)/u.test(t) || /[?\n]|\b(?:vendut\w*|sfornat\w*|arrivat\w*|banco|ritiro|ordine|piano|non|se)\b/u.test(t)) return null;
  const result = interpret(`Metti nel piano ${reply}`, { ...ctx, defaultDay: date });
  if (result.length !== 1) return null;
  const [o] = result;
  return (o.type === 'write' && o.frame.kind === 'plan') || (o.type === 'ask' && o.pending.frame.kind === 'plan') ||
    (o.type === 'choice' && o.options.every(opt => opt.frame.kind === 'plan')) ? o : null;
}
