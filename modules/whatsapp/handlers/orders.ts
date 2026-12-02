// Ordini d'acquisto: stato, bozza, invio, annullo. «Prepara» = bozza, «Invia» =
// comunicazione esterna: sono due azioni diverse con due conferme diverse.
// Il fornitore è SEMPRE uno già presente nell'anagrafica dell'organizzazione.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import * as ordering from '@/modules/ordering/service';
import { DISPATCH_COPY, type DispatchState } from '@/modules/ordering/status-display';
import type { PurchaseOrder, PurchaseOrderListItem } from '@/modules/ordering/types';
import { formatDate, formatQty } from '../language';
import { blocked, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const qty = (n: number, u: string) => `${formatQty(n)} ${u}`;

const ORDER_STATE: Record<string, string> = {
  draft: 'bozza', sent: 'inviato', confirmed: 'confermato dal fornitore', partial: 'arrivato in parte', received: 'arrivato', cancelled: 'annullato',
};
const OPEN = new Set(['draft', 'sent', 'confirmed', 'partial']);

function dispatchLine(order: { status: string; dispatchOutcome: string | null }): string | null {
  if (order.status !== 'sent' || !order.dispatchOutcome) return null;
  return DISPATCH_COPY[order.dispatchOutcome as DispatchState]?.detail ?? null;
}

const describe = (o: PurchaseOrderListItem, today: string) =>
  `${o.supplierName} · ${ORDER_STATE[o.status] ?? o.status} del ${formatDate(o.orderDate, today)} · ${o.lineItemsCount} rig${o.lineItemsCount === 1 ? 'a' : 'he'}${o.totalAmount !== null ? ` · ${formatCurrency(o.totalAmount)}` : ''}`;

export const status: ReadAction<{ supplierId: string | null }> = {
  id: 'orders.status', kind: 'read', domain: 'ordini', roles: ['owner'],
  effects: 'Nessuno: elenca gli ordini ai fornitori ancora aperti con lo stato di invio.',
  service: 'ordering.listOrders',
  schema: z.object({ supplierId: uuid.nullable() }).strict(),
  async answer({ supplierId }, ctx) {
    const open = (await ordering.listOrders()).filter((o) => OPEN.has(o.status) && (!supplierId || o.supplierId === supplierId));
    if (open.length === 0) return [supplierId ? 'Nessun ordine aperto con questo fornitore.' : 'Nessun ordine aperto con i fornitori.'];
    return [
      `Ordini aperti (${open.length}):`,
      ...open.slice(0, 12).map((o) => {
        const sent = dispatchLine(o);
        return `• ${describe(o, ctx.today)}${o.expectedDate ? ` · consegna prevista ${formatDate(o.expectedDate, ctx.today)}` : ''}${sent ? ` — ${sent.toLowerCase()}` : ''}`;
      }),
    ];
  },
};

// ── Bozza d'ordine ───────────────────────────────────────────────────────────
const orderLine = z.object({ ingredientProductId: uuid, name: z.string(), quantity: z.number().positive().max(1_000_000), unit, unitPrice: z.number().min(0).nullable() }).strict();
type DraftPayload = { supplierId: string; supplierName: string; lines: z.infer<typeof orderLine>[]; expectedDate: string | null; target?: string };
interface DraftResolved {
  mode: 'create' | 'append';
  orderId: string | null;
  supplierId: string;
  supplierName: string;
  expectedDate: string | null;
  /** Righe COMPLETE passate al servizio. */
  lineItems: { ingredientProductId: string; quantity: string; unitSnapshot: string; unitPriceSnapshot?: string }[];
  shown: string[];
}

const toLineItem = (l: { ingredientProductId: string; quantity: number; unit: string; unitPrice: number | null }) => ({
  ingredientProductId: l.ingredientProductId, quantity: String(l.quantity), unitSnapshot: l.unit,
  ...(l.unitPrice !== null ? { unitPriceSnapshot: String(l.unitPrice) } : {}),
});

export const draftCreate: WriteAction<DraftPayload, DraftResolved> = {
  id: 'orders.draft_create', kind: 'write', domain: 'ordini', roles: ['owner'],
  effects: 'Crea una bozza d\'ordine verso un fornitore esistente, o aggiunge righe a una sua bozza. Nessuna comunicazione al fornitore.',
  service: 'ordering.createOrder / ordering.updateOrder',
  schema: z.object({
    supplierId: uuid, supplierName: z.string(), lines: z.array(orderLine).min(1).max(40), expectedDate: isoDate.nullable(),
    target: z.union([z.literal('new'), uuid]).optional(),
  }).strict(),
  async preview(payload, ctx) {
    // Fornitore e prodotti riletti dall'anagrafica dell'organizzazione: un id
    // estraneo (proposta manipolata) non passa.
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId);
    if (!supplier) return blocked('Questo fornitore non è nella tua anagrafica. Da WhatsApp non si possono aggiungere nuovi fornitori: scegline uno già presente.');
    if (supplier.connected) return blocked(`${supplier.name} è collegato a BakeryOs: l'ordine si crea dal suo catalogo condiviso, dal sito.`);
    for (const line of payload.lines) {
      const product = ctx.catalog.ingredients.find((i) => i.id === line.ingredientProductId);
      if (!product) return blocked(`«${line.name}» non è nel tuo catalogo ingredienti.`);
      if (product.unit !== line.unit) return blocked(`${product.name} è gestito in ${product.unit}: riscrivimi la quantità in ${product.unit}.`);
    }
    if (payload.expectedDate && payload.expectedDate < ctx.today) return blocked('La data di consegna è nel passato.');

    const drafts = (await ordering.listOrders()).filter((o) => o.status === 'draft' && o.supplierId === supplier.id && !o.marketplaceOrderId);
    if (drafts.length > 0 && !payload.target) {
      return {
        kind: 'choose',
        question: `Con ${supplier.name} c'è già una bozza del ${formatDate(drafts[0].orderDate, ctx.today)} (${drafts[0].lineItemsCount} rig${drafts[0].lineItemsCount === 1 ? 'a' : 'he'}). Aggiungo lì o preparo una bozza nuova?`,
        options: [
          { label: 'Aggiungi alla bozza', payload: { ...payload, target: drafts[0].id } },
          { label: 'Nuova bozza', payload: { ...payload, target: 'new' } },
        ],
      };
    }
    const shown = payload.lines.map((l) => `• ${l.name}: ${qty(l.quantity, l.unit)}${l.unitPrice !== null ? ` · ${formatCurrency(l.quantity * l.unitPrice)}` : ''}`);
    const tail = [
      ...(payload.expectedDate ? [`Consegna richiesta: ${formatDate(payload.expectedDate, ctx.today)}`] : []),
      'Resta una bozza: al fornitore non parte nulla finché non mi scrivi di inviarla.',
    ];
    if (payload.target && payload.target !== 'new') {
      const existing = await ordering.getOrder(payload.target);
      if (existing.status !== 'draft' || existing.supplierId !== supplier.id) return blocked('Quella bozza nel frattempo è cambiata (inviata o annullata): riscrivimi l\'ordine.');
      const merged = existing.lineItems.map((li) => ({ ingredientProductId: li.ingredientProductId, quantity: li.quantity, unit: li.unitSnapshot as string, unitPrice: li.unitPriceSnapshot, name: li.ingredientName }));
      const lines: string[] = [];
      for (const l of payload.lines) {
        const at = merged.findIndex((m) => m.ingredientProductId === l.ingredientProductId);
        if (at >= 0) {
          lines.push(`• ${l.name}: ${qty(merged[at].quantity, l.unit)} → ${qty(merged[at].quantity + l.quantity, l.unit)}`);
          merged[at].quantity += l.quantity;
        } else {
          lines.push(`• ${l.name}: ${qty(l.quantity, l.unit)} (nuova riga)`);
          merged.push({ ...l });
        }
      }
      return {
        kind: 'ready', title: `Bozza d'ordine a ${supplier.name}: aggiungo`, confirmLabel: 'Aggiorna bozza', lines: [...lines, ...tail],
        resolved: { mode: 'append', orderId: existing.id, supplierId: supplier.id, supplierName: supplier.name, expectedDate: payload.expectedDate ?? existing.expectedDate, lineItems: merged.map(toLineItem), shown: lines },
        state: { status: existing.status, updatedAt: existing.updatedAt, lines: existing.lineItems.map((li) => [li.ingredientProductId, li.quantity]) },
      };
    }
    return {
      kind: 'ready', title: `Bozza d'ordine a ${supplier.name}`, confirmLabel: 'Crea bozza', lines: [...shown, ...tail],
      resolved: { mode: 'create', orderId: null, supplierId: supplier.id, supplierName: supplier.name, expectedDate: payload.expectedDate, lineItems: payload.lines.map(toLineItem), shown },
      state: { drafts: drafts.map((d) => d.id) },
    };
  },
  async apply(resolved, ctx) {
    const order = resolved.mode === 'create'
      ? await ordering.createOrder({
          supplierId: resolved.supplierId, orderDate: ctx.today, expectedDate: resolved.expectedDate ?? '',
          notes: 'Bozza preparata da WhatsApp', lineItems: resolved.lineItems,
        })
      : await ordering.updateOrder(resolved.orderId!, { expectedDate: resolved.expectedDate ?? '', lineItems: resolved.lineItems });
    if (order.status !== 'draft' || order.sentAt) throw new BusinessRuleError('L\'ordine non risulta in bozza: controllalo dal sito.');
    return {
      lines: [
        `${resolved.mode === 'create' ? 'Bozza creata' : 'Bozza aggiornata'} per ${order.supplierName}:`,
        ...order.lineItems.map((li) => `• ${li.ingredientName}: ${qty(li.quantity, li.unitSnapshot)}`),
        ...(order.totalAmount !== null ? [`Totale stimato: ${formatCurrency(order.totalAmount)}`] : []),
        'Non è stata inviata. Per mandarla scrivimi «invia l\'ordine a ' + order.supplierName + '».',
      ],
    };
  },
};

