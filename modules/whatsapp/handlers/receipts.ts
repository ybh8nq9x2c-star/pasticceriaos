// Ricevimenti. Tre dati restano distinti: ORDINATO (riga d'ordine), DDT
// (documento) e FISICAMENTE RICEVUTO (dichiarato dal titolare). La merce entra
// solo dal goods receipt engine (createReceipt → updateLine → completeReceipt →
// RPC complete_purchase_receipt): il carico è sempre `qty_received − qty_posted`,
// quindi un parziale poi completato contabilizza soltanto il residuo.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import type { UnitOfMeasure } from '@/lib/database.types';
import * as documents from '@/modules/documents/service';
import * as receipts from '@/modules/goods-receipts/service';
import * as receiving from '@/modules/goods-receipts/document-receiving';
import type { DeliveryNoteCommand } from '@/modules/goods-receipts/document-receiving';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { canReceiveOrderInFull, orderLineResidual, overResidualText, partitionPractice } from '@/modules/goods-receipts/review';
import type { ReceiptDetail } from '@/modules/goods-receipts/types';
import { convertQty } from '@/modules/goods-receipts/units';
import * as inventory from '@/modules/inventory/service';
import * as ordering from '@/modules/ordering/service';
import { answerQty, formatDate, formatQty, ofDate } from '../language';
import { sourceCoverage, supplierQuestionText } from '../reading';
import { siteLink } from '../site-link';
import { listSharedReceiptOrders } from '@/modules/marketplace/receiving';
import { arrivalChoice, checkSharedOrder, routeArrival, sharedSummary } from './shared-arrival';
import { chooseOrder } from './choose-order';
import { planPractice, practiceLineSchema, receiptFacts } from './receiving';
import { channelLabel, WRITERS, READERS, blocked, type ActionContext, type PreviewResult, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const qty = (n: number, u: string) => `${formatQty(n)} ${u}`;
const OPEN_RECEIPT = ['draft', 'expected', 'partial', 'discrepancy'] as const;

async function openReceiptFor(orderId: string) {
  const list = await receipts.listReceipts({ status: [...OPEN_RECEIPT] });
  const found = list.find((r) => r.purchaseOrderId === orderId);
  return found ? receipts.getReceipt(found.id) : null;
}

export const query: ReadAction<Record<string, never>> = {
  id: 'receipts.query', kind: 'read', domain: 'ricevimenti', roles: READERS,
  effects: 'Nessuno: elenca gli ordini che aspettano merce e i ricevimenti ancora aperti.',
  service: 'goodsReceipts.listReceivableOrders + listReceipts',
  schema: z.object({}).strict(),
  async answer(_payload, ctx) {
    const [all, shared, open] = await Promise.all([
      receipts.listReceivableOrders(), listSharedReceiptOrders(), receipts.listReceipts({ status: [...OPEN_RECEIPT] }),
    ]);
    const prepared = new Set(shared.map(o => o.purchaseOrderId));
    const orders = all.filter(o => !prepared.has(o.id));
    if (orders.length === 0 && !shared.length && open.length === 0) return ['Nessun ordine in attesa di merce e nessun ricevimento aperto.'];
    return [
      ...(shared.length ? ['Ordini condivisi che aspettano merce', ...shared.slice(0, 6).map(o => sharedSummary(o, ctx.today))] : []),
      ...(orders.length > 0 ? ['Ordini che aspettano merce:', ...orders.slice(0, 10).map((o) => `• ${o.supplierName} ${ofDate(o.orderDate, ctx.today)} · ${o.linesCount} rig${o.linesCount === 1 ? 'a' : 'he'}${o.status === 'partial' ? ' · arrivato in parte' : ''}`)] : []),
      ...(open.length > 0 ? ['Ricevimenti aperti:', ...open.slice(0, 10).map((r) => `• ${r.supplierName ?? 'senza fornitore'} · ${r.receivedCount} di ${r.linesCount} righe compilate`)] : []),
    ];
  },
};

// ── Arrivo di una quantità su un ordine ──────────────────────────────────────
const recordSchema = z.object({
  arrivalChoice,
  orderId: uuid.nullable(), supplierId: uuid.nullable(), ingredientProductId: uuid.nullable(),
  receivedQty: z.number().positive().max(1_000_000), unit: unit.nullable(), saidExpected: z.number().positive().nullable(),
  saidExpectedUnit: unit.optional(), split: z.literal(true).optional(),
  lotNumber: z.string().max(100).nullable(), expiryDate: isoDate.nullable(), restNote: z.string().max(80).nullable(),
}).strict();
type RecordPayload = z.infer<typeof recordSchema>;
interface RecordResolved {
  repeatReview?: string; newReceipt?: boolean;
  orderId: string; supplierName: string; ingredientProductId: string; ingredientName: string;
  delivered: number; lineUnit: UnitOfMeasure; ordered: number; receivedBefore: number;
  lotNumber: string | null; expiryDate: string | null;
}

interface Candidate { orderId: string; sharedId: string | null; supplierId: string; supplierName: string; orderDate: string; ingredientProductId: string; ordered: number; received: number; unit: UnitOfMeasure }

async function candidates(): Promise<Candidate[]> {
  const [lines, orders] = await Promise.all([ordering.listOpenOrderLines(), ordering.listOrders()]);
  const byId = new Map(orders.map((o) => [o.id, o]));
  return lines.flatMap((l) => {
    const order = byId.get(l.orderId);
    if (!order) return [];
    return [{ orderId: l.orderId, sharedId: order.marketplaceOrderId, supplierId: order.supplierId, supplierName: order.supplierName, orderDate: order.orderDate, ingredientProductId: l.ingredientProductId, ordered: l.quantityOrdered, received: l.quantityReceived ?? 0, unit: l.unit }];
  }).filter((c) => c.ordered - c.received > 0.00005);
}

export const record: WriteAction<RecordPayload, RecordResolved> = {
  id: 'receipts.record', kind: 'write', domain: 'ricevimenti', roles: WRITERS,
  effects: 'Registra la quantità fisicamente arrivata su una riga d\'ordine e la carica a magazzino. Il residuo resta atteso sull\'ordine; nessun carico anticipato.',
  service: 'goodsReceipts.createReceipt(ordine) → updateLine → completeReceipt',
  schema: recordSchema,
  async preview(payload, ctx): Promise<PreviewResult<RecordResolved>> {
    const all = await candidates();
    let pool = all.filter((c) =>
      (!payload.orderId || c.orderId === payload.orderId) &&
      (!payload.supplierId || c.supplierId === payload.supplierId) &&
      (!payload.ingredientProductId || c.ingredientProductId === payload.ingredientProductId));
    if (!payload.orderId) {
      const route = await routeArrival({
        actionId: 'receipts.record', payload, supplierId: payload.supplierId, today: ctx.today,
        productIds: payload.ingredientProductId ? new Set([payload.ingredientProductId]) : undefined,
        external: pool.filter(c => !c.sharedId).map(c => `${c.supplierName} · ${formatQuantityFull(c.ordered - c.received)} ${c.unit}`),
        hasStandard: pool.some(c => !c.sharedId), separate: !!payload.ingredientProductId && !payload.split,
      });
      if (route.decision) return route.decision;
      if (route.orderId) pool = pool.filter(c => c.orderId === route.orderId);
      else if (payload.arrivalChoice === 'standard') pool = pool.filter(c => !c.sharedId);
    }
    const expectedFor = (line: Candidate) => payload.saidExpected === null ? null :
      convertQty(payload.saidExpected, payload.saidExpectedUnit ?? payload.unit ?? line.unit, line.unit);
    // «Ne aspettavo 10»: si confrontano i residui nella stessa unità.
    if (pool.length > 1 && payload.saidExpected !== null) {
      const exact = pool.filter((c) => {
        const expected = expectedFor(c);
        return expected !== null && Math.abs(c.ordered - c.received - expected) < 0.00005;
      });
      if (exact.length >= 1) pool = exact;
    }
    const name = (id: string) => ctx.catalog.ingredients.find((i) => i.id === id)?.name ?? 'prodotto';
    if (pool.length === 0) {
      if (payload.orderId || payload.arrivalChoice !== undefined) return blocked('L’ordine scelto non aspetta più questa merce. Controlla il ricevimento prima di aggiungere un altro carico.');
      if (payload.split) return blocked('Non trovo un ordine aperto per la quota indicata sull’ordine. Puoi confermare a parte la quota senza ordine.');
      if (payload.ingredientProductId) {
        return {
          kind: 'choose',
          question: `Non trovo un ordine aperto che aspetti ${name(payload.ingredientProductId)}. È merce arrivata senza ordine?`,
          options: [{ label: 'Carica senza ordine', actionId: 'receipts.record_without_order', payload: { ...payload, orderId: null } }],
        };
      }
      return blocked('Non trovo ordini aperti che aspettino merce. Dimmi quale prodotto è arrivato e quanto, ad esempio «arrivati 8 kg di burro».');
    }
    if (pool.length > 1) {
      return {
        kind: 'choose', question: [
          "Su quale ordine registro l'arrivo?",
          ...pool.slice(0, 3).map((c, i) => `${i + 1}. ${c.supplierName} ${ofDate(c.orderDate, ctx.today)} · ${name(c.ingredientProductId)} · attesi ${qty(c.ordered - c.received, c.unit)}`),
          ...(pool.length > 3 ? ['Per un altro ordine specifica anche il fornitore.'] : []),
        ].join('\n'),
        options: pool.slice(0, 3).map((c, i) => ({
          label: `${i + 1}. ${c.supplierName}`.slice(0, 20),
          payload: { ...payload, orderId: c.orderId, supplierId: c.supplierId, ingredientProductId: c.ingredientProductId },
        })),
      };
    }
    const line = pool[0];
    const review = await checkSharedOrder(line.sharedId, line.orderId, { actionId: 'receipts.record', payload: { ...payload, orderId: line.orderId } });
    if (review) return review;
    const product = ctx.catalog.ingredients.find((i) => i.id === line.ingredientProductId);
    const delivered = convertQty(payload.receivedQty, (payload.unit ?? product?.unit ?? line.unit) as UnitOfMeasure, line.unit);
    if (delivered === null) return blocked(`L'ordine è in ${line.unit}: riscrivimi la quantità arrivata in ${line.unit}.`);

    // Lavoro non confermato fatto dal sito sullo stesso ricevimento: non lo carico io.
    const open = await openReceiptFor(line.orderId);
    const pendingSite = open?.lines.filter((l) => l.qtyReceived > l.qtyPosted + 0.00005) ?? [];
    if (pendingSite.length > 0) {
      return blocked(`Sull'ordine a ${line.supplierName} c'è un ricevimento aperto dal sito con quantità non ancora confermate (${pendingSite.map((l) => l.productName ?? l.rawProductName).slice(0, 3).join(', ')}). Completalo o svuotalo dal sito: non voglio caricare quantità che non mi hai detto tu.`);
    }
    const residualBefore = line.ordered - line.received;
    const expected = expectedFor(line);
    if (payload.saidExpected !== null && expected === null) return blocked(`L’ordine è in ${line.unit}. In quale unità hai espresso la quantità attesa?`);
    const saidOther = expected !== null && Math.abs(expected - residualBefore) > 0.00005
      ? [`Mi hai detto che ne aspettavi ${qty(expected, line.unit)}, nel gestionale il residuo è ${qty(residualBefore, line.unit)}.`] : [];
    // Il residuo EFFETTIVO dell'ordine (ordinato − già arrivato in tutte le sessioni), con la regola del riepilogo del
    // sito e la tolleranza del database (`orderLineResidual`, 0,0001 come c_eps della 074). Oltre il residuo la
    // conferma sarebbe rifiutata (P0046) e non entrerebbe nulla: non si prepara, si chiede la quantità giusta.
    const facts = orderLineResidual(line, [{ qtyReceived: delivered, qtyPosted: 0, unit: line.unit }]);
    if (facts && facts.overResidual > 0) {
      // Per intero e con le sigle del riepilogo del sito, come la riga «Ricevuti …, … oltre il residuo dell'ordine».
      const full = (n: number) => `${formatQuantityFull(n)} ${UNIT_SHORT[line.unit]}`;
      const left = Math.max(0, facts.ordered - facts.alreadyArrived);
      const most = full(left);
      return {
        kind: 'ask', field: 'arrival_amount',
        question: [
          `Ordine a ${line.supplierName} ${ofDate(line.orderDate, ctx.today)}`,
          `Ordinati: ${full(facts.ordered)} · già arrivati: ${full(facts.alreadyArrived)} · restano attesi: ${most}`,
          `${name(line.ingredientProductId)} · ${overResidualText({ received: facts.inDraft, over: facts.overResidual, unit: facts.unit })}.`,
          'Così la conferma verrebbe rifiutata e non entrerebbe nulla: non la preparo.',
          'Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.',
          ...saidOther,
          `Quanto registro su quest'ordine? Al massimo ${most}.`,
        ].join('\n'),
        // Il pulsante risponde alla domanda con il residuo, nell'unità della riga d'ordine: il valore si rilegge come
        // la risposta scritta («8 kg»), senza separatore delle migliaia (`answerQty`).
        ...(most.length <= 20 ? { options: [{ label: most, value: `${answerQty(left)} ${line.unit}` }] } : {}),
        // «Quanto registro su quest'ordine?»: la risposta va su questa riga, anche se nel frattempo se ne apre un'altra.
        pin: { orderId: line.orderId, supplierId: line.supplierId, ingredientProductId: line.ingredientProductId },
      };
    }
    const repeat = await receiving.previewOrderRepeat(line.supplierId, ctx.today, line.orderId, open?.id ?? null,
      [{ ingredientProductId: line.ingredientProductId, unit: line.unit, quantity: delivered }]);
    const lines = [
      ...(repeat ? [repeat.message] : []),
      `Ordine a ${line.supplierName} ${ofDate(line.orderDate, ctx.today)}`,
      `Ordinati: ${qty(line.ordered, line.unit)} · già arrivati: ${qty(line.received, line.unit)}`,
      `Arrivati adesso: ${qty(delivered, line.unit)}`,
      facts && facts.stillToReceive > 0
        ? `Restano attesi: ${qty(facts.stillToReceive, line.unit)}${payload.restNote ? ` (${payload.restNote})` : ''} — non li carico finché non arrivano.`
        : 'Con questo arrivo la riga è completa.',
      ...saidOther,
      ...(payload.lotNumber ? [`Lotto: ${payload.lotNumber}`] : []),
      ...(payload.expiryDate ? [`Scadenza: ${formatDate(payload.expiryDate)}`] : []),
      ...(line.received > 0 && !payload.lotNumber && !payload.expiryDate ? ['Per questa consegna non hai indicato lotto e scadenza.'] : []),
    ];
    return {
      kind: 'ready', title: `Arrivo di ${name(line.ingredientProductId)}`, confirmLabel: repeat ? 'È un’altra consegna' : `Registra ${qty(delivered, line.unit)}`.slice(0, 20), lines,
      resolved: {
        repeatReview: repeat?.review, newReceipt: !open,
        orderId: line.orderId, supplierName: line.supplierName, ingredientProductId: line.ingredientProductId, ingredientName: name(line.ingredientProductId),
        delivered, lineUnit: line.unit, ordered: line.ordered, receivedBefore: line.received, lotNumber: payload.lotNumber, expiryDate: payload.expiryDate,
      },
      // Se un collega riceve nel frattempo, «già arrivati» cambia e il riepilogo non vale più.
      state: { received: line.received, ordered: line.ordered, repeat: repeat?.review },
    };
  },
  async apply(resolved) {
    const receiptId = await receipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: resolved.orderId });
    const detail = await receipts.getReceipt(receiptId);
    if (detail.lines.some((l) => l.qtyReceived > l.qtyPosted + 0.00005)) {
      throw new BusinessRuleError('Nel frattempo qualcuno ha compilato il ricevimento dal sito: non ho caricato nulla. Controlla il ricevimento aperto.');
    }
    const line = detail.lines.find((l) => l.productId === resolved.ingredientProductId && l.orderLineItemId !== null);
    if (!line) throw new BusinessRuleError('Il ricevimento dell\'ordine non ha più una riga per questo prodotto: controllalo dal sito.');
    const inLineUnit = convertQty(resolved.delivered, resolved.lineUnit, line.unit);
    if (inLineUnit === null) throw new BusinessRuleError('Unità della riga non convertibile.');
    // Controllo del server: il residuo può essere cambiato dopo il riepilogo (un collega ha ricevuto dal sito). Oltre
    // il residuo il database rifiuterebbe comunque il carico (P0046): ci si ferma prima di scrivere la riga.
    const ordered = line.orderLineItemId ? detail.orderLines[line.orderLineItemId] : undefined;
    const now = ordered ? orderLineResidual(ordered, [{ qtyReceived: line.qtyPosted + inLineUnit, qtyPosted: line.qtyPosted, unit: line.unit }]) : null;
    if (now && now.overResidual > 0) {
      throw new BusinessRuleError(`Nel frattempo il residuo dell'ordine è cambiato: ${resolved.ingredientName} · ${overResidualText({ received: now.inDraft, over: now.overResidual, unit: now.unit })}. Non ho caricato nulla: riscrivimi l'arrivo con la quantità giusta.`);
    }
    if (!now || Math.abs(now.alreadyArrived - resolved.receivedBefore) > 0.00005) {
      throw new BusinessRuleError('Nel frattempo il residuo dell’ordine è cambiato. Controlla il ricevimento prima di confermare.');
    }
    const arrival = { lineId: line.id, qtyArrived: inLineUnit, seenPosted: line.qtyPosted };
    if (line.qtyPosted > 0) {
      await receipts.addOrderArrival({ ...arrival, lotNumber: resolved.lotNumber, expiryDate: resolved.expiryDate });
    } else {
      await receipts.updateLine({
        ...arrival,
        ...(resolved.lotNumber ? { lotNumber: resolved.lotNumber } : {}), ...(resolved.expiryDate ? { expiryDate: resolved.expiryDate } : {}),
      });
    }
    await receipts.completeReceipt(receiptId, resolved.repeatReview, resolved.newReceipt);

    // Esito verificato sull'ordine e sul magazzino riletti.
    const order = await ordering.getOrder(resolved.orderId);
    const orderLine = order.lineItems.find((li) => li.ingredientProductId === resolved.ingredientProductId);
    const receivedNow = orderLine?.quantityReceived ?? 0;
    if (receivedNow < resolved.receivedBefore + resolved.delivered - 0.0005) {
      throw new BusinessRuleError('Il carico non risulta sull\'ordine: controlla il ricevimento dal sito prima di riprovare.');
    }
    const level = await inventory.getLevelForIngredient(resolved.ingredientProductId);
    const residual = Math.round((resolved.ordered - receivedNow) * 10000) / 10000;
    return {
      lines: [
        `${resolved.ingredientName}: ${qty(resolved.delivered, resolved.lineUnit)} caricati a magazzino.`,
        `Ordine a ${resolved.supplierName}: arrivati ${qty(receivedNow, resolved.lineUnit)} di ${qty(resolved.ordered, resolved.lineUnit)}${residual > 0 ? ` · restano attesi ${qty(residual, resolved.lineUnit)}` : ' · riga completa'}.`,
        ...(level ? [`Adesso in magazzino: ${qty(level.currentQuantity, level.unit)}.`] : []),
      ],
    };
  },
};

