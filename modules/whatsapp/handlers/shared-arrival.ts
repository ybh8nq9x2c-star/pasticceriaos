// La scelta dell'ordine avviene prima del carico, anche quando il fornitore
// non ha segnato la consegna. L'id condiviso resta distinto da quello locale.
import { z } from 'zod';
import * as receipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { chooseOrder } from './choose-order';
import { businessDayOf } from '@/lib/business-calendar';
import { formatQuantityFull } from '@/lib/units';
import { listSharedReceiptOrders, sharedReceiptOrder, type SharedReceiptOrder } from '@/modules/marketplace/receiving';
import { ORDER_STATUS_LABELS } from '@/modules/marketplace/types';
import { blocked, type ChooseOption, type PreviewResult } from '../contract';
import { ofDate } from '../language';
import { siteLink } from '../site-link';

export const PREPARE_SHARED = 'receipts.prepare_shared';
export const arrivalChoice = z.union([z.string().uuid(), z.literal('standard'), z.literal('separate'), z.number().int().nonnegative()]).optional();

export const sharedLink = (id: string) => siteLink('/marketplace/orders/' + id) ?? 'Ordini → Ordini condivisi';

export function sharedSummary(order: SharedReceiptOrder, today: string) {
  const waiting = order.lines.filter(l => l.quantity - l.received > 0.0001);
  const items = waiting.slice(0, 3).map(l =>
    `${l.name} ${formatQuantityFull(Math.round((l.quantity - l.received) * 10000) / 10000)} ${l.unit}`);
  if (waiting.length > items.length) items.push(`altre ${waiting.length - items.length} righe`);
  const state = order.purchaseStatus === 'partial' ? 'arrivato in parte' : ORDER_STATUS_LABELS[order.status].toLowerCase();
  return `${order.supplierName} · su BakeryOs · ${state} · ordine ${ofDate(businessDayOf(order.createdAt), today)} · ${order.lines.length} rig${order.lines.length === 1 ? 'a' : 'he'}\n` +
    (waiting.length ? `Restano da ricevere ${items.join(', ')}.` : 'Nessun residuo da ricevere.');
}

type Step = { actionId: string; payload: Record<string, unknown> };
type Route = { decision: Extract<PreviewResult<never>, { kind: 'choose' | 'blocked' }> }
  | { orderId?: string; decision?: never };

export function priorWarning(order: SharedReceiptOrder) {
  const [first, ...others] = order.priorReceipts;
  if (!first) return null;
  const title = first.number ? `${first.documentType === 'invoice' ? 'fattura' : 'DDT'} ${first.number}` : 'un carico senza ordine';
  return `Per ${order.supplierName} risulta già ${title} del ${first.date.split('-').reverse().join('/')} (${first.items})` +
    `${others.length ? ' e altri ' + others.length + ' carichi da controllare' : ''}. Verifica nella scheda se si tratta della stessa consegna prima di caricare altra merce.\n${sharedLink(order.id)}`;
}

export function receivedBefore(order: SharedReceiptOrder) {
  return Object.fromEntries(order.lines.map(l => [l.id, l.received]));
}

export async function checkSharedOrder(id: string | null, expectedId: string, retry?: Step) {
  if (!id) return null;
  const order = await sharedReceiptOrder(id);
  if (order.purchaseOrderId !== expectedId || !['sent', 'confirmed', 'partial'].includes(order.purchaseStatus ?? '') ||
      order.status === 'cancelled') return blocked(`L’ordine condiviso non è più aperto per questo carico. Controlla la scheda.\n${sharedLink(id)}`);
  const warning = priorWarning(order);
  if (warning && retry) return {
    kind: 'choose' as const,
    question: warning + '\nDopo la verifica tocca «Ricontrolla» per riprendere la consegna da qui.',
    options: [{
      label: 'Ricontrolla', actionId: PREPARE_SHARED,
      payload: { id, seen: receivedBefore(order), back: { actionId: retry.actionId, payload: { ...retry.payload, arrivalChoice: id } } },
    }],
  };
  return warning ? blocked(warning) : null;
}