// ── Riferimento a un ordine esistente ────────────────────────────────────────
const refSchema = z.object({ supplierId: uuid.nullable(), orderId: uuid.nullable() }).strict();
type RefPayload = z.infer<typeof refSchema>;

async function pick(payload: RefPayload, statuses: string[], ctx: { today: string }, verb: string) {
  const all = (await ordering.listOrders()).filter((o) => !o.marketplaceOrderId);
  const pool = all.filter((o) => statuses.includes(o.status) && (!payload.supplierId || o.supplierId === payload.supplierId) && (!payload.orderId || o.id === payload.orderId));
  if (pool.length === 1) return { order: await ordering.getOrder(pool[0].id), all };
  if (pool.length === 0) return { none: true as const, all };
  return {
    all,
    choose: {
      kind: 'choose' as const, question: `Quale ordine devo ${verb}?`,
      options: pool.slice(0, 3).map((o) => ({ label: `${o.supplierName} ${formatDate(o.orderDate).replace(/^\S+ /u, '')}`.slice(0, 20), payload: { supplierId: o.supplierId, orderId: o.id } })),
    },
  };
}

const orderLines = (order: PurchaseOrder) => order.lineItems.map((li) => `• ${li.ingredientName}: ${qty(li.quantity, li.unitSnapshot)}`);

