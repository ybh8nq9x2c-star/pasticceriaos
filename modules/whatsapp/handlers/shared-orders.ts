// Ordini ai fornitori COLLEGATI a BakeryOs: nascono dal catalogo condiviso del
// fornitore (voci e prezzi suoi) e, alla conferma, gli arrivano subito sul suo
// BakeryOs. Non esiste una bozza intermedia: è lo stesso gesto del sito
// («Nuovo ordine» → place_marketplace_order, crea e invia in una transazione).
// Il fornitore è SEMPRE uno già in anagrafica e già collegato: da qui non si
// collega, non si crea e non si modifica nessun fornitore.
import { businessDayOf } from '@/lib/business-calendar';
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { formatUnitPrice } from '@/lib/price-format';
import { formatCurrency } from '@/lib/utils';
import * as marketplace from '@/modules/marketplace/service';
import { ORDER_STATUS_LABELS, type MarketplaceOrderStatus, type MarketplaceOrderSummary } from '@/modules/marketplace/types';
import { channelLabel, WRITERS, blocked, type ActionContext, type WriteAction } from '../contract';
import type { SupplierRef } from '../frames';
import { formatDate, formatQty, ofDate } from '../language';
import { describeLeft, matchSharedOrder, type SharedOrderLine } from '../shared-order';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const qty = (n: number, u: string) => `${formatQty(n)} ${u}`;
const euro = (n: number) => `€${formatCurrency(n)}`;
const products = (n: number) => `${n} prodott${n === 1 ? 'o' : 'i'}`;

/** In viaggio verso la pasticceria: il fornitore lo vede o lo sta lavorando. */
const IN_PROGRESS = new Set<MarketplaceOrderStatus>(['submitted', 'accepted', 'in_preparation', 'shipped']);
export const sharedState = (status: MarketplaceOrderStatus) => ORDER_STATUS_LABELS[status].toLowerCase();

export const connectedSupplier = (ctx: ActionContext, supplierId: string | null): (SupplierRef & { connectionId: string; supplierOrgId: string }) | null => {
  const s = supplierId ? ctx.catalog.suppliers.find((x) => x.id === supplierId) : undefined;
  return s && s.connected && s.connectionId && s.supplierOrgId ? { ...s, connectionId: s.connectionId, supplierOrgId: s.supplierOrgId } : null;
};

/**
 * Ordini condivisi ancora aperti dal lato della pasticceria: quelli in corso e
 * quelli che il fornitore segna consegnati ma non sono ancora stati caricati a
 * magazzino. `supplierOrgId` restringe a un fornitore.
 */
export async function openSharedOrders(supplierOrgId: string | null): Promise<MarketplaceOrderSummary[]> {
  const [all, toReceive] = await Promise.all([marketplace.listOrders(), marketplace.listDeliveredNotReceived()]);
  const waiting = new Set(toReceive.map((o) => o.orderId));
  return all.filter((o) => (IN_PROGRESS.has(o.status) || waiting.has(o.id)) && (!supplierOrgId || o.supplierOrgId === supplierOrgId));
}

export const describeShared = (o: MarketplaceOrderSummary, today: string) =>
  `${o.counterpartyName} · su BakeryOs · ${sharedState(o.status)} · ordine ${ofDate(businessDayOf(o.submittedAt ?? o.createdAt), today)} · ${o.lineCount} rig${o.lineCount === 1 ? 'a' : 'he'}`;

// ── Ordine dal catalogo condiviso ────────────────────────────────────────────
const orderLine = z.object({ ingredientProductId: uuid, name: z.string(), quantity: z.number().positive().max(1_000_000), unit, unitPrice: z.number().min(0).nullable() }).strict();
const schema = z.object({
  supplierId: uuid, supplierName: z.string(), lines: z.array(orderLine).min(1).max(40), expectedDate: isoDate.nullable(),
  /** Prodotti che il titolare ha scelto di lasciare fuori (non a catalogo): restano scritti nel riepilogo. */
  left: z.array(z.string().max(200)).max(40).optional(),
}).strict();
type Payload = z.infer<typeof schema>;

interface Resolved {
  connectionId: string;
  supplierName: string;
  lines: SharedOrderLine[];
  notes: string;
  total: number | null;
}

const showLine = (l: SharedOrderLine) => {
  const said = l.saidAs.length > 0 ? ` (hai scritto «${l.saidAs.join('», «')}»)` : '';
  const price = l.unitPrice !== null
    ? ` × ${formatUnitPrice(l.unitPrice, l.unit, { derived: false })} = ${euro(l.quantity * l.unitPrice)}`
    : ' · senza prezzo a listino';
  return `• ${l.name}${said}: ${qty(l.quantity, l.unit)}${price}`;
};

const totalLine = (total: number | null, unpriced: number) => total !== null
  ? `Totale: ${euro(total)}`
  : `Totale non calcolabile: ${products(unpriced)} senza prezzo a listino.`;

/** Data scritta per il fornitore: assoluta, mai «domani». */
const forSupplier = (iso: string) => formatDate(iso);

