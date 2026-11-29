import { DISPATCH_COPY, dispatchState } from '@/modules/ordering/status-display';
import type { DispatchOutcome } from '@/modules/ordering/types';
import type { ExpiringBatch } from '@/modules/inventory/types';
import type { OpenOrder } from '@/modules/reporting/types';
import { sectionSource, type SectionSource, type SourceRead } from './source-status';

type FocusArea = 'orders' | 'lots' | 'counter' | 'receipts' | 'drafts';
type FocusKind = 'delivery' | 'expiry' | 'dispatch' | 'leftovers' | 'resume';

export interface FocusTask {
  kind: FocusKind;
  text: string;
  label: string;
  href: string;
  urgency: number;
  verify: boolean;
}

interface FocusInput {
  today: string;
  closingTime: boolean;
  canWrite: boolean;
  reads: Record<FocusArea, SourceRead>;
  orders?: readonly OpenOrder[];
  lots?: readonly ExpiringBatch[];
  counter?: readonly { remainingTheoretical: number }[];
  receipts?: readonly { purchaseOrderId: string | null; linesCount: number; sourceDocumentId: string | null }[];
  drafts?: readonly { ownerId: string }[];
  userId: string;
}

export const TODAY_QUEUE = '/activity?coda=oggi#coda';

export function todayFocus(input: FocusInput) {
  const { reads, today, canWrite } = input;
  const source = sectionSource(Object.values(reads));
  const tasks: FocusTask[] = [];
  const receipts = reads.receipts.ok ? (input.receipts ?? []).filter((r) => r.linesCount > 0 || r.sourceDocumentId) : [];
  const linkedOrders = new Set(receipts.map((r) => r.purchaseOrderId));
  const orders = reads.orders.ok ? input.orders ?? [] : [];

  // Ordine già in lavorazione nella coda bozze: un solo problema, anche se appare in due letture.
  const deliveries = orders.filter((o) =>
    o.expectedDate && o.expectedDate <= today && !linkedOrders.has(o.orderId) &&
    (o.status === 'confirmed' || o.status === 'partial' || (o.status === 'sent' && o.dispatchOutcome === 'delivered')),
  ).sort((a, b) => a.expectedDate!.localeCompare(b.expectedDate!) || a.orderId.localeCompare(b.orderId));
  if (deliveries[0]) {
    const first = deliveries[0];
    tasks.push({
      kind: 'delivery', urgency: 20, verify: false,
      text: deliveries.length === 1 ? `La consegna di ${first.supplierName} è arrivata?` : `${deliveries.length} consegne attese sono da controllare.`,
      label: canWrite && deliveries.length === 1 ? 'Registra carico' : 'Vedi consegne',
      href: canWrite && deliveries.length === 1 ? `/receipts/new?order=${first.orderId}` : '/orders',
    });
  }

  const lots = reads.lots.ok
    ? [...(input.lots ?? [])].filter((lot) => lot.quantityRemaining > 0).sort((a, b) => a.daysToExpiry - b.daysToExpiry || a.batchId.localeCompare(b.batchId))
    : [];
  if (lots[0]) {
    const lot = lots[0];
    const when = lot.daysToExpiry < 0 ? 'è scaduto' : lot.daysToExpiry === 0 ? 'scade oggi' : lot.daysToExpiry === 1 ? 'scade domani' : `scade tra ${lot.daysToExpiry} giorni`;
    tasks.push({
      kind: 'expiry', urgency: lot.daysToExpiry <= 0 ? 10 : 40, verify: true,
      text: lots.length === 1 ? `Un lotto di ${lot.ingredientName} ${when}.` : `${lots.length} lotti sono da verificare, il primo di ${lot.ingredientName} ${when}.`,
      label: 'Vedi i lotti', href: '/inventory/batches',
    });
  }

  const unsent = orders.filter((o) => o.status === 'draft' || (o.status === 'sent' && o.dispatchOutcome !== 'delivered'));
  if (unsent[0]) {
    const order = unsent[0];
    const outcomeLabel = order.status === 'sent' ? DISPATCH_COPY[dispatchState(order.dispatchOutcome as DispatchOutcome | null)].label : 'da inviare';
    tasks.push({
      kind: 'dispatch', urgency: 30, verify: order.status === 'sent',
      text: unsent.length === 1 ? `Ordine per ${order.supplierName}: ${outcomeLabel}.` : `${unsent.length} ordini hanno un invio da gestire.`,
      label: unsent.length === 1 ? 'Apri ordine' : 'Vedi ordini',
      href: unsent.length === 1 ? `/orders/${order.orderId}` : '/orders',
    });
  }

  const leftovers = reads.counter.ok && input.closingTime
    ? (input.counter ?? []).reduce((sum, p) => sum + Math.max(0, p.remainingTheoretical), 0) : 0;
  if (leftovers > 0) {
    tasks.push({
      kind: 'leftovers', urgency: 25, verify: true,
      text: `Dal registro risultano ${leftovers.toLocaleString('it-IT')} pz rimasti: verifica il conteggio di fine giornata.`,
      label: canWrite ? 'Chiudi il banco' : 'Vedi il banco',
      href: canWrite ? '/banco/chiusura' : '/banco',
    });
  }

  const drafts = reads.drafts.ok ? (input.drafts ?? []).filter((d) => d.ownerId === input.userId).length : 0;
  const resumable = receipts.length + drafts;
  if (resumable > 0) tasks.push(resumeTask(resumable));
  return rankedFocus(source, tasks, resumable);
}

function resumeTask(count: number): FocusTask {
  return {
    kind: 'resume', urgency: 50, verify: false,
    text: count === 1 ? 'C’è una bozza da riprendere.' : `Ci sono ${count} bozze da riprendere.`,
    label: 'Vedi le bozze', href: '/dashboard/dettaglio#da-riprendere',
  };
}

function rankedFocus(source: SectionSource, tasks: FocusTask[], resumeCount: number) {
  const [urgent, ...others] = tasks.sort((a, b) => a.urgency - b.urgency);
  return { source, urgent, others, resumeCount, allClear: !urgent && source.state === 'ok' };
}

export type TodayFocus = ReturnType<typeof todayFocus>;

export function includeDeviceDrafts(focus: TodayFocus, count: number | null, at: string): TodayFocus {
  if (count === 0) return focus;
  if (count === null) {
    const source = focus.source;
    const missing = source.state === 'ok' ? [] : source.missing;
    return {
      ...focus, allClear: false,
      source: { state: source.state === 'unavailable' ? 'unavailable' : 'partial', at, missing: [...missing, 'bozze del dispositivo'] },
    };
  }
  const total = focus.resumeCount + count;
  const tasks = [focus.urgent, ...focus.others].filter((task): task is FocusTask => !!task && task.kind !== 'resume');
  return rankedFocus(focus.source, [...tasks, resumeTask(total)], total);
}