type Intent = {
  actionId: string;
  payload: Record<string, unknown> & { arrivalChoice?: z.infer<typeof arrivalChoice> };
  supplierId: string | null;
  productIds?: ReadonlySet<string>;
  // Un DDT ancora da collegare può descrivere prodotti con nomi diversi.
  unlinked?: boolean;
  hasStandard: boolean;
  external?: string[];
  separate?: boolean;
  today: string;
};

export function compatible(order: SharedReceiptOrder, intent: Pick<Intent, 'supplierId' | 'productIds' | 'unlinked'>) {
  if (intent.supplierId && order.supplierId !== intent.supplierId) return false;
  return order.lines.some(line => line.quantity - line.received > 0.0001 &&
    (!intent.productIds || intent.unlinked || !line.productId || intent.productIds.has(line.productId)));
}

// «È arrivato tutto» può usare l'unico ordine già preparato. Una quantità
// o una foto possono riguardare un altro acquisto dallo stesso fornitore.
export async function routeArrival(intent: Intent): Promise<Route> {
  const { actionId, payload, today, hasStandard } = intent;
  const choice = payload.arrivalChoice;
  if (choice === 'separate' || choice === 'standard') return {};
  const pinned = typeof choice === 'string';
  const pool = (await listSharedReceiptOrders()).filter(o => (!pinned || choice === o.id) && compatible(o, intent));
  if (pinned || (pool.length === 1 && pool[0].purchaseOrderId && !hasStandard && !intent.unlinked && !intent.separate)) {
    const order = pool[0];
    if (!order?.purchaseOrderId) return { decision: blocked('L’ordine scelto è cambiato o non aspetta più questi prodotti. Controlla la consegna prima di registrare altra merce.') };
    return { orderId: order.purchaseOrderId };
  }
  if (!pool.length) return {};

  const external = (intent.external ?? []).slice(0, 3).map(s => 'Ordine esterno · ' + s);
  const other: ChooseOption[] = [];
  if (hasStandard) other.push({ label: 'Ordine esterno', payload: { ...payload, arrivalChoice: 'standard' } });
  if (intent.separate) other.push({
    label: 'Altro acquisto', payload: { ...payload, arrivalChoice: 'separate' },
    ...(actionId === 'receipts.record' ? { actionId: 'receipts.record_without_order' } : {}),
  });

  // Sul primo schermo servono al più tre pulsanti, anche con due canali.
  if (pool.length + other.length > 3 && typeof choice !== 'number' && other.length) {
    return { decision: {
      kind: 'choose', question: [
        'A quale acquisto appartiene questa consegna?',
        ...pool.slice(0, 3).map(o => sharedSummary(o, today)), ...external,
        ...(other.some(o => o.label === 'Altro acquisto') ? ['«Altro acquisto» lascia aperti gli ordini e registra la merce a parte.'] : []),
      ].join('\n'),
      options: [{ label: 'Ordini condivisi', payload: { ...payload, arrivalChoice: 0 } }, ...other],
    } };
  }
  const start = typeof choice === 'number' && choice < pool.length ? choice : 0;
  const shown = pool.slice(start, start + (pool.length - start > 3 ? 2 : 3));
  const options: ChooseOption[] = shown.map((o, i) => {
    const back: Step = { actionId, payload: { ...payload, arrivalChoice: o.id } };
    return {
      label: shown.length === 1 ? 'Ordine condiviso' : `Condiviso ${start + i + 1}`,
      ...(o.purchaseOrderId ? back : { actionId: PREPARE_SHARED, payload: { id: o.id, back } }),
    };
  });
  if (start + shown.length < pool.length) options.push({ label: 'Altri ordini', payload: { ...payload, arrivalChoice: start + shown.length } });
  if (typeof choice !== 'number') options.push(...other);
  return { decision: {
    kind: 'choose', question: [
      'A quale acquisto appartiene questa consegna?',
      ...shown.map((order, i) => `${start + i + 1}. ${sharedSummary(order, today)}`),
      ...(typeof choice === 'number' ? [] : external),
      ...(options.some(o => o.label === 'Altro acquisto') ? ['«Altro acquisto» registra la merce senza ordine. Gli ordini aperti restano invariati.'] : []),
    ].join('\n'), options,
  } };
}