// ── Merce arrivata senza ordine ──────────────────────────────────────────────
interface LooseResolved { repeatReview?: string; ingredientProductId: string; name: string; quantity: number; unit: UnitOfMeasure; supplierId: string | null; lotNumber: string | null; expiryDate: string | null; before: number | null }
export const recordWithoutOrder: WriteAction<RecordPayload, LooseResolved> = {
  id: 'receipts.record_without_order', kind: 'write', domain: 'ricevimenti', roles: WRITERS,
  effects: 'Apre un ricevimento senza ordine per un prodotto già a catalogo e carica la quantità a magazzino. Nessun fornitore nuovo.',
  service: 'goodsReceipts.createReceipt → addManualLine → completeReceipt',
  schema: recordSchema,
  async preview(payload, ctx) {
    const product = ctx.catalog.ingredients.find((i) => i.id === payload.ingredientProductId);
    if (!product) return blocked('Dimmi quale prodotto del tuo catalogo è arrivato.');
    const quantity = convertQty(payload.receivedQty, (payload.unit ?? product.unit) as UnitOfMeasure, product.unit);
    if (quantity === null) return blocked(`${product.name} è gestito in ${product.unit}: riscrivimi la quantità in ${product.unit}.`);
    // Fornitore: solo quello già in anagrafica per il prodotto (o nessuno).
    // La quota senza ordine può provenire da una consegna diversa. Non le attribuisco
    // il fornitore abituale del prodotto se il messaggio ha indicato soltanto le quote.
    const supplierId = payload.supplierId ?? (payload.split ? null : product.supplierId);
    const supplier = ctx.catalog.suppliers.find((s) => s.id === supplierId) ?? null;
    const level = await inventory.getLevelForIngredient(product.id);
    const before = level?.currentQuantity ?? null;
    const repeat = await receiving.previewManualRepeat(supplier?.id ?? null, ctx.today, product.id, product.unit, quantity);
    return {
      kind: 'ready', title: `Arrivo senza ordine · ${product.name}`,
      confirmLabel: repeat ? 'È un’altra consegna' : `Carica ${qty(quantity, product.unit)}`.slice(0, 20),
      lines: [
        ...(repeat ? [repeat.message] : []),
        `Arrivati: ${qty(quantity, product.unit)}${supplier ? ` · fornitore ${supplier.name}` : ' · senza fornitore indicato'}`,
        ...(before !== null && !payload.split ? [`Magazzino: prima ${qty(before, product.unit)}, dopo ${qty(Math.round((before + quantity) * 10000) / 10000, product.unit)}`] : []),
        ...(payload.lotNumber ? [`Lotto: ${payload.lotNumber}`] : []),
        'È un\'entrata di merce, non un conteggio.',
      ],
      resolved: { repeatReview: repeat?.review, ingredientProductId: product.id, name: product.name, quantity, unit: product.unit, supplierId: supplier?.id ?? null, lotNumber: payload.lotNumber, expiryDate: payload.expiryDate, before: payload.split ? null : before },
      // Nel carico diviso si conferma solo l'incremento. Il saldo corrente è riletto a ogni
      // anteprima e verificato dopo l’applicazione, anche se la parte sull’ordine è già entrata.
      state: { ...(payload.split ? {} : { before }), repeat: repeat?.review },
    };
  },
  async apply(resolved, ctx) {
    const before = resolved.before ?? (await inventory.getLevelForIngredient(resolved.ingredientProductId))?.currentQuantity ?? 0;
    const receiptId = await receipts.createReceipt({ mode: 'bakery', supplierId: resolved.supplierId ?? '', purchaseOrderId: '', notes: `Arrivo senza ordine registrato da ${channelLabel(ctx)}` });
    await receipts.addManualLine({
      receiptId, productId: resolved.ingredientProductId, rawProductName: resolved.name, qtyReceived: resolved.quantity, unit: resolved.unit,
      lotNumber: resolved.lotNumber ?? '', expiryDate: resolved.expiryDate ?? '',
    });
    await receipts.completeReceipt(receiptId, resolved.repeatReview, true);
    const level = await inventory.getLevelForIngredient(resolved.ingredientProductId);
    if (!level || level.currentQuantity < before + resolved.quantity - 0.0005) {
      throw new BusinessRuleError('Il carico non risulta a magazzino: controlla il ricevimento dal sito prima di riprovare.');
    }
    return { lines: [`${resolved.name}: ${qty(resolved.quantity, resolved.unit)} caricati a magazzino (senza ordine).`, ...(level ? [`Adesso in magazzino: ${qty(level.currentQuantity, level.unit)}.`] : [])] };
  },
};

