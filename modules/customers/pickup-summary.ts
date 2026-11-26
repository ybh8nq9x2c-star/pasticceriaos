// =============================================================================
// modules/customers/pickup-summary.ts — scheda «Quante torte per sabato?» (V3).
// PURO e testato (`__tests__/pickup-summary.test.ts`).
//
// Data ESPLICITA (mai «sabato» implicito): per il giorno scelto somma i pezzi
// prenotati per prodotto e li divide per stato della prenotazione. Le
// prenotazioni annullate non entrano nel totale ma si contano a parte; quelle
// già ritirate restano visibili come «Ritirato» (sono parte della risposta, non
// sono più da preparare).
// =============================================================================

import type { CustomerOrderStatus } from '@/lib/database.types';
import type { CustomerOrder } from './types';

/** Ordine di lettura degli stati: prima ciò che chiede un gesto. */
export const PICKUP_STATUS_ORDER: CustomerOrderStatus[] = [
  'pending', 'confirmed', 'in_production', 'ready', 'delivered',
];

export interface PickupProductRow {
  /** recipe_id, oppure `desc:<descrizione>` per le voci libere senza ricetta. */
  key: string;
  recipeId: string | null;
  name: string;
  /** Pezzi prenotati, escluse le prenotazioni annullate. */
  total: number;
  /** Pezzi ancora da consegnare (escluse ritirate e annullate). */
  toDeliver: number;
  byStatus: Partial<Record<CustomerOrderStatus, number>>;
  /** Voce libera: non collegata a una ricetta, quindi non legata al banco. */
  freeText: boolean;
}

export interface PickupSummary {
  date: string;
  products: PickupProductRow[];
  /** Prenotazioni non annullate. */
  orderCount: number;
  ordersByStatus: Partial<Record<CustomerOrderStatus, number>>;
  cancelledOrders: number;
  totalPieces: number;
  piecesToDeliver: number;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function summarizePickups(orders: ReadonlyArray<CustomerOrder>, date: string): PickupSummary {
  const rows = new Map<string, PickupProductRow>();
  const ordersByStatus: Partial<Record<CustomerOrderStatus, number>> = {};
  let orderCount = 0;
  let cancelledOrders = 0;

  for (const o of orders) {
    if (o.pickupDate !== date) continue;
    if (o.status === 'cancelled') {
      cancelledOrders += 1;
      continue;
    }
    orderCount += 1;
    ordersByStatus[o.status] = (ordersByStatus[o.status] ?? 0) + 1;
    for (const it of o.items) {
      const qty = Number(it.quantity);
      if (!(qty > 0)) continue;
      const freeText = !it.recipeId;
      const key = it.recipeId ?? `desc:${it.description.trim().toLowerCase()}`;
      const row = rows.get(key) ?? {
        key,
        recipeId: it.recipeId,
        name: it.recipeName ?? it.description,
        total: 0,
        toDeliver: 0,
        byStatus: {},
        freeText,
      };
      row.total = round3(row.total + qty);
      if (o.status !== 'delivered') row.toDeliver = round3(row.toDeliver + qty);
      row.byStatus[o.status] = round3((row.byStatus[o.status] ?? 0) + qty);
      rows.set(key, row);
    }
  }

  const products = [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'it'));
  return {
    date,
    products,
    orderCount,
    ordersByStatus,
    cancelledOrders,
    totalPieces: round3(products.reduce((s, p) => s + p.total, 0)),
    piecesToDeliver: round3(products.reduce((s, p) => s + p.toDeliver, 0)),
  };
}

/** Somma YYYY-MM-DD + n giorni (calendario, senza fuso: la data è già «di Roma»). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Prossimo giorno della settimana (0 = domenica … 6 = sabato), oggi incluso. */
export function nextWeekday(today: string, weekday: number): string {
  const [y, m, d] = today.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(today, (weekday - dow + 7) % 7);
}

/** «sabato 29 novembre» — la data scritta per esteso, sempre esplicita. */
export function longDateLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(Date.UTC(y, m - 1, d)));
}