export const placeShared: WriteAction<Payload, Resolved> = {
  id: 'orders.shared_place', kind: 'write', domain: 'ordini', roles: WRITERS,
  effects: 'Invia un ordine a un fornitore già collegato a BakeryOs, con le voci e i prezzi del suo catalogo condiviso. L\'ordine arriva al fornitore alla conferma. Nessun effetto sul magazzino.',
  service: 'marketplace.listCatalogForConnection / marketplace.placeOrder (place_marketplace_order)',
  schema,
  async preview(payload, ctx) {
    // Fornitore e ingredienti riletti dall'anagrafica dell'organizzazione: un id estraneo non passa.
    const known = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId);
    if (!known) return blocked('Questo fornitore non è nella tua anagrafica. Da questa chat non si possono aggiungere nuovi fornitori: scegline uno già presente.');
    const supplier = connectedSupplier(ctx, payload.supplierId);
    if (!supplier) return blocked(`${known.name} non risulta più collegato a BakeryOs: riscrivimi l'ordine e lo preparo come bozza.`);
    for (const line of payload.lines) {
      const product = ctx.catalog.ingredients.find((i) => i.id === line.ingredientProductId);
      if (!product) return blocked(`«${line.name}» non è nel tuo catalogo ingredienti.`);
      if (product.unit !== line.unit) return blocked(`${product.name} è gestito in ${product.unit}: riscrivimi la quantità in ${product.unit}.`);
    }
    if (payload.expectedDate && payload.expectedDate < ctx.today) return blocked('La data di consegna è nel passato.');

    // Il catalogo è quello che il fornitore pubblica ADESSO (RLS: solo tramite il collegamento attivo).
    const catalog = await marketplace.listCatalogForConnection(supplier.connectionId);
    const match = matchSharedOrder(
      payload.lines.map((l) => ({ ingredientProductId: l.ingredientProductId, name: l.name, quantity: l.quantity, unit: l.unit })),
      catalog.map((c) => ({ id: c.id, name: c.name, unit: c.unit, unitPrice: c.unitPrice })),
    );
    if (match.lines.length === 0) {
      return blocked([
        `Nel catalogo condiviso di ${supplier.name} non trovo ciò che hai scritto:`,
        ...match.left.map((l) => `• ${describeLeft(l)}`),
        'Per ordinare altri suoi prodotti usa «Nuovo ordine» dal sito.',
      ].join('\n'));
    }
    if (match.left.length > 0) {
      // Nessun prodotto saltato in silenzio: decide il titolare se mandare il resto.
      const keep = new Set(match.left.map((l) => l.ingredientProductId));
      return {
        kind: 'choose',
        question: [
          `Nel catalogo condiviso di ${supplier.name} non trovo:`,
          ...match.left.map((l) => `• ${describeLeft(l)}`),
          `Invio l'ordine con il resto (${products(match.lines.length)})? Altrimenti scrivi «annulla».`,
        ].join('\n'),
        options: [{
          label: 'Ordina il resto',
          payload: { ...payload, lines: payload.lines.filter((l) => !keep.has(l.ingredientProductId)), left: [...(payload.left ?? []), ...match.left.map((l) => l.name)] },
        }],
      };
    }

    const already = (await openSharedOrders(supplier.supplierOrgId))
      .filter((o) => o.status === 'submitted' && businessDayOf(o.submittedAt ?? o.createdAt) === ctx.today);
    const notes = [
      `Ordine inviato dal titolare via ${channelLabel(ctx)}.`,
      ...(payload.expectedDate ? [`Consegna richiesta: ${forSupplier(payload.expectedDate)}.`] : []),
    ].join(' ');
    return {
      kind: 'ready', title: `Ordine a ${supplier.name} (collegato a BakeryOs)`, confirmLabel: 'Invia ordine',
      lines: [
        ...match.lines.map(showLine),
        totalLine(match.total, match.unpriced),
        ...(payload.expectedDate ? [`Consegna richiesta: ${formatDate(payload.expectedDate, ctx.today)} (scritta nelle note dell'ordine)`] : []),
        ...(payload.left && payload.left.length > 0 ? [`Non ordinati perché non sono nel suo catalogo: ${payload.left.join(', ')}.`] : []),
        ...(already.length > 0 ? [`Attenzione: oggi a ${supplier.name} hai già inviato ${already.length === 1 ? 'un ordine' : `${already.length} ordini`} che non ha ancora accettato.`] : []),
        'Voci e prezzi sono quelli del suo catalogo. Alla conferma l\'ordine gli arriva subito su BakeryOs: non c\'è una bozza.',
      ],
      resolved: { connectionId: supplier.connectionId, supplierName: supplier.name, lines: match.lines, notes, total: match.total },
      // Se il fornitore cambia voce, unità o prezzo fra riepilogo e conferma, il riepilogo è vecchio.
      state: { connectionId: supplier.connectionId, items: match.lines.map((l) => [l.catalogItemId, l.unit, l.unitPrice, l.quantity]), already: already.map((o) => o.id) },
    };
  },
  async apply({ connectionId, supplierName, lines, notes, total }, ctx) {
    // La chiave della proposta rende l'invio idempotente: un secondo tentativo restituisce lo stesso ordine.
    const orderId = await marketplace.placeOrder({
      connectionId, notes, idempotencyKey: ctx.requestKey,
      lines: lines.map((l) => ({ catalogItemId: l.catalogItemId, quantity: String(l.quantity) })),
    });
    // L'esito è quello registrato: stato e righe riletti dall'ordine, non presunti.
    const order = await marketplace.getOrder(orderId);
    if (order.status === 'draft' || order.status === 'cancelled') throw new BusinessRuleError('L\'ordine non risulta inviato: controllalo dal sito.');
    if (order.lines.length !== lines.length) throw new BusinessRuleError('L\'ordine registrato non ha le righe attese: controllalo dal sito.');
    return {
      lines: [
        `Ordine inviato a ${supplierName} su BakeryOs (${sharedState(order.status)}):`,
        ...order.lines.map((l) => `• ${l.name}: ${qty(l.quantity, l.unit)}`),
        ...(total !== null ? [`Totale: ${euro(total)}`] : []),
        'Ora aspetta che lo accetti. Finché non lo fa puoi annullarlo scrivendomi «annulla l\'ordine a ' + supplierName + '».',
      ],
    };
  },
};