// ── Ordine arrivato per intero / apertura del ricevimento ───────────────────
const refSchema = z.object({ arrivalChoice, supplierId: uuid.nullable(), orderId: uuid.nullable() }).strict();
type RefPayload = z.infer<typeof refSchema>;

async function pickReceivable(payload: RefPayload, today: string, verb: string, actionId: string) {
  let pool = (await receipts.listReceivableOrders()).filter((o) => (!payload.supplierId || o.supplierId === payload.supplierId) && (!payload.orderId || o.id === payload.orderId));
  const photo = actionId === 'receipts.open_from_document';
  if (!payload.orderId) {
    const route = await routeArrival({
      external: pool.filter(o => !o.marketplaceOrderId).map(o => `${o.supplierName} ${ofDate(o.orderDate, today)}`),
      actionId, payload, supplierId: payload.supplierId, today, hasStandard: pool.some(o => !o.marketplaceOrderId), separate: photo,
    });
    if (route.decision) return { issue: route.decision };
    if (route.orderId) pool = pool.filter(o => o.id === route.orderId);
    else if (payload.arrivalChoice === 'standard') pool = pool.filter(o => !o.marketplaceOrderId);
    else if (payload.arrivalChoice === 'separate' && photo) return { none: true as const };
  }
  if (pool.length === 0) {
    if (payload.orderId || payload.arrivalChoice !== undefined) return { issue: blocked('L’ordine scelto non è più aperto. Controlla la consegna in Ricevimenti.') };
    return { none: true as const };
  }
  if (pool.length > 1) {
    return { issue: await chooseOrder(pool, `Quale ordine devo ${verb}?`, today, (o) => ({ ...payload, supplierId: o.supplierId, orderId: o.id })) };
  }
  const order = await ordering.getOrder(pool[0].id);
  const review = await checkSharedOrder(order.marketplaceOrderId, order.id, { actionId, payload: { ...payload, orderId: order.id } });
  if (review) return { issue: review };
  return { order };
}

