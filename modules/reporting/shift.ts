import { formatQuantityFull } from '@/lib/units';
import type { TodayFocus, FocusTask } from '@/lib/today-focus';
import type { OrderAccount } from '@/modules/customers/quote-types';
import type { ProductionPlan } from '@/modules/production/types';
import { freeLabel, unlinkedNote, type CounterAvailability } from '@/modules/sales/counter-availability';
import type { FinishedGoodTheoretical } from './types';

const qty = formatQuantityFull;

export function posted(plan: ProductionPlan) {
  return plan.items.length > 0 && plan.items.every(i => i.postedBatchCount >= i.batchCount);
}

export function pendingSales(accounts: OrderAccount[], manual: boolean) {
  return manual ? accounts.filter(a => a.order.status === 'delivered' && !a.saleId) : [];
}

/** Stessa priorità in chat e al banco. Il saldo prudente tiene conto delle consegne senza vendita. */
export function shiftAlerts(availability: CounterAvailability) {
  if (!availability.stockKnown || !availability.pickupsKnown) return ['Copertura dei ritiri da verificare. Mancano dati del banco o dei ritiri.'];
  const alerts = availability.products.flatMap(p => {
    const risk = p.doubt ?? p;
    const slot = risk.shortSlots[0];
    if (!slot || !risk.missing) return [];
    const when = slot.time ? ` dalle ${slot.time}` : ' per un ritiro senza orario';
    const who = slot.customers.map(c => c.name).join(', ');
    const why = p.doubt && risk.missing > (p.missing ?? 0) ? ' Verifica le consegne senza vendita.' : '';
    return [{ time: slot.time ?? '99', text: `${p.name} · ${risk.missing === 1 ? 'manca 1 pezzo' : `mancano ${qty(risk.missing)} pezzi`}${when} (${who}).${why}` }];
  }).sort((a, b) => a.time.localeCompare(b.time));
  const other = unlinkedNote(availability.unlinked);
  return [...alerts.map(a => a.text), ...(other ? [other] : [])];
}

export const PHYSICAL_CHECK = 'Chiedi a chi lascia il turno se ci sono creme pronte, teglie in raffreddamento o cambi concordati a voce.';

export function shiftLines(plan: ProductionPlan | null | undefined, goods: FinishedGoodTheoretical[] | null,
  availability: CounterAvailability, accounts: OrderAccount[] | null, confirmedZeros: string[] = []) {
  const count = accounts?.filter(a => !['cancelled', 'delivered'].includes(a.order.status)).length;
  const open = count === undefined ? 'Ritiri da verificare' : `${count} ritir${count === 1 ? 'o aperto' : 'i aperti'}`;
  const status = !plan ? (plan === null ? 'Nessun piano per oggi' : 'Piano non disponibile')
    : plan.status === 'completed' ? 'Piano chiuso' : plan.status === 'cancelled' ? 'Piano annullato'
    : posted(plan) ? 'Dosi registrate, piano da chiudere' : 'Piano aperto';
  const byRecipe = new Map(availability.products.map(p => [p.recipeId, p]));
  const stock = new Map(goods?.map(g => [g.sellableProductId, g]));
  const rows = new Map(plan?.items.map(i => [i.recipeId, i]));
  const ids = new Set([...rows.keys(), ...byRecipe.keys(), ...stock.keys()]);
  const products = [...ids].map(id => {
    const p = byRecipe.get(id);
    const item = rows.get(id);
    const g = stock.get(id);
    const doses = item ? ` · dosi registrate ${qty(item.postedBatchCount)} di ${qty(item.batchCount)}` : '';
    const made = g ? `prodotti ${qty(g.producedQty)}, venduti ${qty(g.soldQty)}`
      : goods !== null && confirmedZeros.includes(id) ? 'prodotti 0, venduti 0'
      : goods === null || (item?.postedBatchCount ?? 0) > 0 ? 'resa da verificare' : 'nessuna produzione registrata';
    const free = p ? ` · liberi ${freeLabel(p)}${p.doubt ? ' (da verificare)' : ''}` : '';
    return `${item?.recipeName ?? p?.name ?? g?.productName}${doses} · ${made}${free}`;
  });
  return { status: `${status} · ${open}`, products, alerts: shiftAlerts(availability) };
}

export function shiftFocus(focus: TodayFocus, shift: { alerts: string[]; active: number | null; pending: OrderAccount[] }) {
  const extra: FocusTask[] = [];
  if (shift.alerts[0]) extra.push({ kind: 'pickup', text: shift.alerts[0], verify: true,
    label: 'Controlla i ritiri', href: '/banco', urgency: 6 });
  if (shift.active || shift.pending.length || shift.active === null) extra.push({
    kind: 'channel', label: 'Da confermare', href: '/activity?coda=oggi', urgency: 15, verify: true,
    text: [shift.active === null ? 'Chat da verificare' : shift.active ? `In sospeso nelle tue chat · ${shift.active}` : '',
      shift.pending.length ? `Vendite dei ritiri da verificare · ${shift.pending.length}` : ''].filter(Boolean).join(' · '),
  });
  if (!extra.length) return focus;
  const [urgent, ...others] = [...extra, ...(focus.urgent ? [focus.urgent] : []), ...focus.others].sort((a, b) => a.urgency - b.urgency);
  return { ...focus, allClear: false, urgent, others };
}