export const send: WriteAction<RefPayload, { orderId: string; supplierName: string }> = {
  id: 'orders.send', kind: 'write', domain: 'ordini', roles: ['owner'],
  effects: 'Invia al fornitore una bozza esistente (email o consegna manuale secondo il canale del fornitore). Un ordine già inviato non riparte.',
  service: 'ordering.changeOrderStatus(sent) → begin_order_dispatch / record_order_dispatch',
  schema: refSchema,
  async preview(payload, ctx) {
    const found = await pick(payload, ['draft'], ctx, 'inviare');
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) {
      // Già inviato da un collega o da un tap precedente: si mostra l'esito registrato.
      const sent = found.all.filter((o) => o.status === 'sent' && (!payload.supplierId || o.supplierId === payload.supplierId) && (!payload.orderId || o.id === payload.orderId))
        .sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''))[0];
      if (sent && (payload.orderId || payload.supplierId)) {
        return { kind: 'done', message: `L'ordine a ${sent.supplierName} risulta già inviato${sent.sentAt ? ` il ${formatDate(sent.sentAt.slice(0, 10), ctx.today)}` : ''}${dispatchLine(sent) ? ` — ${dispatchLine(sent)!.toLowerCase()}` : ''}. Non lo invio una seconda volta.` };
      }
      return blocked('Non trovo una bozza da inviare. Prima preparala: «prepara l\'ordine per …».');
    }
    const order = found.order!;
    return {
      kind: 'ready', title: `Inviare l'ordine a ${order.supplierName}`, confirmLabel: 'Invia ordine',
      lines: [
        ...orderLines(order),
        ...(order.totalAmount !== null ? [`Totale: ${formatCurrency(order.totalAmount)}`] : []),
        ...(order.expectedDate ? [`Consegna richiesta: ${formatDate(order.expectedDate, ctx.today)}`] : []),
        'Alla conferma l\'ordine parte verso il fornitore con il canale che ha in anagrafica.',
      ],
      resolved: { orderId: order.id, supplierName: order.supplierName },
      state: { status: order.status, updatedAt: order.updatedAt, lines: order.lineItems.map((li) => [li.ingredientProductId, li.quantity]) },
    };
  },
  async apply({ orderId, supplierName }) {
    const order = await ordering.changeOrderStatus(orderId, { status: 'sent' });
    if (order.status !== 'sent') throw new BusinessRuleError('L\'ordine non risulta inviato: controllalo dal sito.');
    // L'esito è quello registrato dal gestionale, mai una consegna presunta.
    const outcome = (order.dispatchOutcome ?? 'pending') as DispatchState;
    return { lines: [`Ordine a ${supplierName}: ${DISPATCH_COPY[outcome].detail.toLowerCase()}.`, ...orderLines(order)] };
  },
};