export const receiveAll: WriteAction<RefPayload, { orderId: string; supplierName: string; repeatReview?: string; expected: { name: string; residual: number; unit: string }[] }> = {
  id: 'receipts.receive_all', kind: 'write', domain: 'ricevimenti', roles: WRITERS,
  effects: 'Registra come arrivato tutto il residuo di un ordine e lo carica a magazzino (una sola volta, anche se ripetuto).',
  service: 'goodsReceipts.receiveOrderInFull',
  schema: refSchema,
  async preview(payload, ctx) {
    const found = await pickReceivable(payload, ctx.today, 'segnare come arrivato', 'receipts.receive_all');
    if (found.issue) return found.issue;
    if ('none' in found) return { kind: 'done', message: 'Non ci sono ordini che aspettano merce: se era già stato ricevuto, il carico è già a magazzino.' };
    const order = found.order!;
    const expected = order.lineItems.map((li) => ({ ingredientProductId: li.ingredientProductId, name: li.ingredientName, residual: Math.round((li.quantity - li.quantityReceived) * 10000) / 10000, unit: li.unitSnapshot })).filter((l) => l.residual > 0);
    if (expected.length === 0) return { kind: 'done', message: `L'ordine a ${order.supplierName} risulta già arrivato per intero.` };
    const open = await openReceiptFor(order.id);
    if (open && !canReceiveOrderInFull(open.lines, order.lineItems)) {
      const link = siteLink(`/receipts/${open.id}`);
      return blocked(`Il ricevimento di ${order.supplierName} ha righe da verificare. Controlla le quantità nell’app prima del carico. ${link ?? 'Apri Magazzino › Ricevimenti.'}`);
    }
    const repeat = await receiving.previewOrderRepeat(order.supplierId, ctx.today, order.id, open?.id ?? null,
      expected.map(l => ({ ingredientProductId: l.ingredientProductId, unit: l.unit, quantity: l.residual })));
    return {
      kind: 'ready', title: `Tutto arrivato · ordine a ${order.supplierName}`, confirmLabel: repeat ? 'È un’altra consegna' : 'Registra tutto',
      lines: [...(repeat ? [repeat.message] : []), ...expected.map((l) => `• ${l.name}: ${qty(l.residual, l.unit)}`), 'Alla conferma carico a magazzino queste quantità (il residuo dell\'ordine).'],
      resolved: { orderId: order.id, supplierName: order.supplierName, expected, repeatReview: repeat?.review },
      state: { status: order.status, lines: order.lineItems.map((li) => [li.ingredientProductId, li.quantityReceived]), repeat: repeat?.review },
    };
  },
  async apply({ orderId, supplierName, expected, repeatReview }) {
    await receipts.receiveOrderInFull(orderId, repeatReview);
    const order = await ordering.getOrder(orderId);
    const open = order.lineItems.filter((li) => li.quantity - li.quantityReceived > 0.00005);
    return {
      lines: [
        open.length === 0 ? `Ordine a ${supplierName}: tutto caricato a magazzino.` : `Ordine a ${supplierName}: caricato, ma ${open.length} rig${open.length === 1 ? 'a resta aperta' : 'he restano aperte'} (da sistemare dal sito).`,
        ...expected.map((l) => `• ${l.name}: ${qty(l.residual, l.unit)}`),
      ],
    };
  },
};

