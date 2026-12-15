// =============================================================================
// modules/documents/matching.ts
// Helper puri per il matching documento↔ordine (testabili senza server).
// =============================================================================

/**
 * Normalizzazione nome per il matching documento↔ordine quando mancano gli ID
 * (es. righe caricate dal fornitore). Stessa semantica del ponte di ricezione
 * marketplace (`lower(trim(name))` in receive_marketplace_order), con in più
 * il collasso degli spazi multipli.
 */
export function normalizeName(name: string | null | undefined): string {
  return (name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface MatchableItem {
  ingredientProductId: string | null;
  orderLineItemId?: string | null;
  description: string;
}

export interface OrderedItem {
  id: string;
  ingredientProductId: string;
  name: string | null;
}

/** Un nome simile o lo stesso fornitore non bastano. Un ID noto prevale sul nome. */
export function commonItem(line: MatchableItem, ordered: OrderedItem): boolean {
  if (line.ingredientProductId) return line.ingredientProductId === ordered.ingredientProductId;
  if (line.orderLineItemId === ordered.id) return true;
  const name = normalizeName(line.description);
  return !!name && name === normalizeName(ordered.name);
}

export function matchedCount(lines: readonly { orderLineItemId: string | null; matchedAt: string | null }[]) {
  return lines.filter(l => l.orderLineItemId && l.matchedAt).length;
}

export function matchProgress(lines: Parameters<typeof matchedCount>[0]) {
  const count = matchedCount(lines);
  return count === 1 ? `1 riga abbinata su ${lines.length}` : `${count} righe abbinate su ${lines.length}`;
}