export const cancel: WriteAction<RefPayload, { orderId: string; supplierName: string; wasSent: boolean }> = {
  id: 'orders.cancel', kind: 'write', domain: 'ordini', roles: ['owner'],
  effects: 'Annulla un ordine in bozza o inviato (stato e storico insieme). Nessun effetto sul magazzino.',
  service: 'ordering.cancelOrder',
  schema: refSchema,
  async preview(payload, ctx) {
    const found = await pick(payload, ['draft', 'sent', 'confirmed'], ctx, 'annullare');
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return blocked('Non trovo un ordine aperto da annullare.');
    const order = found.order!;
    return {
      kind: 'ready', title: `Annullare l'ordine a ${order.supplierName} (${ORDER_STATE[order.status]})`, confirmLabel: 'Annulla ordine',
      lines: [
        ...orderLines(order),
        ...(order.status !== 'draft' ? ['Era già stato inviato: l\'annullamento vale nel gestionale, il fornitore va avvisato da te.'] : []),
      ],
      resolved: { orderId: order.id, supplierName: order.supplierName, wasSent: order.status !== 'draft' },
      state: { status: order.status, updatedAt: order.updatedAt },
    };
  },
  async apply({ orderId, supplierName, wasSent }) {
    await ordering.cancelOrder(orderId, 'Annullato da WhatsApp');
    const order = await ordering.getOrder(orderId);
    if (order.status !== 'cancelled') throw new BusinessRuleError('L\'ordine non risulta annullato: controllalo dal sito.');
    return { lines: [`Ordine a ${supplierName} annullato.${wasSent ? ' Ricordati di avvisare il fornitore.' : ''}`] };
  },
};