export const open: WriteAction<RefPayload, { orderId: string; supplierName: string }> = {
  id: 'receipts.open', kind: 'write', domain: 'ricevimenti', roles: WRITERS,
  effects: 'Apre (o ritrova) il ricevimento di un ordine con le righe del residuo. Nessun movimento di magazzino.',
  service: 'goodsReceipts.createReceipt(ordine)',
  schema: refSchema,
  async preview(payload, ctx) {
    const found = await pickReceivable(payload, ctx.today, 'aprire in ricevimento', 'receipts.open');
    if (found.issue) return found.issue;
    if ('none' in found) return blocked('Non trovo un ordine inviato che aspetti merce.');
    const order = found.order!;
    const existing = await openReceiptFor(order.id);
    if (existing) return { kind: 'done', message: `Il ricevimento dell'ordine a ${order.supplierName} è già aperto (${existing.lines.length} righe). Dimmi cosa è arrivato.` };
    return {
      kind: 'ready', title: `Aprire il ricevimento · ordine a ${order.supplierName}`, confirmLabel: 'Apri ricevimento',
      lines: [...order.lineItems.map((li) => `• ${li.ingredientName}: attesi ${qty(Math.max(li.quantity - li.quantityReceived, 0), li.unitSnapshot)}`), 'Nessun carico a magazzino: le quantità arrivate me le dici tu.'],
      resolved: { orderId: order.id, supplierName: order.supplierName }, state: { status: order.status },
    };
  },
  async apply({ orderId, supplierName }) {
    const receiptId = await receipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: orderId });
    const detail = await receipts.getReceipt(receiptId);
    return { lines: [`Ricevimento aperto per l'ordine a ${supplierName}: ${detail.lines.length} righe, nessun carico a magazzino.`, 'Dimmi cosa è arrivato, ad esempio «arrivati 8 kg di burro», oppure «è arrivato tutto».'] };
  },
};

