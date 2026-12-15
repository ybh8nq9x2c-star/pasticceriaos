import { z } from 'zod';
import { formatQuantityFull } from '@/lib/units';
import { prepareSharedReceipt, sharedReceiptOrder } from '@/modules/marketplace/receiving';
import { WRITERS, blocked, type WriteAction } from '../contract';
import { openPractice } from './practice';
import { open, openFromDocument, receiveAll, record } from './receipts';
import { receiveDocument } from './receiving';
import { PREPARE_SHARED, priorWarning, receivedBefore, sharedLink, sharedSummary } from './shared-arrival';

// La continuazione è soltanto un'anteprima e ha lo stesso schema chiuso del
// messaggio iniziale. Il file rimane sull'evento della foto.
const back = z.discriminatedUnion('actionId', [
  z.object({ actionId: z.literal('receipts.record'), payload: record.schema }).strict(),
  z.object({ actionId: z.literal('receipts.receive_all'), payload: receiveAll.schema }).strict(),
  z.object({ actionId: z.literal('receipts.open'), payload: open.schema }).strict(),
  z.object({ actionId: z.literal('receipts.practice_open'), payload: openPractice.schema }).strict(),
  z.object({ actionId: z.literal('receipts.open_from_document'), payload: openFromDocument.schema }).strict(),
  z.object({ actionId: z.literal('receipts.receive_document'), payload: receiveDocument.schema }).strict(),
]);
const schema = z.object({ id: z.string().uuid(), back, seen: z.record(z.string().uuid(), z.number().nonnegative()).optional() }).strict().refine(
  p => 'arrivalChoice' in p.back.payload && p.back.payload.arrivalChoice === p.id,
);
type Request = z.infer<typeof schema>;

export const prepareShared: WriteAction<Request, Request & { links: Record<string, string> }> = {
  id: PREPARE_SHARED, kind: 'write', domain: 'ricevimenti', roles: WRITERS,
  service: 'marketplace.prepareSharedReceipt',
  effects: 'Prepara le righe dell’ordine condiviso per il ricevimento. Le giacenze restano invariate.',
  schema,
  async preview(payload, ctx) {
    const order = await sharedReceiptOrder(payload.id);
    if (order.status === 'cancelled' || order.purchaseStatus === 'received' || order.purchaseStatus === 'cancelled') {
      return blocked(`L’ordine è già ricevuto o annullato. Nessun nuovo carico.\n${sharedLink(order.id)}`);
    }
    if (payload.seen && order.lines.some(l => payload.seen![l.id] !== l.received)) {
      return {
        kind: 'done',
        message: 'Le quantità ricevute sono cambiate durante la verifica. Non ripeto il carico.\n' + sharedSummary(order, ctx.today) + '\n' + sharedLink(order.id),
      };
    }
    const previous = priorWarning(order);
    const links: Record<string, string> = {};
    const rows: string[] = [];
    for (const l of order.lines) {
      const product = ctx.catalog.ingredients.find(i => i.id === l.productId);
      if (!product || !l.match || Object.values(links).includes(product.id)) continue;
      links[l.id] = product.id;
      rows.push(`${l.name} · ${formatQuantityFull(l.quantity)} ${l.unit} → ${product.name} (${product.unit})`);
    }
    if (previous || !order.supplierId || (!order.purchaseOrderId && (!rows.length || rows.length !== order.lines.length))) {
      return {
        kind: 'choose',
        question: [
          previous ?? `Controlla i collegamenti di ${order.supplierName} e prepara l’ordine nella scheda.\n${sharedLink(order.id)}`,
          'Poi tocca «Ricontrolla» per riprendere da qui. Le giacenze restano invariate.',
        ].join('\n'),
        options: [{ label: 'Ricontrolla', payload: { ...payload, seen: receivedBefore(order) } }],
      };
    }
    if (order.purchaseOrderId) {
      return { kind: 'continue', preface: 'L’ordine è pronto. Ricontrollo la consegna.', next: payload.back };
    }
    return {
      kind: 'ready', title: 'Prepara il ricevimento', confirmLabel: 'Prepara ordine',
      lines: [
        sharedSummary(order, ctx.today), ...rows,
        'Verifica gli ingredienti. La preparazione lascia invariate le giacenze. Confermerai a parte la merce ricevuta.',
      ],
      resolved: { ...payload, links },
      state: { supplier: order.supplierId, status: order.status, lines: order.lines, rows },
    };
  },
  async apply({ id, links, back }) {
    await prepareSharedReceipt(id, links);
    return { lines: ['Ordine pronto per il ricevimento. Nessun carico a magazzino.'], next: back };
  },
};