// Sia la pratica da foto sia l'import diretto cercano gli stessi ordini.
// Prima si confrontano gli id, poi si caricano soltanto i dettagli necessari.
export async function orderForDdt(
  actionId: string, payload: Intent['payload'] & { orderId?: string | null },
  supplierId: string, productIds: ReadonlySet<string>, unlinked: boolean, today: string,
) {
  if (payload.arrivalChoice === 'separate') return { order: null, others: 0 };
  const [all, lines] = await Promise.all([receipts.listReceivableOrders(), ordering.listOpenOrderLines()]);
  const matching = new Set(lines.filter(l => productIds.has(l.ingredientProductId) &&
    l.quantityOrdered - (l.quantityReceived ?? 0) > 0.0001).map(l => l.orderId));
  const supplier = all.filter(o => o.supplierId === supplierId);
  let options = supplier.filter(o => matching.has(o.id) && (!payload.orderId || o.id === payload.orderId));
  // Un nuovo lotto può arrivare quando il prodotto è già completo ma la
  // pratica è ancora aperta per altre righe. Mantieni la traccia del fuori
  // ordine solo se non c'è una riga ancora attesa per quel prodotto.
  if (!options.length) {
    const known = new Set(lines.filter(l => productIds.has(l.ingredientProductId)).map(l => l.orderId));
    options = supplier.filter(o => !o.marketplaceOrderId && known.has(o.id) && (!payload.orderId || o.id === payload.orderId));
  }
  if (!payload.orderId) {
    const route = await routeArrival({
      actionId, payload, supplierId, productIds, unlinked, today, separate: true,
      hasStandard: options.some(o => !o.marketplaceOrderId),
      external: options.filter(o => !o.marketplaceOrderId).map(o => {
        const quantities = lines.filter(l => l.orderId === o.id && productIds.has(l.ingredientProductId))
          .map(l => formatQuantityFull(l.quantityOrdered - (l.quantityReceived ?? 0)) + ' ' + l.unit);
        return `${o.supplierName} · ${quantities.join(', ')}`;
      }),
    });
    if (route.decision) return { decision: route.decision };
    if (route.orderId) options = options.filter(o => o.id === route.orderId);
    else if (payload.arrivalChoice === 'standard') options = options.filter(o => !o.marketplaceOrderId);
  }
  if (!options.length && (payload.orderId || payload.arrivalChoice !== undefined)) {
    const id = typeof payload.arrivalChoice === 'string' && payload.arrivalChoice !== 'standard' ? payload.arrivalChoice : null;
    const message = 'Nessuna riga del DDT coincide con i prodotti ancora attesi sull’ordine scelto. Controlla i collegamenti prima di caricare la merce.';
    return { decision: id ? {
      kind: 'choose' as const, question: message + '\n' + sharedLink(id),
      options: [{ label: 'Ricontrolla', payload }],
    } : blocked(message) };
  }
  if (options.length > 1) {
    const choice = await chooseOrder(options, 'A quale ordine appartiene questo DDT?', today, o => ({ ...payload, orderId: o.id }));
    return { decision: choice };
  }
  const order = options.length ? await ordering.getOrder(options[0].id) : null;
  if (order) {
    const problem = await checkSharedOrder(order.marketplaceOrderId, order.id, { actionId, payload });
    if (problem) return { decision: problem };
  }
  return { order, others: supplier.length - options.length };
}