// ── Ricevimento aperto da una foto del DDT ───────────────────────────────────
const lotSchema = z.object({ ingredientProductId: uuid.nullable(), name: z.string().max(200), lotNumber: z.string().max(100).nullable(), unreadable: z.boolean() }).strict();
const fromDocSchema = z.object({
  arrivalChoice,
  supplierId: uuid.nullable(), supplierSaid: z.string().max(200).nullable(), orderId: uuid.nullable(), lots: z.array(lotSchema).max(80),
  // Numero e data letti sul DDT: l'identità con cui lo si riconosce se torna in un altro file (091).
  number: z.string().max(100).nullable().optional(), date: isoDate.nullable().optional(),
  // Il numero c'è sul foglio ma la foto lo taglia: si chiede, perché è l'identità del documento.
  numberOpen: z.boolean().optional(),
  // 4C — la lettura già fatta, riga per riga, e gli avvisi di riga incerta che non si collocano.
  lines: z.array(practiceLineSchema).max(120).optional(),
  unplaced: z.array(z.string().max(120)).max(5).optional(),
}).strict();
type FromDocPayload = z.infer<typeof fromDocSchema>;
interface FromDocResolved {
  supplierId: string; supplierName: string; orderId: string | null; number: string | null; date: string | null; lots: { ingredientProductId: string; lotNumber: string }[];
  /** 4C — la pratica del DDT sul ricevimento dell'ordine (righe del documento, nessuna quantità arrivata). */
  practice?: DeliveryNoteCommand;
}
const EPS = 0.00005;
/** Una quantità in bozza non ancora a magazzino: chi l'ha scritta la conferma dall'app. */
const hasDraft = (receipt: ReceiptDetail | null) => !!receipt?.lines.some((l) => l.qtyReceived > l.qtyPosted + EPS);
/** Indirizzo della pratica nell'app: si apre sulla prima differenza, calcolata dalla pagina. */
const practiceLink = (receiptId: string) => siteLink(`/receipts/${receiptId}?differenze=1`);

/** Allega la foto al ricevimento: il documento già in archivio (stesso file o stessa identità), altrimenti il file. Non lancia. */
async function attachPhoto(receiptId: string, resolved: FromDocResolved, ctx: ActionContext): Promise<boolean> {
  try {
    const before = await receipts.getReceipt(receiptId);
    if (before.sourceDocument) return !!before.sourceDocument.storagePath;
    const twins = await documents.findDocumentTwins({ sha: ctx.source!.sha256, supplierId: resolved.supplierId, documentType: 'delivery_note', number: resolved.number, date: resolved.date });
    const twin = twins.find((t) => t.relation === 'same_file') ?? twins.find((t) => t.relation === 'same_identity') ?? null;
    if (twin) return (await receiving.attachDocumentToReceipt(receiptId, twin.id)) && !!twin.storagePath;
    await receipts.attachReceiptDocument({ receiptId }, await ctx.source!.file());
    return !!(await receipts.getReceipt(receiptId)).sourceDocument?.storagePath;
  } catch {
    return false;
  }
}

