// =============================================================================
// modules/reporting/cost-trend.ts — «il costo per porzione è aumentato?»
// Modulo PURO e testato (`__tests__/cost-trend.test.ts`).
//
// Un confronto si mostra SOLO quando lo storico lo regge, e sempre con periodo e
// motivo verificabili:
//   • il costo di oggi è completo (ogni riga ha prezzo e unità convertibile);
//   • per OGNI ingrediente della ricetta il registro prezzi (069) ha un prezzo in
//     vigore alla data di riferimento, nella stessa unità del prezzo corrente;
//   • il costo di allora si ottiene dalla ricetta di OGGI ai prezzi di ALLORA
//     (costo di riga × prezzo di allora ÷ prezzo di oggi): il confronto misura
//     l'effetto dei prezzi, e lo dice. La composizione della ricetta non ha
//     storico: non si attribuisce una variazione a ciò che non si può verificare.
// In ogni altro caso: `not_comparable` con il motivo. Mai una freccia inventata.
// Nessun arrotondamento qui: si arrotonda solo formattando.
// =============================================================================

export interface TrendEvent {
  ingredientProductId: string;
  unitPrice: number;
  unit: string;
  /** ISO. */
  recordedAt: string;
}

export interface TrendLine {
  ingredientProductId: string;
  ingredientName: string;
  /** Unità del prezzo corrente (unità del prodotto). */
  priceUnit: string;
  unitPrice: number | null;
  lineCost: number | null;
}

export interface PriceChange {
  ingredientProductId: string;
  ingredientName: string;
  unit: string;
  from: number;
  to: number;
  /** Quando è stato registrato il prezzo corrente (ISO). */
  changedAt: string;
}

export type CostTrend =
  | {
      kind: 'comparable';
      /** Data di riferimento (ISO): i prezzi «di allora» sono quelli in vigore in questo istante. */
      since: string;
      previousPerPortion: number;
      currentPerPortion: number;
      delta: number;
      direction: 'up' | 'down' | 'same';
      /** I prezzi cambiati nel periodo: il motivo, verificabile nel registro. */
      changes: PriceChange[];
    }
  | { kind: 'not_comparable'; reason: 'cost_incomplete' | 'no_history' | 'unit_changed' };

/** Sotto il mezzo centesimo a porzione non è una variazione che si possa mostrare. */
const VISIBLE = 0.005;

export function costTrend(input: {
  basePortions: number;
  lines: readonly TrendLine[];
  /** Eventi del registro prezzi per gli ingredienti della ricetta, in qualunque ordine. */
  events: readonly TrendEvent[];
  /** Istante di riferimento (ISO), per esempio 30 giorni fa. */
  since: string;
}): CostTrend {
  const { lines, since } = input;
  if (!(input.basePortions > 0) || lines.length === 0 || lines.some((l) => l.lineCost === null || l.unitPrice === null)) {
    return { kind: 'not_comparable', reason: 'cost_incomplete' };
  }

  const byIngredient = new Map<string, TrendEvent[]>();
  for (const e of input.events) {
    const list = byIngredient.get(e.ingredientProductId) ?? [];
    list.push(e);
    byIngredient.set(e.ingredientProductId, list);
  }

  let current = 0;
  let previous = 0;
  const changes = new Map<string, PriceChange>();
  for (const line of lines) {
    const history = [...(byIngredient.get(line.ingredientProductId) ?? [])].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
    const then = history.filter((e) => e.recordedAt <= since).at(-1);
    const latest = history.at(-1);
    if (!then || !latest) return { kind: 'not_comparable', reason: 'no_history' };
    if (then.unit !== line.priceUnit || latest.unit !== line.priceUnit) return { kind: 'not_comparable', reason: 'unit_changed' };
    const now = line.unitPrice as number;
    const cost = line.lineCost as number;
    current += cost;
    if (then.unitPrice === now) { previous += cost; continue; }
    // Un prezzo corrente a zero non permette di risalire al costo di allora dalla riga.
    if (!(now > 0)) return { kind: 'not_comparable', reason: 'no_history' };
    previous += cost * (then.unitPrice / now);
    changes.set(line.ingredientProductId, {
      ingredientProductId: line.ingredientProductId, ingredientName: line.ingredientName, unit: line.priceUnit,
      from: then.unitPrice, to: now, changedAt: latest.recordedAt,
    });
  }

  const previousPerPortion = previous / input.basePortions;
  const currentPerPortion = current / input.basePortions;
  const delta = currentPerPortion - previousPerPortion;
  return {
    kind: 'comparable', since, previousPerPortion, currentPerPortion, delta,
    direction: Math.abs(delta) < VISIBLE ? 'same' : delta > 0 ? 'up' : 'down',
    changes: [...changes.values()],
  };
}
