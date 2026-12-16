import type { AnswerBatch } from './types';

/** Un lotto scelto a mano resta tale anche se, dopo un rifiuto, il suo residuo cambia o si esaurisce. */
export function stockExitLotSelection(lots: readonly AnswerBatch[], selected: AnswerBatch | null, isReturn: boolean) {
  const current = selected ? lots.find(lot => lot.id === selected.id) : undefined;
  const missing = !!selected && !current;
  const changed = !!selected && !!current &&
    (current.quantityRemaining !== selected.quantityRemaining || current.unit !== selected.unit);
  const required = missing || (isReturn && lots.length > 1);
  return { current, missing, changed, required, blocked: missing || changed || (required && !selected) };
}