export const openFromDocument: WriteAction<FromDocPayload, FromDocResolved> = {
  // Ripresa dopo un'interruzione: la pratica passa dalla RPC con la chiave della proposta (stesso esito), la foto
  // già allegata non si riallega; senza righe lette lo stesso file è riconosciuto come DDT già acquisito.
  id: 'receipts.open_from_document', kind: 'write', domain: 'ricevimenti', roles: WRITERS, idempotent: true,
  effects: 'Apre il ricevimento dell\'ordine, allega la foto del DDT e annota i lotti letti. Con ordine, righe lette e data apre la pratica per differenze: ogni riga porta ciò che riporta il DDT, nessuna quantità arrivata. Un DDT già acquisito (stesso file, o stesso fornitore, numero e data) riporta al ricevimento di allora senza aprirne un secondo. Nessun movimento di magazzino: la foto non è un carico.',
  service: 'goodsReceipts.acquireDocument(photo) | receiveDeliveryNote(pratica, quantità null) + updateLine(lotto)',
  schema: fromDocSchema,
  async preview(payload, ctx) {
    if (!ctx.source) return blocked('Per aprire un ricevimento dal DDT mi serve la foto del documento.');
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId);
    if (!supplier) {
      return {
        kind: 'ask', field: 'supplier',
        question: `${supplierQuestionText(ctx.source.text, payload.supplierSaid, ctx.catalog)} Da questa chat non si possono aggiungere nuovi fornitori: scrivimi il nome di un fornitore già presente.`,
      };
    }
    const missing = payload.lots.findIndex((l) => l.unreadable && l.lotNumber === null);
    if (missing >= 0) {
      const sure = payload.lots.filter((l) => l.lotNumber !== null).length;
      return {
        kind: 'ask', field: 'lot', index: missing,
        question: `Ho letto ${sure} lott${sure === 1 ? 'o' : 'i'} su ${payload.lots.length} righe. Per «${payload.lots[missing].name}» il lotto non si legge: scrivimelo, oppure tocca «Senza lotto».`,
        options: [{ label: 'Senza lotto', value: 'senza lotto' }],
      };
    }
    if (payload.numberOpen && !payload.number) {
      return {
        kind: 'ask', field: 'number',
        question: 'Il numero di questo DDT nella foto non si legge per intero: non uso il pezzo che si vede. Scrivimelo com\'è stampato, oppure tocca «Senza numero».',
        options: [{ label: 'Senza numero', value: 'senza numero' }],
      };
    }
    const found = await pickReceivable(payload, ctx.today, 'aprire in ricevimento', 'receipts.open_from_document');
    if (found.issue) return found.issue;
    const order = 'order' in found ? found.order! : null;
    const existing = order ? await openReceiptFor(order.id) : null;
    if (existing?.sourceDocument) {
      const link = practiceLink(existing.id);
      return { kind: 'done', message: `Per l'ordine a ${supplier.name} c'è già un ricevimento aperto con il DDT allegato. Dimmi cosa è arrivato${link ? `, oppure riprendilo nell'app: ${link}` : '.'}` };
    }
    // DDT già acquisito (stesso file, o stesso fornitore, numero e data) con un ricevimento valido:
    // lo si dice subito, senza proporre un'apertura che non avverrebbe.
    const twins = await documents.findDocumentTwins({
      sha: ctx.source.sha256, supplierId: supplier.id, documentType: 'delivery_note', number: payload.number ?? null, date: payload.date ?? null,
    });
    for (const twin of twins) {
      const live = (await documents.getDocumentLinks(twin.id)).receipts.filter((r) => r.status !== 'cancelled');
      const last = live[live.length - 1];
      if (!last) continue;
      const closed = last.status === 'completed' || last.status === 'partial';
      return {
        kind: 'done',
        message: [
          `Questo DDT${twin.documentNumber ? ` n. ${twin.documentNumber}` : ''} di ${supplier.name} era già stato acquisito (${twin.relation === 'same_file' ? 'è lo stesso file' : 'stesso fornitore, numero e data'}): non apro un secondo ricevimento.`,
          closed ? 'Il suo ricevimento è già registrato a magazzino: non carico nulla una seconda volta.' : 'Il suo ricevimento è ancora aperto. Dimmi cosa è arrivato.',
        ].join('\n'),
      };
    }
    const lots = payload.lots.filter((l): l is typeof l & { ingredientProductId: string; lotNumber: string } => !!l.ingredientProductId && !!l.lotNumber);
    // 4C — con le righe lette e un ordine che le aspetta: la pratica per differenze, sul ricevimento dell'ordine.
    if (order && payload.lines?.length && payload.date) {
      if (hasDraft(existing)) {
        const link = practiceLink(existing!.id);
        return { kind: 'done', message: `Per l'ordine a ${supplier.name} c'è già un ricevimento aperto con quantità in bozza non ancora confermate: non ci scrivo sopra le righe del DDT. Completalo dall'app${link ? `: ${link}` : ' (Magazzino › Ricevimenti)'}.` };
      }
      const plan = await planPractice({
        supplierId: supplier.id, number: payload.number ?? null, date: payload.date, lines: payload.lines, unplaced: payload.unplaced ?? [],
        order, receipt: existing, incomplete: sourceCoverage(ctx.source.text, ctx.source.issues) === 'partial',
      });
      if ('elsewhere' in plan) {
        const link = practiceLink(plan.elsewhere.id);
        return { kind: 'done', message: `Questo DDT${payload.number ? ` n. ${payload.number}` : ''} è già su un altro ricevimento di ${supplier.name}: non ne apro un secondo.${link ? ` Lo trovi qui: ${link}` : ''}` };
      }
      if (hasDraft(plan.receipt)) {
        const link = practiceLink(plan.receipt!.id);
        return { kind: 'done', message: `Il ricevimento di questo DDT ha quantità in bozza non ancora confermate: non ci riscrivo sopra. Completalo dall'app${link ? `: ${link}` : ''}.` };
      }
      // Nell'ordine in cui le mostrerà il ricevimento (righe d'ordine per nome d'ingrediente, come
      // open_receipt_for_order): la prima del riepilogo è la prima che l'app apre.
      const differences = plan.rows.filter((r) => r.check?.kind === 'difference')
        .sort((a, b) => (a.product ?? a.description).localeCompare(b.product ?? b.description, 'it'));
      const same = plan.rows.filter((r) => r.check?.kind === 'as_document').length;
      return {
        kind: 'ready', title: `Aprire il ricevimento da DDT${payload.number ? ` n. ${payload.number}` : ''} · ${supplier.name}`, confirmLabel: 'Apri ricevimento',
        lines: [
          `Ordine ${ofDate(order.orderDate, ctx.today)} · DDT di ${plan.rows.length} rig${plan.rows.length === 1 ? 'a' : 'he'}: ${same} come l'ordine, ${differences.length} da guardare.`,
          ...differences.slice(0, 6).map((r) => `• ${r.product ?? r.description}: ${r.check!.kind === 'difference' ? r.check!.why.join('; ') : ''}`),
          ...(differences.length > 6 ? [`…e altre ${differences.length - 6}`] : []),
          `Allego la foto del DDT${lots.length > 0 ? ` e annoto ${lots.length} lott${lots.length === 1 ? 'o' : 'i'} sulle righe` : ''}; per ogni riga resta ciò che riporta il documento.`,
          'Nessun carico a magazzino: la foto del DDT non è merce arrivata. Le differenze le controlli nell\'app, con la foto; ciò che è arrivato lo confermi tu.',
        ],
        resolved: {
          supplierId: supplier.id, supplierName: supplier.name, orderId: order.id, number: payload.number ?? null, date: payload.date,
          lots: lots.map((l) => ({ ingredientProductId: l.ingredientProductId, lotNumber: l.lotNumber })), practice: plan.command,
        },
        state: { order: order.id, status: order.status, lines: order.lineItems.map((li) => [li.id, li.quantityReceived]), receipt: receiptFacts(plan.receipt) },
      };
    }
    return {
      kind: 'ready', title: `Aprire il ricevimento da DDT${payload.number ? ` n. ${payload.number}` : ''} · ${supplier.name}`, confirmLabel: 'Apri ricevimento',
      lines: [
        order ? `Ordine ${ofDate(order.orderDate, ctx.today)}: ${order.lineItems.map((li) => `${li.ingredientName} ${qty(Math.max(li.quantity - li.quantityReceived, 0), li.unitSnapshot)}`).join(', ')}` : payload.arrivalChoice === 'separate' ? `Apro un ricevimento senza ordine per ${supplier.name}.` : `Nessun ordine aperto con ${supplier.name}: apro un ricevimento senza ordine.`,
        `Allego la foto del DDT${lots.length > 0 ? ` e annoto ${lots.length} lott${lots.length === 1 ? 'o' : 'i'} sulle righe` : ''}.`,
        'Nessun carico a magazzino: la foto del DDT non è merce arrivata. Le quantità me le dici tu.',
      ],
      resolved: { supplierId: supplier.id, supplierName: supplier.name, orderId: order?.id ?? null, number: payload.number ?? null, date: payload.date ?? null, lots: lots.map((l) => ({ ingredientProductId: l.ingredientProductId, lotNumber: l.lotNumber })) },
      state: { order: order?.id ?? null, status: order?.status ?? null },
    };
  },
  async apply(resolved, ctx) {
    if (resolved.practice) return applyPractice(resolved, resolved.practice, ctx);
    const file = await ctx.source!.file();
    const result = await receipts.acquireDocument({
      mode: 'bakery', kind: 'photo', supplierId: resolved.supplierId, purchaseOrderId: resolved.orderId ?? '',
      ddtNumber: resolved.number, ddtDate: resolved.date,
    }, file);
    const detail = await receipts.getReceipt(result.receiptId);
    if (result.duplicate) {
      // DDT già acquisito: si torna al ricevimento di allora. Niente di nuovo, nessun lotto riscritto.
      const closed = detail.status === 'completed' || detail.status === 'partial';
      return {
        lines: [
          `Questo DDT era già stato acquisito (${result.duplicate.reason === 'same_file' ? 'è lo stesso file' : 'stesso fornitore, numero e data'}): non apro un secondo ricevimento.`,
          closed
            ? `Il ricevimento di ${resolved.supplierName} è già stato registrato a magazzino: non carico nulla una seconda volta.`
            : `Il ricevimento di ${resolved.supplierName} è ancora aperto, ${detail.lines.length} righe. Dimmi cosa è arrivato: «arrivati 8 kg di burro» oppure «è arrivato tutto».`,
          'Nessun movimento di magazzino.',
        ],
      };
    }
    let noted = 0;
    for (const lot of resolved.lots) {
      const line = detail.lines.find((l) => l.productId === lot.ingredientProductId && !l.lotNumber);
      if (!line) continue;
      await receipts.updateLine({ lineId: line.id, lotNumber: lot.lotNumber });
      noted++;
    }
    return {
      lines: [
        `Ricevimento aperto per ${resolved.supplierName}: ${detail.lines.length} righe, ${result.archived ? 'foto del DDT allegata' : 'ATTENZIONE: la foto non è stata archiviata, riallegala dal sito'}${noted > 0 ? `, ${noted} lott${noted === 1 ? 'o annotato' : 'i annotati'}` : ''}.`,
        'Nessun movimento di magazzino. Dimmi cosa è arrivato: «arrivati 8 kg di burro» oppure «è arrivato tutto».',
      ],
    };
  },
};

