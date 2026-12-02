// =============================================================================
// modules/goods-receipts/scan-target.ts
// V2 (UX-13) — dove va una scansione. PURO, unit-testato.
//
// Prima: la riga si cercava per prodotto E lotto uguale, quindi una riga attesa
// dall'ordine (senza lotto) e un collo con lotto finivano su DUE righe; l'atteso
// restava aperto anche quando l'ordine avanzava.
//
// Ora, per un prodotto riconosciuto:
//   1. riga con lo stesso prodotto e lo stesso lotto (anche "nessun lotto") → +qty;
//   2. scansione CON lotto e riga attesa ancora vuota (senza lotto, niente in
//      bozza, niente a magazzino) → la riga attesa prende il lotto (+qty);
//   3. il prodotto ha già una riga (con un altro lotto o già avviata) → nuova
//      riga "Nuovo lotto per la stessa consegna", agganciata alla STESSA riga
//      d'ordine (order_line_item_id): la RPC evade quella riga, non un'altra;
//   4. nessuna riga del prodotto → riga nuova.
// Una scansione senza lotto non eredita mai il lotto di un'altra riga.
// =============================================================================

export interface ScanLineRef {
  id: string;
  productId: string | null;
  orderLineItemId: string | null;
  lotNumber: string | null;
  qtyExpected: number | null;
  qtyReceived: number;
  qtyPosted: number;
}

export type ScanPlan =
  | { kind: 'increment'; lineId: string }
  | { kind: 'attach_to_expected'; lineId: string }
  | { kind: 'new_lot_same_line'; parentLineId: string; orderLineItemId: string | null }
  | { kind: 'new_line' };

const EPS = 1e-9;

export function normalizeLot(lot: string | null | undefined): string {
  return (lot ?? '').trim();
}

/** Righe d'ordine prima: a parità, l'ordine originale delle righe. */
function preferLinked<T extends ScanLineRef>(lines: T[]): T[] {
  return [...lines].sort((a, b) => Number(!!b.orderLineItemId) - Number(!!a.orderLineItemId));
}

export function planScan(
  lines: ReadonlyArray<ScanLineRef>,
  productId: string,
  lotNumber: string | null | undefined,
): ScanPlan {
  const lot = normalizeLot(lotNumber);
  const sameProduct = preferLinked(lines.filter((l) => l.productId === productId));
  if (sameProduct.length === 0) return { kind: 'new_line' };

  const sameLot = sameProduct.find((l) => normalizeLot(l.lotNumber) === lot);
  if (sameLot) return { kind: 'increment', lineId: sameLot.id };

  if (lot) {
    const emptyExpected = sameProduct.find(
      (l) => !normalizeLot(l.lotNumber) && l.qtyReceived <= EPS && l.qtyPosted <= EPS,
    );
    if (emptyExpected) return { kind: 'attach_to_expected', lineId: emptyExpected.id };
  }

  const parent = sameProduct[0];
  return { kind: 'new_lot_same_line', parentLineId: parent.id, orderLineItemId: parent.orderLineItemId };
}

export interface GroupLine {
  id: string;
  qtyExpected: number | null;
  qtyReceived: number;
}

/**
 * Ridistribuisce l'atteso di una riga d'ordine tra le sue righe di lotto,
 * senza cambiare il totale atteso del gruppo. La riga principale (`parentId`)
 * prende per prima, poi le altre nell'ordine dato, ciascuna fino al proprio
 * ricevuto; quello che manca resta sulla riga principale. Serve alla lettura
 * per riga (atteso di ciascun lotto); lo stato del ricevimento lo calcola la
 * RPC per riga d'ordine (068, ADR 006).
 * Ritorna solo le righe il cui atteso cambia.
 * Una riga a cui non resta quota (eccedenza oltre l'ordinato, o lotto che ha
 * già coperto tutto) torna SENZA atteso (`null`), mai a 0: il vincolo
 * `qty_expected > 0` rifiuterebbe lo 0 e il ricevimento andrebbe in errore su un
 * caso normale (10 ordinati, lotto A da 10, lotto B in più). `null` è «merce
 * non attesa», come le righe extra del DDT; la RPC (068) somma `coalesce(…, 0)`.
 */
export function rebalanceGroupExpected(
  group: ReadonlyArray<GroupLine>,
  parentId: string,
): { id: string; qtyExpected: number | null }[] {
  if (group.length < 2) return [];
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const total = group.reduce((s, l) => s + (l.qtyExpected ?? 0), 0);
  const parent = group.find((l) => l.id === parentId) ?? group[0];
  const ordered = [parent, ...group.filter((l) => l.id !== parent.id)];

  let budget = total;
  const assigned = new Map<string, number>();
  for (const l of ordered) {
    const take = Math.max(0, Math.min(l.qtyReceived, budget));
    assigned.set(l.id, take);
    budget -= take;
  }
  assigned.set(parent.id, (assigned.get(parent.id) ?? 0) + Math.max(0, budget));

  const changes: { id: string; qtyExpected: number | null }[] = [];
  for (const l of group) {
    const quota = round(assigned.get(l.id) ?? 0);
    const next = quota > EPS ? quota : null;
    if (next === null) {
      if (l.qtyExpected !== null) changes.push({ id: l.id, qtyExpected: null });
    } else if (l.qtyExpected === null || Math.abs(l.qtyExpected - next) > EPS) {
      changes.push({ id: l.id, qtyExpected: next });
    }
  }
  return changes;
}
