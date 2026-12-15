// Letture e operazioni di banco in cui una parafrasi può perdere un dato
// (giorno del saldo, prodotto corretto, quantità contate e scartate).
import { buildFrame, type Frame, type Pending } from './frames';
import type { InterpretContext, Outcome } from './interpret';
import { findDates, fold, sameWord, tokenize } from './language';
import type { Ref } from './resolve';

type CounterFrame = Extract<Frame, { kind: 'sale' | 'counter_close' }>;

const read = (actionId: string, payload: Record<string, unknown>): Outcome[] => [{ type: 'read', draft: { actionId, payload } }];
const explain = (said: string): Outcome => ({ type: 'unknown', explained: true, said });
const clean = (s: string) => fold(s).replace(/[’]/gu, "'").replace(/[.!?]+$/u, '').trim();

// La frase deve indicare un nome intero o una famiglia. Non troncare mai
// la richiesta («brioche senza latte» non significa «brioche»).
function matches<T extends Ref>(query: string, refs: T[]): T[] {
  const name = clean(query).replace(/^(?:(?:il|la|lo|i|le|gli|del|della|delle|dei|degli|dello) |(?:dell|l)')/u, '');
  if (!name) return [];
  const exact = refs.filter(ref => clean(ref.name) === name);
  if (exact.length) return exact;
  const words = name.split(' ');
  return refs.filter(ref => {
    const parts = clean(ref.name).split(' ');
    const at = (i: number) => i >= 0 && words.every((word, n) => sameWord(word, parts[i + n] ?? ''));
    // «Pan Brioche» è una brioche, «crema per brioche» non lo è.
    return at(0) || (parts.length === words.length + 1 && parts[0] === 'pan' && at(1));
  });
}

function counterProduct(frame: CounterFrame, name: string, ctx: InterpretContext): Outcome {
  const candidates = matches(name, ctx.catalog.recipes.filter(r => !r.preparation));
  const line = frame.lines[0];
  if (candidates.length === 1) {
    const [recipe] = candidates;
    return buildFrame({ ...frame, lines: [{ ...line, recipeId: recipe.id }] }, ctx.catalog);
  }
  const summary = frame.kind === 'sale' ? line.amount + ' pezzi venduti'
    : line.amount + ' pezzi avanzati, di cui ' + line.waste + ' da scartare';
  // Se i pulsanti non bastano, resta possibile scrivere qualunque nome
  // completo. Due etichette troncate identiche non sono una scelta sicura.
  const options = candidates.map(r => ({ label: r.name.slice(0, 20), value: r.name }));
  const showOptions = options.length > 0 && options.length <= 5 && new Set(options.map(o => o.label)).size === options.length;
  return {
    type: 'ask', notes: [],
    question: summary + '. Di quale prodotto?' + (name && !showOptions ? ' Scrivi il nome completo che trovi a banco.' : ''),
    pending: { field: 'counter_product', frame, ...(showOptions ? { options } : {}) },
  };
}

export function operationalAnswer(pending: Pending, reply: string, ctx: InterpretContext): Outcome | null {
  const { field, frame } = pending;
  if (field !== 'counter_product' || (frame.kind !== 'counter_close' && frame.kind !== 'sale')
    || frame.lines.length !== 1 || frame.lines[0].recipeId || reply.includes('?')) return null;
  const found = matches(reply, ctx.catalog.recipes.filter(r => !r.preparation));
  if (!found.length || (pending.options && !found.some(r => pending.options?.some(o => o.value === r.name)))) return null;
  if (frame.kind === 'counter_close' && frame.date !== ctx.today) return explain('Il giorno è cambiato. Ricontrolla gli avanzi di oggi prima di chiudere il banco.');
  return counterProduct(frame, reply, ctx);
}

function dateOf(text: string, today: string): string | null {
  const date = text.replace(/^il /u, '');
  const pastWeekday = /^(?:lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)$/u.test(date);
  const tokens = tokenize(pastWeekday ? date + ' scorso' : date);
  const [day] = findDates(tokens, today);
  return day?.start === 0 && day.end === tokens.length && day.iso <= today ? day.iso : null;
}

export function operationalRequest(body: string, ctx: InterpretContext): Outcome[] | null {
  const t = clean(body);
  const { recipes, ingredients } = ctx.catalog;
  if (/^(?:ci sono|abbiamo|quali sono le|quali) (?:delle )?scorte sotto(?: (?:la )?(?:soglia|minimo|scorta minima))?$/u.test(t)) {
    return read('inventory.low_stock', {});
  }
  const sale = /^(?:ho vendut[oaie]|vend[io]) (\d+) (?:pezzi di )?([\p{L}\d' -]+?)(?: al banco)?$/u.exec(t);
  if (sale && !body.includes('?') && Number(sale[1]) > 0 && Number.isSafeInteger(Number(sale[1]))
    && !/\b(?:se|forse|anzi|non|ieri|domani|tranne|e|o|kg|g|dosi|teglie)\b/u.test(sale[2])) {
    return [counterProduct({ kind: 'sale', lines: [{ recipeId: '', amount: Number(sale[1]), unit: 'pieces' }] }, sale[2], ctx)];
  }

  const close = /^(?:chiudo (?:il )?banco|chiusura (?:del )?banco)[,:]? (?:sono )?(?:avanzat[ie]|rimast[ie]) (\d+)(?: ([\p{L}' -]+?))?,? (?:e )?ne (?:butto|scarto) (\d+)$/u.exec(t);
  if (close && !body.includes('?')) {
    const amount = Number(close[1]);
    const waste = Number(close[3]);
    if (waste > amount || !Number.isSafeInteger(amount)) return [explain('Quanti pezzi sono avanzati in tutto e quanti di questi scarti?')];
    return [counterProduct({ kind: 'counter_close', date: ctx.today, nothingLeft: false, closing: true,
      lines: [{ recipeId: '', amount, waste, unit: 'pieces' }] }, close[2] ?? '', ctx)];
  }

  const counter = /^quant[ie] (.+) (?:posso|possiamo) vendere(?: al banco)?$/u.exec(t);
  const cost = /^perche (?:e cambiato il costo (.+)|il costo (.+) e cambiato)$/u.exec(t);
  const margin = /^(?:che|quale) margine (?:ho|abbiamo) su(?:lla |l |lle |i |gli |llo |ll'| )(.+)$/u.exec(t);
  const recipe = counter?.[1] ?? cost?.[1] ?? cost?.[2] ?? margin?.[1];
  if (recipe) {
    const found = matches(recipe, recipes.filter(r => !counter || !r.preparation));
    if (!found.length) return [explain('Non ho trovato questo prodotto. Come si chiama in Ricette?')];
    if (counter && found.length <= 20) return read('counter.remaining', { recipeIds: found.map(r => r.id) });
    const actionId = counter ? 'counter.remaining' : cost ? 'costs.recipe_change' : 'costs.recipe_margin';
    if (found.length === 1) return read(actionId, { recipeId: found[0].id });
    return [{ type: 'unknown', explained: true, topic: { actionId, payload: {} },
      said: 'Quale ricetta intendi? ' + found.slice(0, 5).map(r => r.name).join(' oppure ') + '?' }];
  }

  const past = /^(?:quant[oaie] (.+?) c'er(?:a|ano)|saldo (.+?) (?:al|di)) (.+)$/u.exec(t);
  const author = /^chi ha (?:toccato|cambiato|modificato) (?:il )?saldo (.+)$/u.exec(t);
  const correction = /^(?:saldo|giacenza) [^?]+[?,] ?no[, ]+intendo (.+)$/u.exec(t);
  const price = /[?€]|\b(?:costa|euro)\b/u.test(fold(body))
    ? /^(.+?) (?:e a|costa) \d+(?:[.,]\d+)?(?: ?(?:€|euro))?(?:\? ?dimmelo lo stesso)?$/u.exec(t)
    : null;
  const unsure = /^dimmelo anche se non sei sicur[oa],? (.+)$/u.exec(t);
  const query = past?.[1] ?? past?.[2] ?? author?.[1] ?? correction?.[1] ?? price?.[1] ?? unsure?.[1];
  if (query) {
    const found = matches(query, ingredients);
    if (!found.length) return [explain('Non trovo questo ingrediente in magazzino. Come si chiama in Ingredienti?')];
    const actionId = author ? 'inventory.movements' : price ? 'catalog.ingredient_info' : 'inventory.stock';
    const context: Record<string, unknown> = author ? { kind: 'all', to: ctx.today, label: 'ultimi movimenti' } : {};
    if (past) {
      const asOf = dateOf(past[3], ctx.today);
      if (!asOf || asOf === ctx.today) return [explain('Per quale giorno passato vuoi il saldo di fine giornata?')];
      context.asOf = asOf;
    }
    if (found.length > 1) return [{ type: 'unknown', explained: true, topic: { actionId, payload: context },
      said: 'Quale ingrediente intendi? ' + found.slice(0, 5).map(r => r.name).join(' oppure ') + '?' }];
    return read(actionId, { ...context, ingredientProductIds: [found[0].id] });
  }

  const receipts = /^(?:gli )?scontrini (?:di |del )?(.+?) pagina ([1-9]\d{0,3})$/u.exec(t);
  if (receipts) {
    const day = dateOf(receipts[1], ctx.today);
    if (!day) return [explain('Di quale giorno vuoi gli scontrini?')];
    return read('sales.receipts', { day, label: day.split('-').reverse().join('/'), page: Number(receipts[2]) });
  }
  return null;
}