/**
 * 4C — Apre la pratica: le righe del DDT sul ricevimento dell'ordine (RPC receive_delivery_note, tutte le
 * quantità null: nulla si carica), poi la foto allegata e i lotti annotati. La RPC carica ogni bozza del
 * ricevimento: se nel frattempo dall'app ne è stata scritta una, non si scrive nulla.
 */
async function applyPractice(resolved: FromDocResolved, command: DeliveryNoteCommand, ctx: ActionContext) {
  const current = command.receiptId ? await receipts.getReceipt(command.receiptId) : resolved.orderId ? await openReceiptFor(resolved.orderId) : null;
  if (hasDraft(current)) {
    const link = practiceLink(current!.id);
    return { lines: [`Nel frattempo sul ricevimento di ${resolved.supplierName} sono state segnate quantità in bozza: non ho scritto nulla. Completalo dall'app${link ? `: ${link}` : ''}.`, 'Nessun movimento di magazzino.'] };
  }
  const { outcome, receipt } = await receiving.receiveDeliveryNote(command, ctx.requestKey);
  if (!receipt || outcome.posted.length > 0) throw new BusinessRuleError('La pratica del DDT non risulta aperta come previsto: controlla il ricevimento dall\'app prima di riprovare.');
  const archived = await attachPhoto(receipt.id, resolved, ctx);
  let noted = 0;
  const lined = await receipts.getReceipt(receipt.id);
  for (const lot of resolved.lots) {
    const line = lined.lines.find((l) => l.productId === lot.ingredientProductId && !l.lotNumber);
    if (!line) continue;
    await receipts.updateLine({ lineId: line.id, lotNumber: lot.lotNumber });
    noted++;
  }
  const detail = await receipts.getReceipt(receipt.id);
  const units = new Map((await receipts.listCatalogForPicker()).map((p) => [p.id, p.unit] as const));
  const practice = partitionPractice(detail.lines, detail.orderLines, units);
  const differences = practice?.differences ?? [];
  const same = practice?.asDocument.length ?? 0;
  const name = (l: { productName: string | null; rawProductName: string }) => l.productName ?? l.rawProductName;
  const link = practiceLink(receipt.id);
  return {
    lines: [
      `Ricevimento aperto per ${resolved.supplierName}: ${detail.lines.length} righe, ${archived ? 'foto del DDT allegata' : 'ATTENZIONE: la foto non è stata archiviata, riallegala dall\'app'}${noted > 0 ? `, ${noted} lott${noted === 1 ? 'o annotato' : 'i annotati'}` : ''}.`,
      'Nessun movimento di magazzino: la foto del DDT non è merce arrivata.',
      ...(differences.length > 0
        ? [`Da guardare (${differences.length}): ${differences.slice(0, 4).map((d) => `${name(d.line)} — ${d.check.why.join('; ')}`).join(' · ')}${differences.length > 4 ? ` · e altre ${differences.length - 4}` : ''}.`]
        : ['Nessuna differenza fra DDT e ordine.']),
      ...(same > 0 ? [`Come sul DDT (${same}): nell'app le confermi con un tocco, dopo averle controllate.`] : []),
      link ? `${differences.length > 0 ? 'Apri la prima differenza' : 'Apri la pratica'}: ${link}` : 'La trovi nell\'app in Magazzino › Ricevimenti.',
    ],
  };
}
