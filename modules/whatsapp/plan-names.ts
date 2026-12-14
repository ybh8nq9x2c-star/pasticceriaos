import type { Frame, RecipeRef, SaidUnit } from './frames';
import type { Clause, InterpretContext, Outcome } from './interpret';
import { answerQty, fold, ofDate, sameWord, STOPWORDS, words } from './language';

/**
 * «3 brioche» può riferirsi a «Pan Brioche». Solo nel piano, quando il nome
 * non ha già una corrispondenza, proponiamo il nome intero senza sceglierlo.
 */
export function planNameChoice(
  clause: Clause, ctx: InterpretContext, date: string, add: boolean, notes: string[],
): Outcome | null {
  if (clause.question || clause.hasHole || clause.quantities.length !== 1 || clause.dates.length > 1 ||
      clause.dates.some(d => d.past) || clause.recipes.length || clause.recipeDoubts.length ||
      clause.ingredients.length || clause.ingredientDoubts.length || clause.suppliers.length || clause.supplierDoubts.length ||
      /\b(?:mostra\w*|vedere|vedo|ci sono|dimmi|controll\w*|posso|riesco|simul\w*|non|togli\w*|elimina\w*|annulla\w*)\b/u.test(clause.text)) return null;
  const [q] = clause.quantities;
  if (q.amount <= 0 || q.unitHole || clause.tokens[q.start].negative ||
      q.unit?.kind === 'container' || (q.unit?.kind === 'stock' && q.unit.unit !== 'pz')) return null;

  // Mantiene le varianti («senza glutine», «alla crema») e toglie solo le
  // indicazioni del piano. Un nome generico resta al flusso senza prodotti.
  const tail = clause.tokens.filter((token, i) => i >= q.end && token.kind !== 'punct' && !clause.dates.some(d => d.start <= i && i < d.end));
  const name = words(tail).replace(/^(?:in piu )?(?:di |del |della |dei |delle )?/u, '')
    .replace(/ (?:grazie|per favore)$/u, '').replace(/ (?:per|(?:al|nel|in|per il) piano(?: di)?)$/u, '').replace(/ in piu$/u, '');
  const parts = name.split(' ');
  if (parts[0].length < 3 || STOPWORDS.has(parts[0]) ||
      /^(?:prodott[oi]|ricett[ae]|riga|righe|referenz[ae]|tip[oi]|articol[oi]|variant[ei]|cos[ae]|giorn[oi]|or[ae]|minut[oi])\b/u.test(name)) return null;
  const first = tail.findIndex(t => t.norm === parts[0]);
  const said = tail.slice(first, first + parts.length).map(t => t.raw).join(' ');

  const matches = ctx.catalog.recipes.filter(recipe => {
    if (recipe.preparation) return false;
    const full = fold(recipe.name).split(/[^\p{L}\d]+/u).filter(Boolean);
    const start = full.length - parts.length;
    if (start < 1 || STOPWORDS.has(full[start - 1]) || full[start - 1] === 'senza') return false;
    return parts.every((word, i) => sameWord(word, full[start + i]));
  });
  const day = ofDate(date, ctx.today);
  const correction = 'Per cambiare prodotto, riscrivimi giorno, quantità e nome completo.';
  if (!matches.length || matches.length > 3) {
    const why = matches.length ? `Ci sono più ricette per «${said}».` : `Non trovo «${said}» tra le ricette.`;
    return { type: 'unknown', unknownProduct: true, explained: true,
      said: `${why} Per il piano ${day}, scrivi il nome completo e la quantità.` };
  }

  const frame = (recipe: RecipeRef, unit: SaidUnit): Frame => ({
    kind: 'plan', date, items: [{ recipeId: recipe.id, amount: q.amount, unit, ...(add ? { planChange: 'add' as const } : {}) }],
  });
  const amount = answerQty(q.amount);
  const pieces = `${amount} ${q.amount === 1 ? 'pezzo' : 'pezzi'}`;
  const batches = `${amount} ${q.amount === 1 ? 'dose' : 'dosi'}`;
  const portions = `${amount} ${q.amount === 1 ? 'porzione' : 'porzioni'}`;
  // Una quantità frazionaria può indicare dosi, mai pezzi. Anche in
  // questo caso resta una scelta esplicita, prima dell'anteprima.
  const unit = !q.unit ? (Number.isInteger(q.amount) ? 'hole' : 'batches')
    : q.unit.kind === 'batch' ? 'batches' : q.unit.kind === 'portion' ? 'portions' : 'pieces';
  const label = unit === 'batches' ? batches : unit === 'portions' ? portions : pieces;
  if (matches.length > 1) {
    const names = matches.map((recipe, i) => `${i + 1}. ${recipe.name}`).join('\n');
    return { type: 'choice', notes,
      question: `Per il piano ${day}, quale ricetta intendi con «${unit === 'hole' ? amount : label} ${said}»?\n${names}\n${correction}`,
      options: matches.map((recipe, i) => ({ label: `${i + 1}. ${recipe.name}`.slice(0, 20), frame: frame(recipe, unit), hints: [recipe.name] })),
    };
  }
  const [recipe] = matches;
  const quantity = unit === 'hole' ? `${pieces} o ${batches}` : label;
  return { type: 'choice', notes,
    question: `Intendi «${recipe.name}» per il piano ${day}? Vuoi ${add ? 'aggiungere ' : ''}${quantity}?\n${correction}`,
    options: unit === 'hole'
      ? [{ label: pieces, frame: frame(recipe, 'pieces') }, { label: batches, frame: frame(recipe, 'batches') }]
      : [{ label, frame: frame(recipe, unit) }],
  };
}
