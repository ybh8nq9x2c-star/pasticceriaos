// =============================================================================
// Pratica del DDT da UNA foto (100). Due azioni del registro:
//   • receipts.practice_open  dalla lettura già fatta: archivia la foto con le righe e i prezzi letti
//     e apre la pratica (ricevimento in bozza, anche senza fornitore). Nessun carico.
//   • receipts.practice       la pratica com'è ADESSO nel gestionale (mai la foto, mai una nuova
//     lettura): chiede solo le eccezioni, una alla volta; ogni risposta si salva con «Salva»
//     (stessa RPC in bozza), così l'app e i colleghi vedono le stesse correzioni; senza eccezioni
//     propone «Registra carico». Tutto passa da `receive_delivery_note` → `complete_purchase_receipt`.
// Il fornitore nuovo NON nasce dalla chat (P0260): «Aggiungi fornitore» è un link all'app con i dati
// letti; «Collega a un fornitore esistente» è `set_receipt_supplier`. Il prezzo del DDT resta SUL
// DOCUMENTO (ADR 007): nessun evento di prezzo, nessun prezzo del catalogo cambia.
// =============================================================================
import { z } from 'zod';
import type { UnitOfMeasure } from '@/lib/database.types';
import { archivePracticeDocument, setNormalizedPrice, type PracticeDocumentLine } from '@/modules/documents/practice';
import * as receiving from '@/modules/goods-receipts/document-receiving';
import type { DeliveryNoteLine } from '@/modules/goods-receipts/document-receiving';
import {
  attentionLine, dmy, documentQuantity, isoOf, joinItaliano, lineExceptions, priceFacts, priceText, goodsCheck, shortName, splitLotsOnOrder, type SheetLine,
} from '@/modules/goods-receipts/ddt-practice';
import { intakeDate, intakeSchema, isExpired, suggestedPack, type DdtIntake } from '@/modules/goods-receipts/ddt-checks';
import { documentKeys, itemKey, newProductName, proposeLink, type LinkCandidate, type VerifiedLink } from '@/modules/goods-receipts/item-links';
import { canInitialize, documentBySha, loadedOf, loadPractice, practiceByIdentity, practiceClosed, practiceOfDocument, sheetOf, type Basis, type PracticeLineState, type PracticeState } from '@/modules/goods-receipts/practice-state';
import * as receipts from '@/modules/goods-receipts/service';
import { convertQty } from '@/modules/goods-receipts/units';
import * as ordering from '@/modules/ordering/service';
import type { PurchaseOrder } from '@/modules/ordering/types';
import { documentSupplier, matchSuppliers, spokenSupplier, supplierKey, supplierWarning, usableSupplierName } from '@/modules/goods-receipts/supplier-names';
import { answerQty, fold, formatQty } from '../language';
import { reasonOf } from '../errors';
import { arrivalChoice, checkSharedOrder, orderForDdt } from './shared-arrival';
import { ddtPreview } from './ddt-preview';
import { closedDdtMessage, longDdt, receiptOverview } from './ddt-receipt';
import { practiceLink, siteLink } from '../site-link';
import { WRITERS, blocked, type ActionContext, type PreviewResult, type WriteAction } from '../contract';

export const PRACTICE_OPEN = 'receipts.practice_open';
export const PRACTICE = 'receipts.practice';
export const isPracticeAction = (id: string | null | undefined) => id === PRACTICE_OPEN || id === PRACTICE;
/** Una riga lasciata aperta da chi riceve: il motivo comincia sempre così (non la si richiede). */
export const LEFT_OPEN = 'Lasciata aperta';
export const ADDED_SUPPLIER = 'Fornitore aggiunto';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const EPS = 0.00005;
const qty = (n: number, u: string) => `${answerQty(n)} ${u}`;
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const money = z.number().min(0).max(10_000_000).nullable();

// ── Apertura: la lettura già fatta, riga per riga ────────────────────────────
const sheetLineSchema = z.object({
  position: z.number().int().min(1).max(500),
  code: z.string().max(100).nullable(), description: z.string().min(1).max(300),
  quantity: z.number().positive().nullable(), unit: unit.nullable(), unitSaid: z.string().max(20).nullable(),
  doubt: z.string().max(20).nullable(),
  lot: z.string().max(60).nullable(), lotUnreadable: z.boolean(),
  expiry: isoDate.nullable(), expiryUnreadable: z.boolean(),
  lots: z.array(z.object({ lot: z.string().max(60).nullable(), expiry: isoDate.nullable() }).strict()).max(10).nullable(),
  listed: z.object({ price: money, discount: z.string().max(40).nullable(), factor: z.number().positive().nullable(), amount: money }).strict().nullable(),
  // 106 — aliquota IVA stampata sulla riga (colonna IVA del DDT valorizzato), in percento. Un dato letto: il DDT non entra nel riepilogo IVA.
  vatRate: z.number().positive().max(100).nullable().optional(),
}).strict();
const openSchema = z.object({
  arrivalChoice, orderId: uuid.optional(),
  supplierId: uuid.nullable(), supplierSaid: z.string().max(200).nullable(),
  supplierRead: z.object({ name: z.string().max(200).nullable(), vat: z.string().max(20).nullable(), email: z.string().max(200).nullable(), phone: z.string().max(50).nullable() }).strict().nullable(),
  number: z.string().max(100).nullable(), date: isoDate.nullable(), deliveryDate: isoDate.nullable(), numberOpen: z.boolean().optional(),
  amounts: z.object({ goods: money, vat: money, transport: money, other: money, total: money }).strict(),
  coverage: z.enum(['complete', 'partial']),
  lines: z.array(sheetLineSchema).min(1).max(120),
}).strict();
export type PracticeOpenPayload = z.infer<typeof openSchema>;

/** Dalla lettura della foto al payload dell'apertura (nessuna nuova lettura). */
export function practiceOpenPayload(reading: {
  supplierId: string | null; supplierSaid: string | null; number: string | null; date: string | null; numberOpen: boolean; transportDate: string | null;
  coverage: 'complete' | 'partial';
  supplierRead?: PracticeOpenPayload['supplierRead'] | null;
  amounts?: { goods: number | null; vat: number | null; transport: number | null; other: number | null; total: number | null };
  lines: readonly {
    code: string | null; description: string; quantity: number | null; unit: UnitOfMeasure | null; unitSaid: string | null; doubt: string | null;
    lotNumber: string | null; lotUnreadable: boolean; expiry?: string | null; expiryUnreadable?: boolean;
    lots?: { lot: string | null; expiry: string | null }[]; listed?: SheetLine['listed'] | null; vatRate?: number | null; vatSource?: 'code' | 'explicit' | 'ambiguous';
  }[];
}): PracticeOpenPayload {
  return {
    supplierId: reading.supplierId, supplierSaid: reading.supplierSaid?.slice(0, 200) ?? null, supplierRead: reading.supplierRead ?? null,
    number: reading.number, date: reading.date, deliveryDate: isoOf(reading.transportDate) ?? (isoDate.safeParse(reading.transportDate).success ? reading.transportDate : null),
    ...(reading.numberOpen ? { numberOpen: true } : {}),
    amounts: reading.amounts ?? { goods: null, vat: null, transport: null, other: null, total: null },
    coverage: reading.coverage,
    lines: reading.lines.map((l, i) => ({
      position: i + 1, code: l.code ? l.code.slice(0, 100) : null, description: l.description.slice(0, 300),
      quantity: l.quantity, unit: l.unit, unitSaid: l.unitSaid ? l.unitSaid.slice(0, 20) : null, doubt: l.doubt,
      lot: l.lots && l.lots.length > 1 ? null : (l.lots?.[0]?.lot ?? l.lotNumber)?.slice(0, 60) ?? null, lotUnreadable: l.lotUnreadable,
      expiry: l.lots && l.lots.length > 1 ? null : isoOf(l.lots?.[0]?.expiry ?? l.expiry ?? null),
      expiryUnreadable: l.expiryUnreadable === true,
      lots: l.lots && l.lots.length > 1 ? l.lots.map((x) => ({ lot: x.lot?.slice(0, 60) ?? null, expiry: isoOf(x.expiry) })) : null,
      listed: l.listed ?? null,
      ...(l.vatRate && l.vatSource !== 'code' && l.vatSource !== 'ambiguous' ? { vatRate: l.vatRate } : {}),
    })),
  };
}

function ddtLink(documentId?: string | null) {
  const url = documentId && siteLink(`/documents/${documentId}`);
  return url ? `Apri DDT · ${url}` : null;
}

function priceHint(number: string | null, hasPrices: boolean): string[] {
  if (!hasPrices) return [];
  return [number && /^[a-z0-9][a-z0-9./_-]{0,99}$/iu.test(number)
    ? `Per gli ingredienti senza prezzo puoi scrivere «Usa i prezzi del DDT ${number}». Controlla i prezzi provvisori prima di confermare.`
    : 'Puoi scegliere i prezzi provvisori per gli ingredienti senza prezzo dalla pagina del DDT.'];
}

function closedHints(p: PracticeState, today: string): string[] {
  const hints: string[] = [];
  for (const l of p.lines) {
    if (!l.read) continue;
    if (loadedOf(l) > EPS && (isExpired(l.expiry, today) || l.parts.some(x => x.posted > EPS && isExpired(x.expiry, today)))) {
      hints.push(`• ${headOf(l)} · sul DDT risulta un lotto scaduto. Verifica la giacenza attuale.`);
    }
    const size = !l.packSize && suggestedPack(l.read.description, l.read.docUnit, l.read.docQuantity);
    if (size) hints.push(`• ${headOf(l)} · la descrizione indica ${size} pezzi per confezione. Verifica il formato prima di correggere la giacenza.`);
  }
  return [...hints.slice(0, 5), ...priceHint(p.number, p.lines.some(l => (l.read?.normalized ?? 0) > 0))];
}

/** La pratica è chiusa: l'esito, senza pulsanti di conferma (mai un secondo carico). */
async function alreadyReceived(receiptId: string, name: string, how: string, ctx: ActionContext, documentId: string | null): Promise<PreviewResult<OpenResolved>> {
  const p = await loadPractice(receiptId, documentId);
  const { today } = ctx;
  if ((ctx.channel === 'telegram' || ctx.channel === 'web') && longDdt(p)) {
    const prices = missingPrices(p).length ? ['Riprendi la pratica per completare i prezzi sul DDT.'] : priceHint(p.number, p.lines.some(l => (l.read?.normalized ?? 0) > 0));
    return { kind: 'done', message: closedDdtMessage(p, today, prices, how) };
  }
  const link = practiceLink(p.id, p.documentId);
  const document = ddtLink(p.documentId);
  return {
    kind: 'done',
    message: [
      `${name}${p.supplierName ? ` di ${p.supplierName}` : ''} è già stato ricevuto (${how}): non carico nulla una seconda volta.`,
      ...p.lines.filter((l) => loadedOf(l) > EPS).slice(0, 15).map((l) => `• ${l.productName ?? l.description}: ${qty(l.qtyPosted + l.parts.reduce((t, x) => t + x.posted, 0), l.unit)}`),
      ...(p.initialStock ? ['Giacenze iniziali già registrate.'] : ['Residuo da ricevere: nessuno.']),
      ...closedHints(p, today), ...(document ? [document] : []), ...(link ? [link] : []),
    ].join('\n'),
  };
}

const docKeyPrefix = (number: string | null, date: string | null) => `${fold(number ?? '').replace(/\s+/gu, '') || date || 'ddt'}·`;

interface OpenResolved {
  supplierName: string | null;
  orderNote?: string | null;
  document: Parameters<typeof archivePracticeDocument>[0];
  command: receiving.DeliveryNoteCommand;
}

function documentLines(p: PracticeOpenPayload): PracticeDocumentLine[] {
  return p.lines.map((l) => {
    const facts = priceFacts(l, l.unit, null);
    return {
      position: l.position, code: l.code, description: l.description,
      docQuantity: l.quantity, docUnit: (l.unitSaid ?? l.unit ?? null)?.slice(0, 20) ?? null,
      quantity: l.unit ? documentQuantity(l, l.unit, null) : null, unit: l.unit,
      listPrice: facts.listPrice, priceUnit: facts.priceUnit, discount: facts.discount, lineNet: facts.lineNet,
      normalized: facts.normalized, normalizedUnit: facts.normalizedUnit, priceStatus: facts.status,
      lotsRead: l.lots ?? (l.lot || l.expiry ? [{ lot: l.lot, expiry: l.expiry }] : null),
      expiryRead: l.expiry, expiryUnreadable: l.expiryUnreadable,
      ...(l.vatRate ? { vatRate: l.vatRate } : {}),
    };
  });
}

async function previewOpen(payload: PracticeOpenPayload, ctx: ActionContext): Promise<PreviewResult<OpenResolved>> {
  if (!ctx.source) return blocked('Per aprire la pratica mi serve la foto o il PDF del DDT.');
  if (!payload.date) return { kind: 'ask', field: 'date', question: 'Non leggo la data del DDT. Che data porta?' };
  if (payload.numberOpen && !payload.number) {
    return { kind: 'ask', field: 'number', question: 'Il numero di questo DDT nella foto non si legge per intero. Scrivimelo com\'è stampato, oppure tocca «Senza numero».', options: [{ label: 'Senza numero', value: 'senza numero' }] };
  }
  // Tra foto e apertura l'anagrafica può cambiare. Un nuovo dubbio rende
  // necessaria una scelta esplicita, senza associare alla pratica un ordine.
  const identity = payload.supplierRead?.name ? documentSupplier(payload.supplierRead, ctx.catalog.suppliers) : null;
  const previous = ctx.catalog.suppliers.find(s => s.id === payload.supplierId);
  const supplier = previous && (!identity || identity.supplier?.id === previous.id) ? previous : null;
  const warning = supplierWarning(identity?.notice ?? null, payload.supplierRead?.name ?? null);
  const name = `DDT${payload.number ? ` ${payload.number}` : ''}`;

  // ── Lo stesso file è già una pratica: la si riprende, senza rileggere nulla ──
  const sameFile = ctx.source.sha256 ? await documentBySha(ctx.source.sha256) : null;
  const existing = sameFile ? await practiceOfDocument(sameFile) : null;
  if (existing && sameFile) {
    if (practiceClosed(await loadPractice(existing.id, sameFile))) return alreadyReceived(existing.id, name, 'con questa stessa foto', ctx, sameFile);
    return {
      kind: 'continue',
      preface: [`Questa foto è già la pratica del ${name}: la riprendo da dov'era rimasta, con le correzioni già fatte (anche dall'app).`, ddtLink(sameFile)].filter(Boolean).join('\n'),
      next: { actionId: PRACTICE, payload: { receiptId: existing.id, documentId: sameFile } },
    };
  }
  // ── Stesso DDT (fornitore, numero, data) da un'altra foto: si riprende, chiedendo se le righe non coincidono ──
  if (supplier && payload.number) {
    const state = await receiving.loadReceivingState({ supplierId: supplier.id, number: payload.number, date: payload.date });
    // Prima dal documento archiviato (vale anche nella sessione di un ordine con più DDT), poi dal numero del ricevimento.
    const current = await practiceByIdentity(supplier.id, payload.number, payload.date)
      ?? (state.receipt && state.receipt.status !== 'cancelled' ? await loadPractice(state.receipt.id) : null);
    if (current) {
      const keyOf = (s: string) => fold(s).replace(/\s+/gu, ' ').trim();
      const theirs = current.lines.filter((l) => l.position !== null).map((l) => keyOf(l.description));
      const mine = payload.lines.map((l) => keyOf(l.description));
      const same = mine.filter((d, i) => theirs[i] === d).length;
      const all = same === mine.length && theirs.length === mine.length;
      if (all && practiceClosed(current)) return alreadyReceived(current.id, name, 'da un\'altra foto con le stesse righe', ctx, current.documentId);
      if (all) {
        return {
          kind: 'continue',
          preface: [`Il ${name} di ${supplier.name} del ${dmy(payload.date)} ha già una pratica (da un'altra foto, con le stesse righe): la riprendo, non ne apro una seconda.`, ddtLink(current.documentId)].filter(Boolean).join('\n'),
          next: { actionId: PRACTICE, payload: { receiptId: current.id, documentId: current.documentId } },
        };
      }
      return {
        kind: 'choose',
        question: all
          ? `Il ${name} di ${supplier.name} del ${dmy(payload.date)} ha già una pratica (da un'altra foto, con le stesse righe): la riprendo, non ne apro una seconda.`
          : `Il ${name} di ${supplier.name} del ${dmy(payload.date)} ha già una pratica, ma le righe coincidono solo in parte (${same} su ${Math.max(mine.length, theirs.length)}). Non unisco nulla da solo: se è lo stesso DDT riprendi quella pratica; se è un altro documento controlla numero e data sul foglio.`,
        options: [{ label: 'Riprendi pratica', actionId: PRACTICE, payload: { receiptId: current.id, documentId: current.documentId } }],
      };
    }
  }

  // ── Prodotti certi (fornitore noto), ordine dimostrato ──────────────────────
  let order: PurchaseOrder | null = null;
  const products: (LinkCandidate | null)[] = payload.lines.map(() => null);
  if (supplier) {
    const state = await receiving.loadReceivingState({ supplierId: supplier.id, number: null, date: null });
    payload.lines.forEach((l, i) => {
      const proposal = proposeLink({ code: l.code, description: l.description, unit: l.unit }, supplier.id, state.products, state.links);
      if (proposal.kind === 'existing' && (l.unit === null || convertQty(1, l.unit, proposal.product.unit) !== null)) products[i] = proposal.product;
    });
    const found = await orderForDdt(PRACTICE_OPEN, payload, supplier.id,
      new Set(products.flatMap(p => p ? [p.id] : [])), products.some(p => !p), ctx.today);
    if (found.decision) return found.decision;
    order = found.order;
  }
  // L'ordine ha già un ricevimento aperto (un altro DDT): è LA sessione dell'ordine (061, una sola). La pratica di
  // questo DDT scrive lì, con le sue righe legate al suo documento; residuo ed eccedenza si calcolano sull'ordine.
  let session: { id: string; ddtNumber: string | null; status: string } | null = null;
  if (order) {
    const busy = (await receipts.listReceipts({ status: ['draft', 'expected', 'partial'] })).find((r) => r.purchaseOrderId === order!.id);
    if (busy) session = { id: busy.id, ddtNumber: busy.ddtNumber, status: busy.status };
  }
  const orderNote = order && session
    ? `L'ordine del ${dmy(order.orderDate)} ha già un ricevimento aperto${session.ddtNumber && session.ddtNumber !== payload.number ? ` (DDT ${session.ddtNumber})` : ''}: questo DDT entra nella stessa sessione dell'ordine, con le sue righe e la sua foto.`
    : null;
  const claimed = new Set<string>();
  const prefix = docKeyPrefix(payload.number, payload.date);
  const keys = documentKeys(payload.lines).map((k) => `${prefix}${k}`.slice(0, 240));
  const sheet: SheetLine[] = payload.lines;
  const lines: DeliveryNoteLine[] = payload.lines.map((l, i) => {
    const product = products[i];
    let orderLineId: string | null = null;
    if (order && product) {
      const candidates = order.lineItems.filter((li) => li.ingredientProductId === product.id && !claimed.has(li.id));
      if (candidates.length === 1 && convertQty(1, l.unit ?? product.unit, candidates[0].unitSnapshot) !== null) { orderLineId = candidates[0].id; claimed.add(orderLineId); }
    }
    const exceptions = lineExceptions(sheet[i]);
    return {
      key: keys[i], description: l.description, code: l.code, link: product ? 'existing' : 'open', productId: product?.id ?? null,
      newName: null, newUnit: null, linkKey: null, lineId: null, orderLineId, seenPosted: 0, quantity: null,
      unit: (orderLineId ? order!.lineItems.find((li) => li.id === orderLineId)!.unitSnapshot : l.unit ?? product?.unit ?? 'pz'),
      expected: null, docQuantity: l.quantity, docUnit: (l.unitSaid ?? l.unit ?? null)?.slice(0, 20) ?? null, basis: 'as_document',
      openReason: exceptions.length > 0 ? `da verificare: ${exceptions.map((e) => ({ pack: 'confezione', lots: 'più lotti', expiry: 'scadenza illeggibile', quantity: 'quantità', price: 'prezzo' })[e.kind]).join(', ')}` : null,
      position: l.position,
      lot: l.lot, expiry: l.expiry, ...(l.lot ? { lotBasis: 'read' as const } : {}), ...(l.expiry ? { expiryBasis: 'read' as const } : {}),
    };
  });
  const attention = attentionLine({ number: payload.number, lines: sheet, supplierKnown: !!supplier });
  const goods = goodsCheck(sheet, payload.amounts.goods);
  return {
    kind: 'ready',
    title: `Apri la pratica · ${name} · ${supplier?.name ?? (warning ? null : payload.supplierRead?.name ?? payload.supplierSaid) ?? 'fornitore da indicare'}`,
    confirmLabel: 'Apri pratica',
    lines: [
      ...(warning ? [warning] : []),
      `${attention.head}${attention.items.length > 0 ? ` Da verificare: ${joinItaliano(attention.items)}.` : ' Nessuna eccezione nella lettura.'}`,
      `DDT del ${dmy(payload.date)}${payload.deliveryDate ? ` · consegna ${dmy(payload.deliveryDate)}` : ''} · ${order ? `ordine del ${dmy(order.orderDate)}` : 'senza ordine'}`,
      ...(goods && !goods.ok ? [`Totale merce stampato ${goods.printed.toFixed(2).replace('.', ',')} € ≠ somma delle righe ${goods.sum.toFixed(2).replace('.', ',')} €: i prezzi restano da verificare.`] : []),
      'Apro la pratica e ti chiedo solo ciò che manca. Il magazzino non cambia finché non tocchi «Registra carico».',
    ],
    resolved: {
      supplierName: supplier?.name ?? null, orderNote,
      document: {
        supplierId: supplier?.id ?? null, number: payload.number, date: payload.date, deliveryDate: payload.deliveryDate,
        amounts: payload.amounts, supplierRead: payload.supplierRead, coverage: payload.coverage, orderId: order?.id ?? null, lines: documentLines(payload),
      },
      command: {
        mode: 'receive', supplierId: supplier?.id ?? null, practice: true, number: payload.number, date: payload.date, orderId: order?.id ?? null,
        receiptId: session?.id ?? null, incomplete: payload.coverage === 'partial', lines,
      },
    },
    state: { sha: ctx.source.sha256, supplier: supplier?.id ?? null, order: order ? [order.id, order.lineItems.map((li) => [li.id, li.quantityReceived])] : null, session: session ? [session.id, session.status] : null },
  };
}

async function applyOpen(resolved: OpenResolved, ctx: ActionContext) {
  const file = await ctx.source!.file();
  const archived = await archivePracticeDocument(resolved.document, file);
  const { outcome } = await receiving.receiveDeliveryNote({ ...resolved.command, documentId: archived.documentId }, ctx.requestKey);
  const link = outcome.receiptId ? practiceLink(outcome.receiptId, archived.documentId) : null;
  const document = ddtLink(archived.documentId);
  const folder = archived.documentStatus === 'archived' ? 'Archiviati' : 'Attivi';
  return {
    lines: [
      `Pratica aperta: DDT${resolved.command.number ? ` ${resolved.command.number}` : ''} del ${dmy(resolved.command.date)} · ${resolved.command.lines.length} ${resolved.command.lines.length === 1 ? 'riga' : 'righe'}${resolved.supplierName ? ` · ${resolved.supplierName}` : ''}.`,
      `DDT salvato in Magazzino › Documenti › ${folder}. ${archived.fileStored ? 'File allegato. I prezzi del catalogo restano invariati.' : 'Attenzione, manca il file originale.'}`,
      ...(document ? [document] : []),
      'Nessun carico a magazzino per ora. Le scorte cambiano quando confermi il carico nel riepilogo finale.',
      link ? `Apri ricevimento · ${link}` : 'Trovi la pratica in Magazzino › Ricevimenti.',
      ...(resolved.orderNote ? [resolved.orderNote] : []),
    ],
    next: outcome.receiptId ? { actionId: PRACTICE, payload: { receiptId: outcome.receiptId, documentId: archived.documentId } } : undefined,
  };
}

export const openPractice: WriteAction<PracticeOpenPayload, OpenResolved> = {
  id: PRACTICE_OPEN, kind: 'write', domain: 'ricevimenti', roles: WRITERS, idempotent: true,
  effects: 'Da un DDT letto: archivia la foto con righe, lotti, scadenze e prezzi letti (prezzi solo documentali) e apre la pratica del ricevimento in bozza, anche senza fornitore. Nessun carico, nessun prodotto, nessun fornitore creato. Lo stesso file non apre una seconda pratica.',
  service: 'documents.archivePracticeDocument + goodsReceipts.receiveDeliveryNote (RPC receive_delivery_note, practice)',
  schema: openSchema,
  preview: previewOpen,
  apply: applyOpen,
};

// ── La pratica: eccezioni una alla volta, salvate nel gestionale ─────────────
const answerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('supplier'), supplierId: uuid }).strict(),
  z.object({ kind: z.literal('pack'), position: z.number().int().min(1), size: z.number().positive().max(100_000), remember: z.boolean().nullable() }).strict(),
  z.object({ kind: z.literal('lots'), position: z.number().int().min(1), quantities: z.array(z.number().positive()).min(2).max(10) }).strict(),
  z.object({ kind: z.literal('expiry'), position: z.number().int().min(1), expiry: isoDate }).strict(),
  z.object({ kind: z.literal('quantity'), position: z.number().int().min(1), quantity: z.number().min(0).max(1_000_000), unit: unit.nullable() }).strict(),
  z.object({ kind: z.literal('open'), position: z.number().int().min(1), why: z.string().max(120) }).strict(),
  z.object({ kind: z.literal('link'), position: z.number().int().min(1), productId: uuid.nullable() }).strict(),
  /** Le righe simili a ingredienti che hai, tutte insieme: «sono quelli», «prodotti nuovi», «riga per riga». */
  z.object({ kind: z.literal('links'), choice: z.enum(['same', 'new', 'each']) }).strict(),
  z.object({ kind: z.literal('prices') }).strict(),
]);
export type PracticeAnswer = z.infer<typeof answerSchema>;
/**
 * Rettifiche scritte al riepilogo finale («riga 3: 2 kg», «il lievito non è arrivato», «la riga 2 è Farina 00»):
 * cambiano la PROPOSTA, non il gestionale. Le scrive solo «Registra carico», come nella 094.
 */
const overrideSchema = z.object({
  position: z.number().int().min(1),
  received: z.object({ quantity: z.number().min(0).max(1_000_000), unit: unit.nullable() }).strict().optional(),
  link: z.union([z.object({ kind: z.literal('existing'), productId: uuid }).strict(), z.object({ kind: z.literal('new') }).strict()]).optional(),
}).strict();
export type PracticeOverride = z.infer<typeof overrideSchema>;
const practiceSchema = z.object({
  receiptId: uuid,
  /** Il documento della pratica: nella sessione di un ordine il ricevimento può portare più DDT. Assente = quello d'origine. */
  documentId: uuid.nullable().optional(),
  answer: answerSchema.nullable().optional(), overrides: z.array(overrideSchema).max(60).optional(),
  intake: intakeSchema.optional(),
  /** false subito dopo «Lascia aperta»: la riga lasciata non si richiede nello stesso giro (solo a una ripresa). */
  reask: z.boolean().optional(),
  /** «Fornitore aggiunto» toccato: si rileggono la pratica e l'anagrafica, nessun collegamento da solo. */
  added: z.boolean().optional(),
  /** Un nome scritto alla domanda sul fornitore che non indica UN fornitore: si cerca e si propone. */
  supplierSearch: z.string().trim().min(1).max(200).optional(),
}).strict();
export type PracticePayload = z.infer<typeof practiceSchema>;

type PracticeResolved =
  | { kind: 'supplier'; receiptId: string; documentId: string | null; supplierId: string; supplierName: string }
  | { kind: 'draft'; receiptId: string; documentId: string | null; command: receiving.DeliveryNoteCommand; said: string; leftOpen?: boolean; eachLink?: boolean }
  | { kind: 'post'; receiptId: string; command: receiving.DeliveryNoteCommand; supplierName: string; number: string | null; documentId: string | null; prices: PriceWrite[]; priceLines: string[]; amountsLine: string | null }
  | { kind: 'prices'; receiptId: string; documentId: string; prices: PriceWrite[]; priceLines: string[] };

interface PriceWrite { position: number; normalized: number | null; normalizedUnit: string | null; quantity: number | null; unit: string | null; name: string }

/** «uova» per le uova, altrimenti l'unità: «Ricevute: 180 uova». */
const pieces = (l: Pick<PracticeLineState, 'description'>, u: string) => (u === 'pz' && fold(l.description).includes('uov') ? 'uova' : u);
const nameOf = (l: PracticeLineState) => l.productName ?? shortName(l.description);
const headOf = (l: PracticeLineState) => `r.${l.position ?? '?'} ${nameOf(l)}`;
const leftOpen = (l: PracticeLineState) => (l.openReason ?? '').startsWith(LEFT_OPEN);
/** Le righe del foglio ancora da lavorare (nulla caricato, non lasciate aperte). */
// Una riga già caricata, anche solo nelle sue parti (residuo a zero: la riga resta a 0, le parti fuori ordine caricate), non si ripropone.
const workable = (p: PracticeState) => p.lines.filter((l) => l.read && loadedOf(l) <= EPS && !leftOpen(l));

/** Un totale da solo non corregge la ripartizione tra lotti né le righe già registrate. */
export function practiceEditHint(line: PracticeLineState): string | null {
  if (loadedOf(line) > EPS || leftOpen(line)) return `Per modificare la riga ${line.position}, apri il ricevimento nell’app.`;
  if (lotsOf(line).length > 1) return `La riga ${line.position} ha più lotti. Correggi le quantità dei singoli lotti nel ricevimento nell’app.`;
  return null;
}

interface Question { kind: PracticeAnswer['kind'] | 'pack_unit' | 'remember' | 'supplier_missing' | 'residual'; line: PracticeLineState | null; similar?: PracticeLineState[] }

/** Righe non collegate che somigliano a ingredienti del catalogo: si chiedono, mai si sceglie per somiglianza. */
function similarLines(p: PracticeState, links: readonly VerifiedLink[], products: Parameters<typeof proposeLink>[2]) {
  return workable(p).flatMap((l) => {
    if (l.productId) return [];
    const proposal = proposeLink({ code: l.code, description: l.description, unit: sheetOf(l)!.unit }, p.supplierId!, products, links);
    return proposal.kind === 'ambiguous' ? [{ line: l, candidates: proposal.candidates, reason: proposal.reason }] : [];
  });
}

/** La prossima cosa da chiedere, nell'ordine: fornitore, collegamento, confezione, quantità, lotti, scadenza, residuo. */
function nextQuestion(p: PracticeState, links: readonly VerifiedLink[], products: Parameters<typeof proposeLink>[2], answer: PracticeAnswer | null, reask = true): Question | null {
  if (!p.supplierId) return { kind: 'supplier_missing', line: null };
  if (answer?.kind === 'pack' && answer.remember === null) return { kind: 'remember', line: p.lines.find((l) => l.position === answer.position) ?? null };
  const similar = similarLines(p, links, products);
  if (similar.length > 0) {
    if (answer?.kind === 'links' && answer.choice === 'each') return { kind: 'link', line: similar[0].line };
    return { kind: 'links', line: null, similar: similar.map((x) => x.line) };
  }
  const ask = (l: PracticeLineState): Question | null => {
    const s = sheetOf(l)!;
    if (!l.packSize && suggestedPack(s.description, s.unit ?? s.unitSaid, s.quantity)) return { kind: 'pack_unit', line: l };
    if (s.unit === null && s.unitSaid && s.quantity !== null && l.packSize === null && l.qtyReceived <= EPS) return { kind: 'pack', line: l };
    if (s.quantity === null && l.qtyReceived <= EPS) return { kind: 'quantity', line: l };
    if (s.lots && s.lots.length > 1 && l.parts.filter((x) => !x.offOrder).length === 0) return { kind: 'lots', line: l };
    if (s.expiryUnreadable && !l.expiry) return { kind: 'expiry', line: l };
    return null;
  };
  const work = workable(p);
  for (const l of work) {
    const q = ask(l);
    if (q) return q;
  }
  // Ripresa di una pratica già caricata: restano solo righe lasciate aperte → si richiedono (solo quelle).
  if (work.length === 0 && reask) {
    for (const l of p.lines.filter((x) => x.read && leftOpen(x) && loadedOf(x) <= EPS)) {
      const q = ask(l) ?? { kind: 'quantity' as const, line: l };
      return q;
    }
  }
  // Pratica già caricata in parte: il residuo si propone, non si carica da solo.
  for (const l of p.lines) {
    if (!l.read || leftOpen(l) || l.qtyPosted <= EPS || !l.openReason || l.docQuantity === null) continue;
    const doc = documentQuantity(sheetOf(l)!, l.unit, l.packSize);
    if (doc !== null && doc > l.qtyPosted + EPS && l.qtyReceived <= l.qtyPosted + EPS) return { kind: 'residual', line: l };
  }
  return null;
}

/** Il nuovo prodotto della riga, se la riga non è collegata (fornitore noto). */
function productFor(l: PracticeLineState, p: PracticeState, state: receiving.ReceivingState, taken: Set<string>, stockUnit: UnitOfMeasure): Pick<DeliveryNoteLine, 'link' | 'productId' | 'newName' | 'newUnit' | 'linkKey'> {
  const linkKey = itemKey({ code: l.code, description: l.description });
  if (l.productId) return { link: 'existing', productId: l.productId, newName: null, newUnit: null, linkKey };
  const proposal = proposeLink({ code: l.code, description: l.description, unit: stockUnit }, p.supplierId!, state.products, state.links);
  if (proposal.kind === 'existing') return { link: 'existing', productId: proposal.product.id, newName: null, newUnit: null, linkKey };
  const name = newProductName(l.description, p.supplierName ?? 'fornitore', l.code, taken);
  taken.add(name.trim().toLowerCase());
  return { link: 'new', productId: null, newName: name, newUnit: stockUnit, linkKey };
}

/** «2 kg sull'ordine + 3 kg fuori ordine», o tutto fuori ordine quando il residuo è già ricevuto. */
const splitText = (onOrder: number, extra: number, unit: string) =>
  onOrder > EPS ? `${qty(onOrder, unit)} sull'ordine + ${qty(extra, unit)} fuori ordine` : `${qty(extra, unit)} fuori ordine: il residuo dell'ordine è già ricevuto`;

/** La riga del comando come la vede adesso il gestionale (solo campi della riga; la quantità la decide chi chiama). */
function baseLine(l: PracticeLineState): Omit<DeliveryNoteLine, 'link' | 'productId' | 'newName' | 'newUnit' | 'linkKey' | 'quantity'> {
  return {
    key: l.key ?? `riga-${l.position}`, description: l.description, code: l.code, lineId: l.id, orderLineId: null, seenPosted: l.qtyPosted,
    unit: l.unit, expected: null, docQuantity: l.docQuantity, docUnit: l.docUnit, basis: l.receivedBasis ?? 'as_document',
    openReason: l.openReason, position: l.position ?? undefined, seenState: l.state,
  };
}

/**
 * 100 — I lotti di una riga della pratica nell'ordine del DDT: la riga e le sue parti raggruppate per lotto e scadenza
 * (le parti di uno stesso lotto, sull'ordine e fuori, si sommano). Il primo è sempre la riga stessa.
 */
function lotsOf(l: PracticeLineState): { lot: string | null; expiry: string | null; quantity: number; lotBasis: Basis; expiryBasis: Basis }[] {
  const out: { lot: string | null; expiry: string | null; quantity: number; lotBasis: Basis; expiryBasis: Basis }[] = [];
  for (const x of [{ lot: l.lot, expiry: l.expiry, quantity: l.qtyReceived, lotBasis: l.lotBasis, expiryBasis: l.expiryBasis }, ...l.parts]) {
    const same = out.find((y) => y.lot === x.lot && y.expiry === x.expiry);
    if (same) same.quantity = round4(same.quantity + x.quantity);
    else out.push({ lot: x.lot, expiry: x.expiry, quantity: x.quantity, lotBasis: x.lotBasis ?? 'confirmed', expiryBasis: x.expiryBasis ?? 'confirmed' });
  }
  return out;
}

const lotText = (lot: string | null, expiry: string | null, lotBasis: string | null, expiryBasis: string | null) => [
  lot ? `lotto ${lot}${lotBasis === 'read' ? ' (letto)' : lotBasis === 'corrected' ? ' (corretto)' : ' (confermato)'}` : null,
  expiry ? `scad. ${dmy(expiry)}${expiryBasis === 'read' ? ' (letta)' : expiryBasis === 'corrected' ? ' (corretta)' : ' (confermata)'}` : null,
].filter(Boolean).join(' · ');

function askFor(q: Question, p: PracticeState, links: readonly VerifiedLink[], products: Parameters<typeof proposeLink>[2], answer: PracticeAnswer | null): PreviewResult<PracticeResolved> {
  const l = q.line!;
  const s = l ? sheetOf(l) : null;
  switch (q.kind) {
    case 'links': {
      const rows = similarLines(p, links, products);
      const single = rows.every((x) => x.candidates.length === 1);
      return {
        kind: 'ask', field: 'practice_links',
        question: [
          `${rows.length === 1 ? 'Una riga somiglia' : `${rows.length} righe somigliano`} a ingredienti che hai già. Non collego nulla finché non lo dici tu:`,
          ...rows.map((x) => {
            const said = sheetOf(x.line)!.unit;
            // Stesso nome ma un'altra unità: lo si dice; collegarla non inventa una conversione (la quantità la dici tu).
            return `• ${headOf(x.line)} → ${x.candidates.map((c) => `«${c.name}» (${c.unit}${said && convertQty(1, said, c.unit) === null ? `: sul DDT in ${said}, nessuna conversione nota` : ''})`).join(' o ')}`;
          }),
          single ? 'Sono gli stessi ingredienti, o prodotti nuovi di questo fornitore?' : 'Scegli riga per riga, oppure creali come prodotti nuovi.',
        ].join('\n'),
        options: [...(single ? [{ label: 'Sì, sono quelli', value: 'collega:stessi' }] : []), { label: 'Prodotti nuovi', value: 'collega:nuovi' }, { label: 'Riga per riga', value: 'collega:righe' }],
      };
    }
    case 'link': {
      const proposal = proposeLink({ code: l.code, description: l.description, unit: s?.unit ?? null }, p.supplierId!, products, links);
      const candidates = proposal.kind === 'ambiguous' ? proposal.candidates.slice(0, 2) : [];
      return {
        kind: 'ask', field: 'practice_link', index: l.position!,
        question: [
          `${headOf(l)}: ${proposal.kind === 'ambiguous' ? proposal.reason : 'da collegare'}. È uno di questi ingredienti o un prodotto nuovo?`,
          `Per collegarla a un altro ingrediente scrivimi «la riga ${l.position} è» seguito dal suo nome.`,
          ...((rest) => (rest > 0 ? [`Poi restano ${rest} ${rest === 1 ? 'riga' : 'righe'} da decidere.`] : []))(similarLines(p, links, products).length - 1),
        ].join('\n'),
        options: [...candidates.map((c) => ({ label: c.name.slice(0, 20), value: `prodotto:${c.id}` })), { label: 'Prodotto nuovo', value: 'nuovo' }],
      };
    }
    case 'pack_unit': {
      const size = suggestedPack(s!.description, s!.unit ?? s!.unitSaid, s!.quantity)!;
      const n = s!.quantity!;
      const packs = `${n} ${n === 1 ? 'confezione' : 'confezioni'}`;
      return {
        kind: 'ask', field: 'practice_pack_unit', index: l.position!,
        question: `${headOf(l)} · Sul DDT leggo ${n} ${s!.unitSaid ?? s!.unit}. La descrizione indica ${size} pezzi per confezione. Come vuoi contare la merce in magazzino? Puoi registrare ${packs} oppure ${n} × ${size} = ${n * size} pezzi.`,
        options: [{ label: packs, value: 'pieces' }, { label: `${n * size} pezzi`, value: `pack:${size}` }],
      };
    }
    case 'pack': {
      const remembered = links.find((x) => x.itemKey === itemKey({ code: l.code, description: l.description }))?.pack ?? null;
      const piece = fold(l.description).includes('uov') ? 'uova' : 'pezzi';
      const said = `${formatQty(s!.quantity!)} ${s!.unitSaid}`;
      if (remembered && fold(remembered.unit ?? '') === fold(s!.unitSaid ?? '')) {
        return {
          kind: 'ask', field: 'practice_pack', index: l.position!,
          question: `${headOf(l)}: sul DDT ${said}. L'ultima volta per questo articolo era ${formatQty(remembered.size)} ${piece} per ${s!.unitSaid}. Vale ancora? Se il formato è cambiato scrivimi il numero giusto.`,
          options: [{ label: `Sì, ${formatQty(remembered.size)}`, value: `confezione:${remembered.size}:ricordata` }],
        };
      }
      return {
        kind: 'ask', field: 'practice_pack', index: l.position!,
        question: `${headOf(l)}: sul DDT ${said}. «${s!.unitSaid}» non è un'unità di magazzino: ${piece === 'uova' ? 'quante uova' : 'quanti pezzi'} ci sono in ${said}? Scrivimi il numero (es. «180»), oppure quanto è arrivato con la sua unità (es. «0,25 kg»).`,
        options: [{ label: 'Lascia aperta', value: 'lascia aperta' }],
      };
    }
    case 'remember':
      return {
        kind: 'ask', field: 'practice_remember', index: l.position!,
        question: `${headOf(l)}: ${formatQty(s!.quantity!)} ${s!.unitSaid} = ${formatQty((answer as Extract<PracticeAnswer, { kind: 'pack' }>).size * s!.quantity!)} pz. Usalo anche per i prossimi DDT di questo fornitore?`,
        options: [{ label: 'Sì, ricordalo', value: 'ricorda:si' }, { label: 'Solo questa volta', value: 'ricorda:no' }],
      };
    case 'quantity':
      return {
        kind: 'ask', field: 'practice_quantity', index: l.position!,
        question: `${headOf(l)}: la quantità sul DDT non si legge. Quanto è arrivato? Scrivimelo con l'unità (es. «5 kg»).`,
        options: [{ label: 'Lascia aperta', value: 'lascia aperta' }],
      };
    case 'lots': {
      const lots = s!.lots!;
      return {
        kind: 'ask', field: 'practice_lots', index: l.position!,
        question: `${headOf(l)}: ${qty(s!.quantity!, s!.unit ?? l.unit)} sul DDT in ${lots.length} lotti — ${lots.map((x) => `${x.lot ?? 'senza lotto'}${x.expiry ? ` (scad. ${dmy(x.expiry)})` : ''}`).join(' e ')}. Quanto per lotto? Scrivimelo nell'ordine, es. «6 + 4».`,
        options: [{ label: 'Lascia aperta', value: 'lascia aperta' }],
      };
    }
    case 'expiry':
      return {
        kind: 'ask', field: 'practice_expiry', index: l.position!,
        question: `${headOf(l)}: la scadenza sul DDT non si legge. Che scadenza c'è sulla confezione? (es. «20/12/2026»). Senza scadenza la riga resta aperta e non la carico.`,
        options: [{ label: 'Lascia aperta', value: 'lascia aperta' }],
      };
    case 'residual': {
      const doc = documentQuantity(s!, l.unit, l.packSize)!;
      const rest = round4(doc - l.qtyPosted);
      return {
        kind: 'ask', field: 'practice_quantity', index: l.position!,
        question: `${headOf(l)}: sul DDT ${qty(doc, l.unit)}, arrivati finora ${qty(l.qtyPosted, l.unit)}. È arrivato il resto (${qty(rest, l.unit)})? Se è arrivato in parte scrivimi quanto.`,
        options: [{ label: `Sì, ${qty(rest, l.unit)}`.slice(0, 20), value: `${formatQty(rest)} ${l.unit}` }, { label: 'Lascia aperta', value: 'lascia aperta' }],
      };
    }
    default:
      return blocked('Questa domanda non è più valida.');
  }
}

/** Il fornitore letto sul DDT, se è un nome: mai il contatore di pagina («1 di 1») di una pratica di prima. */
const readNameOf = (p: PracticeState) => usableSupplierName(p.document?.supplierRead?.name);
const ddtOf = (p: PracticeState) => `DDT${p.number ? ` ${p.number}` : ''}${p.date ? ` del ${dmy(p.date)}` : ''}`;
type SupplierChoice = ActionContext['catalog']['suppliers'][number];
const byRecent = (a: SupplierChoice, b: SupplierChoice) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.name.localeCompare(b.name, 'it');
/** Elenco numerato: «il primo» vale per QUESTO elenco (le opzioni della domanda, nello stesso ordine). */
function choiceList(list: SupplierChoice[]): { lines: string[]; options: { label: string; value: string }[] } {
  const twins = new Set(list.filter((s, i) => list.findIndex((x) => supplierKey(x.name) === supplierKey(s.name)) !== i).map((s) => supplierKey(s.name)));
  return {
    lines: list.map((s, i) => `${i + 1}. ${s.name}${twins.has(supplierKey(s.name)) && s.email ? ` (${s.email})` : ''}`),
    options: list.map((s, i) => ({ label: `${i + 1} · ${s.name}`.slice(0, 20), value: `fornitore:${s.id}` })),
  };
}

/**
 * La domanda sul fornitore della pratica. Rilegge l'anagrafica di questa organizzazione a ogni giro (`ctx.catalog`):
 *   • `said` (un nome scritto che non indica UN fornitore): i candidati, o l'elenco, da scegliere;
 *   • `added` («Fornitore aggiunto»): il candidato coerente col nome letto, o i fornitori più recenti da scegliere
 *     (la sola creazione recente non collega nulla);
 *   • altrimenti la domanda d'apertura, con il nome letto solo se è davvero un nome.
 * Con UN fornitore dello stesso nome detto si passa alla conferma, che mostra fornitore e DDT insieme.
 */
async function supplierQuestion(p: PracticeState, ctx: ActionContext, how: { said?: string; added?: boolean } = {}): Promise<PreviewResult<PracticeResolved>> {
  const read = p.document?.supplierRead ?? null;
  const readName = readNameOf(p);
  const name = ddtOf(p);
  const suppliers = [...ctx.catalog.suppliers];
  const link = siteLink(`/suppliers/new?pratica=${p.id}`);
  const facts = [read?.vat ? `P. IVA ${read.vat}` : null, read?.email, read?.phone ? `tel. ${read.phone}` : null].filter(Boolean).join(' · ');
  const addLine = `• Oppure aggiungilo dall'app (dati del DDT già compilati)${link ? `: ${link}` : ' (Fornitori › Nuovo)'}, poi tocca «${ADDED_SUPPLIER}».`;
  const added = { label: ADDED_SUPPLIER, value: 'controlla' };
  const ask = (question: string[], list: SupplierChoice[], withAdded = true): PreviewResult<PracticeResolved> => {
    const shown = choiceList(list.slice(0, 8));
    return {
      kind: 'ask', field: 'practice_supplier',
      question: [...question, ...shown.lines].join('\n'),
      // Al massimo tre pulsanti: «Fornitore aggiunto» per primo, poi i primi dell'elenco (gli altri si scrivono).
      options: [...(withAdded ? [added] : []), ...shown.options],
    };
  };

  if (how.said) {
    const found = matchSuppliers(how.said, suppliers);
    if (found.exact.length === 1) return linkProposal(p, found.exact[0]);
    const said = spokenSupplier(how.said).slice(0, 80);
    if (found.exact.length > 1) {
      return ask([`In anagrafica ci sono ${found.exact.length} fornitori che si chiamano «${said}». Quale collego al ${name}? Tocca il numero o scrivimelo.`], found.exact, false);
    }
    if (found.close.length > 0) {
      return ask([`«${said}» non è scritto uguale in anagrafica. ${found.close.length === 1 ? 'Intendi questo?' : 'Intendi uno di questi?'} Lo collego al ${name} solo dopo la tua scelta:`], found.close);
    }
    return ask([
      `«${said}» non è tra i fornitori della tua pasticceria. Da questa chat non creo fornitori: si aggiungono dall'app.`,
      suppliers.length > 0 ? `Quale collego al ${name}? Scrivimi il nome o il numero:` : 'In anagrafica non ci sono fornitori.',
    ], [...suppliers].sort(byRecent));
  }

  const identity = read && readName ? documentSupplier({ ...read, name: readName }, suppliers) : null;
  if (identity?.notice) {
    const warning = supplierWarning(identity.notice, readName);
    return ask([
      `${name} · ${warning}`,
      `Quale fornitore collego? Tocca il nome oppure scrivimi quello corretto. Puoi anche lasciare la pratica aperta.`,
    ], identity.candidates, false);
  }
  const fromRead = readName ? matchSuppliers(readName, suppliers) : { exact: [], close: [] };
  const candidates = fromRead.exact.length > 0 ? fromRead.exact : fromRead.close;
  if (how.added) {
    if (candidates.length > 0) {
      return ask([candidates.length === 1
        ? `Il ${name} non è ancora collegato a un fornitore. In anagrafica c'è un fornitore con il nome letto sul DDT («${readName}»): tocca il suo nome per collegarlo, oppure scrivimi un altro nome. Collego solo dopo la tua scelta.`
        : `Il ${name} non è ancora collegato a un fornitore. In anagrafica ci sono ${candidates.length} fornitori con il nome letto sul DDT («${readName}»): quale collego? Tocca il numero o scrivimelo.`,
      ], candidates);
    }
    return ask([
      `Il ${name} non è ancora collegato a un fornitore${readName ? `, e in anagrafica non trovo «${readName}»` : ''}.`,
      readName ? 'Se l\'hai aggiunto con un altro nome, sceglilo qui sotto o scrivimi il nome:' : 'Sul DDT il mittente non si legge con certezza: scegli il fornitore qui sotto o scrivimi il suo nome:',
    ], [...suppliers].sort(byRecent));
  }

  return ask([
    readName ? `⚠️ Fornitore «${readName}»${facts ? ` (${facts})` : ''}: non è tra i tuoi fornitori.`
      : `⚠️ Sul DDT non leggo con certezza il nome del fornitore${facts ? ` (${facts})` : ''}.`,
    `• Collega a un fornitore esistente: ${candidates.length > 0 ? 'toccalo qui sotto o scrivimi il nome' : 'scrivimi il nome'}.`,
    addLine,
    ...(candidates.length > 0 ? ['Nomi simili (controlla che sia lui):'] : []),
  ].concat(candidates.length > 0 ? [] : ['Da questa chat non creo fornitori. La pratica resta aperta.']), candidates.slice(0, 2));
}

/** «S.r.l.» chiude già la frase: niente doppio punto. */
const withStop = (name: string) => (/[.!?]$/u.test(name) ? name : `${name}.`);

/** Conferma del collegamento: fornitore e DDT insieme, nessun carico. */
function linkProposal(p: PracticeState, supplier: SupplierChoice): PreviewResult<PracticeResolved> {
  const name = ddtOf(p);
  const readName = readNameOf(p);
  return {
    kind: 'ready', title: `Collega fornitore · DDT${p.number ? ` ${p.number}` : ''} · ${supplier.name}`, confirmLabel: 'Collega',
    lines: [
      `Collego la pratica del ${name} (${p.lines.length} ${p.lines.length === 1 ? 'riga' : 'righe'}) a ${withStop(supplier.name)}`,
      readName ? `Sul DDT il fornitore letto era «${readName}».` : 'Sul DDT il nome del fornitore non si leggeva con certezza.',
      'Nessun carico adesso; dopo ti chiedo ciò che manca.',
    ],
    resolved: { kind: 'supplier', receiptId: p.id, documentId: p.documentId, supplierId: supplier.id, supplierName: supplier.name },
    state: { supplier: p.supplierId, status: p.status },
  };
}

/** «Salva»: la risposta diventa la riga della pratica (in bozza: nessun carico). */
async function draftLinks(p: PracticeState, choice: 'same' | 'new'): Promise<PreviewResult<PracticeResolved>> {
  const state = await receiving.loadReceivingState({ supplierId: p.supplierId!, number: null, date: null });
  const taken = new Set(state.takenNames);
  const rows = similarLines(p, state.links, state.products);
  if (rows.length === 0) return blocked('Nel frattempo le righe sono già state collegate: riprendi la pratica.');
  const said: string[] = [];
  const lines: DeliveryNoteLine[] = rows.map(({ line: l, candidates }) => {
    const linkKey = itemKey({ code: l.code, description: l.description });
    const unitOf = sheetOf(l)!.unit ?? l.unit;
    // «Sono quelli» collega anche con un'unità diversa: la riga resta aperta finché non si dice quanto è arrivato.
    const chosen = choice === 'same' && candidates.length === 1 ? candidates[0] : null;
    if (chosen) {
      const apart = convertQty(1, unitOf, chosen.unit) === null;
      said.push(`${headOf(l)} → ${chosen.name}${apart ? ` (gestito in ${chosen.unit}: la quantità me la dici tu, dal DDT in ${unitOf} non si converte)` : ''}`);
      return { ...baseLine(l), ...(apart ? { unit: chosen.unit } : {}), link: 'existing', productId: chosen.id, newName: null, newUnit: null, linkKey, quantity: null };
    }
    const name = newProductName(l.description, p.supplierName ?? 'fornitore', l.code, taken);
    taken.add(name.trim().toLowerCase());
    said.push(`${headOf(l)} → nuovo «${name}» in ${unitOf}`);
    return { ...baseLine(l), link: 'new', productId: null, newName: name, newUnit: unitOf, linkKey, quantity: null };
  });
  return {
    kind: 'ready', title: `Pratica DDT${p.number ? ` ${p.number}` : ''} · collegamenti`, confirmLabel: 'Salva',
    lines: [
      ...said,
      // Un prodotto nuovo nasce adesso (senza prezzo e senza scorta): lo si dice prima del tocco.
      ...((created) => (created.length > 0 ? [`Creo ${created.length === 1 ? 'il prodotto' : `${created.length} prodotti`} ${created.map((x) => `«${x.newName}»`).join(', ')} (fornitore ${p.supplierName}, senza prezzo, scorta 0).`] : []))(lines.filter((x) => x.link === 'new')),
      `Salvo i collegamenti per ${p.supplierName}: la prossima volta queste righe non si chiedono. Nessun carico adesso.`,
    ],
    resolved: {
      kind: 'draft', receiptId: p.id, documentId: p.documentId, said: `${said.length} ${said.length === 1 ? 'riga collegata' : 'righe collegate'}`,
      command: { mode: 'receive', supplierId: p.supplierId, number: p.number, date: p.date, orderId: p.orderId, receiptId: p.id, incomplete: false, draft: true, documentId: p.documentId, lines },
    },
    state: { lines: rows.map((x) => x.line.state), status: p.status, supplier: p.supplierId },
  };
}

async function draftAnswer(p: PracticeState, answer: Exclude<PracticeAnswer, { kind: 'supplier' | 'prices' | 'links' }>): Promise<PreviewResult<PracticeResolved>> {
  const l = p.lines.find((x) => x.position === answer.position);
  if (!l || !l.read) return blocked('Questa riga non è più nella pratica: riprendila dall\'inizio.');
  if (loadedOf(l) > EPS && answer.kind !== 'quantity' && answer.kind !== 'open') return blocked(`${headOf(l)} è già caricata: si corregge dall'app, con una rettifica.`);
  const s = sheetOf(l)!;
  const state = await receiving.loadReceivingState({ supplierId: p.supplierId!, number: null, date: null });
  const taken = new Set(state.takenNames);
  const base = baseLine(l);
  let line: DeliveryNoteLine;
  let said: string;
  switch (answer.kind) {
    case 'pack': {
      const size = suggestedPack(s.description, s.unit ?? s.unitSaid, s.quantity);
      if (size && (l.packSize || ![1, size].includes(answer.size) || answer.remember !== false)) {
        return blocked('Il formato della riga è cambiato. Riprendi la pratica per ricontrollarlo.');
      }
      const total = round4(s.quantity! * answer.size);
      const product = productFor(l, p, state, taken, 'pz');
      line = { ...base, ...product, unit: 'pz', quantity: total, basis: 'stated', openReason: null, pack: { size: answer.size, basis: 'stated', remember: answer.remember === true } };
      said = size
        ? `${s.quantity} ${s.quantity === 1 ? 'confezione' : 'confezioni'} da ${size} pezzi. ${answer.size === 1 ? 'Conto ogni confezione come una sola unità' : 'Conto i pezzi singoli'} · ${qty(total, 'pz')} in magazzino alla conferma del carico`
        : `Sul DDT: ${formatQty(s.quantity!)} ${s.quantity === 1 ? 'confezione' : 'confezioni'} (${s.unitSaid}) · Ricevute: ${formatQty(total)} ${fold(l.description).includes('uov') ? 'uova' : 'pz'}${answer.remember ? ' · formato ricordato per i prossimi DDT di questo fornitore' : ''}`;
      break;
    }
    case 'lots': {
      const lots = s.lots!;
      const total = round4(answer.quantities.reduce((a, b) => a + b, 0));
      const doc = documentQuantity(s, l.unit, l.packSize);
      if (answer.quantities.length !== lots.length) return { kind: 'ask', field: 'practice_lots', index: l.position!, question: `I lotti sul DDT sono ${lots.length}: scrivimi ${lots.length} quantità, es. «6 + 4».`, options: [{ label: 'Lascia aperta', value: 'lascia aperta' }] };
      const product = productFor(l, p, state, taken, l.unit);
      line = {
        ...base, ...product, quantity: total, basis: doc !== null && Math.abs(doc - total) <= EPS ? 'as_document' : 'stated',
        openReason: doc !== null && total < doc - EPS ? `arrivati ${qty(total, l.unit)} su ${qty(doc, l.unit)} del DDT` : null,
        lots: lots.map((x, i) => ({ lot: x.lot, expiry: x.expiry, quantity: answer.quantities[i], lotBasis: 'read' as const, expiryBasis: 'read' as const })),
      };
      said = `${lots.map((x, i) => `${qty(answer.quantities[i], l.unit)} lotto ${x.lot ?? '—'}${x.expiry ? ` (scad. ${dmy(x.expiry)})` : ''}`).join(' + ')} = ${qty(total, l.unit)}${doc !== null && Math.abs(doc - total) > EPS ? ` (sul DDT ${qty(doc, l.unit)})` : ''}`;
      break;
    }
    case 'expiry': {
      line = { ...base, link: l.productId ? 'existing' : 'open', productId: l.productId, newName: null, newUnit: null, linkKey: null, quantity: null, expiry: answer.expiry, expiryBasis: 'confirmed', openReason: null };
      said = `scadenza ${dmy(answer.expiry)} (detta da te: sul DDT non si legge)`;
      break;
    }
    case 'quantity': {
      const u = answer.unit ?? l.unit;
      // Confezione senza prodotto né conversione («1 CFZ», detto «0,25 kg»): la riga prende l'unità detta.
      const lu: UnitOfMeasure = !l.productId && s.unit === null && answer.unit !== null && l.qtyPosted <= EPS ? answer.unit : l.unit;
      const inLine = convertQty(answer.quantity, u, lu);
      const target = l.qtyPosted > EPS ? round4(l.qtyPosted + (inLine ?? 0)) : inLine;
      if (target === null) return blocked(`${headOf(l)} si registra in ${lu}: scrivimi la quantità in ${lu}.`);
      const product = productFor(l, p, state, taken, lu);
      const doc = documentQuantity(s, lu, l.packSize);
      line = { ...base, ...product, unit: lu, quantity: target, basis: 'stated', openReason: doc !== null && target < doc - EPS ? `arrivati ${qty(target, lu)} su ${qty(doc, lu)} del DDT` : null };
      said = `arrivati ${qty(answer.quantity, u)}${doc !== null ? ` (sul DDT ${qty(doc, l.unit)})` : ''}`;
      break;
    }
    case 'open':
      line = { ...base, link: l.productId ? 'existing' : 'open', productId: l.productId, newName: null, newUnit: null, linkKey: null, quantity: null, openReason: `${LEFT_OPEN}: ${answer.why}`.slice(0, 200) };
      said = `resta aperta (${answer.why}): non la carico`;
      break;
    case 'link': {
      const chosen = answer.productId ? state.products.find((x) => x.id === answer.productId) : null;
      if (answer.productId && !chosen) return blocked('Quell\'ingrediente non è più a catalogo: riprendi la pratica.');
      const linkKey = itemKey({ code: l.code, description: l.description });
      line = chosen
        ? { ...base, link: 'existing', productId: chosen.id, newName: null, newUnit: null, linkKey, quantity: null }
        : { ...base, ...productFor({ ...l, productId: null }, p, { ...state, links: [], products: [] }, taken, l.unit), quantity: null };
      said = chosen ? `collegata a ${chosen.name}` : `prodotto nuovo «${line.newName}» in ${line.newUnit}`;
      break;
    }
  }
  return {
    kind: 'ready', title: `Pratica DDT${p.number ? ` ${p.number}` : ''} · ${headOf(l)}`, confirmLabel: 'Salva',
    lines: [
      said,
      ...(line.link === 'new' ? [`Creo il prodotto «${line.newName}» in ${line.newUnit} (fornitore ${p.supplierName}, senza prezzo).`] : []),
      'Salvo nella pratica (la vedi anche nell\'app): nessun carico a magazzino adesso.',
    ],
    resolved: {
      kind: 'draft', receiptId: p.id, documentId: p.documentId, said, ...(answer.kind === 'open' ? { leftOpen: true } : {}), ...(answer.kind === 'link' ? { eachLink: true } : {}),
      command: { mode: 'receive', supplierId: p.supplierId, number: p.number, date: p.date, orderId: p.orderId, receiptId: p.id, incomplete: false, draft: true, documentId: p.documentId, lines: [line] },
    },
    state: { line: l.state, status: p.status, supplier: p.supplierId },
  };
}

/** La scelta resta nella proposta. Ogni residuo è una quantità esplicita nell'unità della riga. */
function intakeQuestion(p: PracticeState, today: string, intake?: DdtIntake): PreviewResult<PracticeResolved> | null {
  const date = intakeDate(p);
  const old = date && date < today;
  const allowed = old && canInitialize(p) && !p.lines.some(leftOpen);
  if (old && !intake) {
    const when = p.document?.deliveryDate ? `La consegna indicata sul DDT risale al ${dmy(date)}` : `Il DDT è del ${dmy(date)}`;
    return {
      kind: 'ask', field: 'practice_intake',
      question: allowed
        ? `${when}. Vuoi registrare la merce ricevuta o iniziare l’inventario con le sole quantità che restano oggi? Le giacenze iniziali valgono solo per prodotti senza movimenti precedenti.`
        : `${when}. Vuoi registrare un arrivo effettivo? Per le giacenze iniziali serve un DDT completo, senza ordine, con un solo lotto per riga e nessun carico precedente.`,
      options: [{ label: 'Arrivo effettivo', value: 'arrival' }, ...(allowed ? [{ label: 'Giacenze iniziali', value: 'initial' }] : [])],
    };
  }
  if (intake?.mode !== 'initial') return null;
  const entries = intake.remaining ?? [];
  if (!allowed || entries.some(r => !p.lines.some(l => l.position === r.position))) {
    return blocked('Verifica la pratica. Questo DDT non può più inizializzare le giacenze.');
  }
  for (const l of p.lines) {
    const quantity = entries.find(r => r.position === l.position)?.quantity;
    const doc = documentQuantity(sheetOf(l)!, l.unit, l.packSize);
    const whole = l.unit === 'pz' || l.unit === 'bustina' || l.unit === 'foglio';
    const invalid = quantity !== undefined && ((doc !== null && quantity > doc) || (whole && !Number.isInteger(quantity)));
    if (quantity === undefined || invalid) {
      return {
        kind: 'ask', field: 'practice_remaining', index: l.position!,
        question: [
          `${headOf(l)}${doc !== null ? ` · sul DDT ${qty(doc, l.unit)}` : ''}.`,
          ...(invalid ? [`Controlla la quantità${whole ? ', deve essere un numero intero' : ''}${doc !== null ? ` fino a ${qty(doc, l.unit)}` : ''}.`] : []),
          `Quanto resta oggi? Scrivi solo il numero in ${l.unit}, anche 0 se è finito.`,
        ].join(' '),
      };
    }
  }
  return null;
}

/** Il riepilogo finale: righe pronte, aperte, conversioni, lotti, prezzi con la loro provenienza. */
async function finalSummary(p: PracticeState, today: string, intake?: DdtIntake, overrides: readonly PracticeOverride[] = []): Promise<PreviewResult<PracticeResolved>> {
  const initial = intake?.mode === 'initial';
  const state = await receiving.loadReceivingState({ supplierId: p.supplierId!, number: null, date: null });
  const taken = new Set(state.takenNames);
  const order = p.orderId ? await ordering.getOrder(p.orderId) : null;
  if (order) {
    const review = await checkSharedOrder(order.marketplaceOrderId, order.id);
    if (review) return review;
  }
  const ready: string[] = [];
  const expired: string[] = [];
  const expiredLots: string[] = [];
  const differences: string[] = [];
  const priceChecks: number[] = [];
  const rowPrices = new Map<number, ReturnType<typeof priceFacts>>();
  const items = new Map<number, string>();
  const checkExpiry = (l: PracticeLineState, lot: string | null, expiry: string | null, amount: number, unit: UnitOfMeasure) => {
    if (!isExpired(expiry, today)) return;
    expired.push(`• ${headOf(l)} · ${lot ? 'lotto ' + lot : 'lotto senza codice'} già scaduto il ${dmy(expiry)}`);
    if (amount > EPS) expiredLots.push(`Riga ${l.position} · ${nameOf(l)} · ${qty(amount, unit)}\nLotto${lot ? ' ' + lot : ''} scaduto il ${dmy(expiry)}.`);
  };
  const conversions: string[] = [];
  const open: string[] = [];
  const lines: DeliveryNoteLine[] = [];
  const prices: PriceWrite[] = [];
  const priceLines: string[] = [];
  let creating = 0;
  // Righe già caricate in parte con il resto detto («Sì, 2 kg»): si carica solo la differenza.
  const rest = p.lines.filter((l) => l.read && !leftOpen(l) && l.qtyPosted > EPS && l.qtyReceived > l.qtyPosted + EPS && l.parts.length === 0);
  for (const l of rest) {
    const s = sheetOf(l)!;
    const docInLine = documentQuantity(s, l.unit, l.packSize);
    checkExpiry(l, l.lot, l.expiry, round4(l.qtyReceived - l.qtyPosted), l.unit);
    const reason = docInLine !== null && l.qtyReceived < docInLine - EPS ? `arrivati ${qty(l.qtyReceived, l.unit)} su ${qty(docInLine, l.unit)} del DDT` : null;
    // Con l'ordine, la differenza oltre il residuo entra separata (come sulle righe nuove): mai un riepilogo che il database rifiuta (P0046).
    const oli = order && l.orderLineItemId ? order.lineItems.find((x) => x.id === l.orderLineItemId) ?? null : null;
    const residual = oli ? convertQty(Math.max(oli.quantity - oli.quantityReceived, 0), oli.unitSnapshot, l.unit) ?? 0 : null;
    const delta = round4(l.qtyReceived - l.qtyPosted);
    const extra = residual !== null && delta > residual + EPS ? round4(delta - residual) : null;
    lines.push({
      ...baseLine(l), link: 'existing', productId: l.productId, newName: null, newUnit: null, linkKey: itemKey({ code: l.code, description: l.description }),
      orderLineId: null, quantity: round4(l.qtyReceived), basis: 'stated', openReason: reason,
      ...(extra !== null ? { extra } : {}),
      ...(oli ? { seenOrderReceived: oli.quantityReceived } : {}),
    });
    ready.push(`• r.${l.position} ${nameOf(l)} · ${qty(delta, l.unit)} · già caricati ${qty(l.qtyPosted, l.unit)}${extra !== null ? ` (${splitText(round4(delta - extra), extra, l.unit)})` : ''}${reason ? ` — ${reason}` : ''}`);
    const row = ready.at(-1)!;
    const lot = lotText(l.lot, l.expiry, l.lotBasis, l.expiryBasis);
    items.set(l.position!, [row, lot, isExpired(l.expiry, today) && '⚠️ Lotto scaduto'].filter(Boolean).join('\n'));
    differences.push(row);
  }
  for (const l of workable(p)) {
    const s = sheetOf(l)!;
    // Ciò che il DDT riporta, nell'unità di magazzino: convertito, oppure × confezione confermata (1 CFZ = 150 pz).
    const docInLine = documentQuantity(s, l.unit, l.packSize);
    // Ricevuto: detto (chat o app) oppure, senza eccezioni, come sul DDT.
    let total: number | null = l.qtyReceived > EPS ? l.qtyReceived + l.parts.reduce((a, x) => a + x.quantity, 0) : docInLine;
    let reason: string | null = null;
    let stockUnit: UnitOfMeasure = l.unit;
    const ov = overrides.find((o) => o.position === l.position);
    let stated = false;
    if (initial) {
      total = intake.remaining!.find(r => r.position === l.position)!.quantity;
      stated = true;
    } else if (ov?.received) {
      // Una confezione senza prodotto né conversione («1 CFZ» → «0,25 kg»): la riga si registra nell'unità detta.
      const free = !l.productId && s.unit === null && ov.received.unit !== null && !ov.link;
      if (free) stockUnit = ov.received.unit!;
      const said = convertQty(ov.received.quantity, ov.received.unit ?? stockUnit, stockUnit);
      if (said === null) reason = `si registra in ${stockUnit}: la quantità detta non si converte`;
      total = said === null || said <= EPS ? null : said;
      if (said !== null && said <= EPS) reason = 'dichiarata non arrivata';
      stated = true;
    }
    if (total === null && !reason) {
      reason = s.unitSaid ? `confezione «${s.unitSaid}» da convertire`
        : s.unit && s.quantity !== null && convertQty(1, s.unit, l.unit) === null ? `il DDT è in ${s.unit}, l'ingrediente in ${l.unit}: nessuna conversione nota`
        : 'quantità da indicare';
    }
    if (s.expiryUnreadable && !l.expiry) { reason = 'scadenza illeggibile: da indicare'; total = null; }
    const chosen = ov?.link?.kind === 'existing' ? ov.link.productId : null;
    // Detto nell'unità dell'ingrediente collegato (DDT in kg, «Latte intero» in l → «riga 1: 12 l»): si registra in quella.
    const linkedUnit = chosen ? state.products.find((x) => x.id === chosen)?.unit ?? null : l.productId ? l.productUnit : null;
    if (!initial && ov?.received?.unit && linkedUnit && linkedUnit !== stockUnit && convertQty(1, ov.received.unit, linkedUnit) !== null) {
      stockUnit = linkedUnit;
      total = convertQty(ov.received.quantity, ov.received.unit, linkedUnit);
      if (total !== null && total <= EPS) total = null;
      else reason = null;
    }
    const product = total === null
      ? { link: 'open' as const, productId: l.productId, newName: null, newUnit: null, linkKey: null }
      : chosen ? { link: 'existing' as const, productId: chosen, newName: null, newUnit: null, linkKey: itemKey({ code: l.code, description: l.description }) }
      : ov?.link?.kind === 'new' ? productFor({ ...l, productId: null }, p, { ...state, links: [], products: [] }, taken, stockUnit)
      : productFor(l, p, state, taken, stockUnit);
    if (product.link === 'existing' && product.productId) {
      const pu = state.products.find((x) => x.id === product.productId)?.unit ?? null;
      if (pu && convertQty(1, stockUnit, pu) === null) { reason = `il DDT è in ${stockUnit}, l'ingrediente in ${pu}: nessuna conversione nota`; total = null; }
    }
    const basis: 'as_document' | 'stated' = stated ? 'stated' : docInLine !== null && total !== null && Math.abs(total - docInLine) <= EPS && l.receivedBasis !== 'stated' && !l.packSize ? 'as_document' : (l.receivedBasis ?? 'as_document');
    if (!initial && total !== null && docInLine !== null && total < docInLine - EPS) reason = `arrivati ${qty(total, stockUnit)} su ${qty(docInLine, stockUnit)} del DDT`;
    // Ordine: oltre il residuo, la parte in più entra separata (fuori ordine).
    let extra: number | null = null;
    const oli = order && l.orderLineItemId ? order.lineItems.find((x) => x.id === l.orderLineItemId) ?? null : null;
    // I lotti della riga, ricomposti dalle sue parti: una riga già divisa (B 1 sull'ordine + B 3 fuori) torna B 4,
    // e il piano si rifà da capo sul residuo di adesso. Una parte fuori ordine senza lotti propri non è un lotto.
    const lotParts = lotsOf(l).slice(1);
    if (oli && total !== null) {
      const residual = convertQty(Math.max(oli.quantity - oli.quantityReceived, 0), oli.unitSnapshot, stockUnit) ?? 0;
      // Oltre il residuo la parte in più entra fuori ordine (residuo a zero: tutta). Con più lotti il residuo riempie i
      // lotti nell'ordine del DDT (splitLotsOnOrder, la stessa regola della RPC).
      if (total > residual + EPS) extra = round4(total - residual);
    }
    const lotsCmd = lotParts.length > 0 && total !== null ? lotsOf(l) : undefined;
    lines.push({
      // Senza ordine l'atteso è ciò che riporta il DDT (come nella 094); con l'ordine lo decide la riga d'ordine.
      ...baseLine(l), ...product, unit: stockUnit, orderLineId: null, expected: order || initial ? null : docInLine, quantity: total === null ? null : round4(total), basis, openReason: reason,
      // Una riga con parti di prima e ora senza lotti né parte fuori ordine: «lots: []» toglie le parti non caricate.
      ...(lotsCmd ? { lots: lotsCmd } : l.parts.length > 0 && extra === null && total !== null ? { lots: [] } : {}),
      ...(extra !== null ? { extra } : {}),
      // Il residuo da cui vengono «sull'ordine» e «fuori ordine»: il database lo ricontrolla sotto lock.
      ...(oli ? { seenOrderReceived: oli.quantityReceived } : {}),
      ...(l.packSize ? { pack: { size: l.packSize, basis: l.packBasis ?? 'stated', remember: false } } : {}),
    });
    if (product.link === 'new') creating++;
    const target = product.link === 'existing' ? state.products.find((x) => x.id === product.productId)?.name ?? nameOf(l) : product.link === 'new' ? `nuovo «${product.newName}»` : nameOf(l);
    if (total === null) {
      open.push(`• r.${l.position} ${target} — ${reason}`);
      items.set(l.position!, `${l.position}. ${target} · Esclusa dal carico · ${reason}`);
      continue;
    }
    const before = expiredLots.length;
    if (total > EPS) {
      if (lotsCmd) for (const batch of lotsCmd) checkExpiry(l, batch.lot, batch.expiry, batch.quantity, stockUnit);
      else checkExpiry(l, l.lot, l.expiry, total, stockUnit);
    }
    // Più lotti e una parte fuori ordine: dove va ogni kg, lotto per lotto, prima del tocco.
    const split = lotsCmd && extra !== null ? splitLotsOnOrder(lotsCmd, round4(total - extra)).filter((x) => x.quantity > EPS) : null;
    const partText = (xs: { quantity: number; lot: string | null; expiry: string | null; lotBasis: string | null; expiryBasis: string | null }[]) =>
      xs.map((x) => `${qty(x.quantity, stockUnit)} ${lotText(x.lot, x.expiry, x.lotBasis, x.expiryBasis)}`).join(' + ');
    const lotsShown = lotsCmd
      ? lotsCmd.map((x) => `${qty(x.quantity, stockUnit)} ${lotText(x.lot, x.expiry, x.lotBasis, x.expiryBasis)}`).join(' + ')
      : lotText(l.lot, l.expiry, l.lotBasis, l.expiryBasis);
    const ordered = oli ? ` (ordinati ${qty(oli.quantity, oli.unitSnapshot)})` : order ? ' (non nell\'ordine)' : '';
    const documented = initial && docInLine !== null ? ` (sul DDT ${qty(docInLine, stockUnit)})` : '';
    const start = ready.length;
    ready.push(`• r.${l.position} ${target} · ${qty(total, stockUnit)}${documented}${split ? ' sul DDT' : ''}${ordered}${extra !== null ? ` (${splitText(round4(total - extra), extra, stockUnit)})` : ''}${lotsShown && !split ? ` · ${lotsShown}` : ''}${reason ? ` — ${reason}` : ''}`);
    if (split) {
      const on = split.filter((x) => !x.off);
      const off = split.filter((x) => x.off);
      if (on.length > 0) ready.push(`   sull'ordine ${qty(round4(total - extra!), stockUnit)}: ${partText(on)}`);
      ready.push(`   ${qty(extra!, stockUnit)} fuori ordine, dalla riga del DDT: ${partText(off)}`);
    }
    const priorConversions = conversions.length;
    if (l.packSize && s.quantity !== null && (initial || suggestedPack(s.description, s.unit ?? s.unitSaid, s.quantity))) {
      conversions.push(`• ${nameOf(l)} · ${s.quantity} × ${l.packSize} = ${qty(docInLine!, stockUnit)} sul documento${l.packSize === 1 ? ' (ogni confezione vale un pezzo)' : ''}.`);
    } else if (l.packSize && s.unitSaid && s.quantity !== null) {
      conversions.push(`• ${nameOf(l)}: Sul DDT: ${formatQty(s.quantity)} ${s.quantity === 1 ? 'confezione' : 'confezioni'} (${s.unitSaid}) · Ricevute: ${formatQty(total)} ${pieces(l, stockUnit)} (1 ${s.unitSaid} = ${formatQty(l.packSize)} ${stockUnit}${l.packBasis === 'remembered' ? ', formato ricordato' : ''})`);
    }
    const name = product.link === 'new' ? product.newName : target;
    const row = [
      `${l.position}. ${name} · ${qty(total, stockUnit)}${documented}${ordered}${product.link === 'new' ? ' · Nuovo' : ''}`,
      ...(split ? ready.slice(start + 1) : [
        ...(extra !== null ? [splitText(round4(total - extra), extra, stockUnit)] : []),
        ...(lotsShown ? [lotsShown] : []),
      ]),
      ...(reason ? [reason] : []),
    ];
    if (conversions.length !== priorConversions) {
      const pack = l.packSize && s.unitSaid && s.quantity !== null && docInLine === total && !initial
        ? `${formatQty(s.quantity)} ${s.quantity === 1 ? 'confezione' : 'confezioni'} (${s.unitSaid}) = ${formatQty(total)} ${pieces(l, stockUnit)}${l.packBasis === 'remembered' ? ' (formato ricordato)' : ''}`
        : conversions.at(-1)!;
      row.push(pack);
    }
    if (expiredLots.length > before) row.push('⚠️ Lotto scaduto');
    items.set(l.position!, row.join('\n'));
    let difference = reason;
    if (extra !== null) difference = `${qty(extra, stockUnit)} fuori ordine`;
    else if (order && !oli) difference = 'fuori ordine';
    else if (!initial && docInLine !== null && total > docInLine + EPS) difference = `arrivati ${qty(total, stockUnit)} su ${qty(docInLine, stockUnit)} del DDT`;
    if (difference) differences.push(`Riga ${l.position} · ${name} · ${difference}`);
    // Prezzo: sul documento, normalizzato sulla quantità DEL DOCUMENTO (mai sulla ricevuta).
    const facts = priceFacts(s, stockUnit, l.packSize);
    rowPrices.set(l.position!, facts);
    if (facts.status !== 'unknown' || facts.lineNet !== null) {
      const docStock = documentQuantity(s, stockUnit, l.packSize);
      prices.push({ position: l.position!, normalized: facts.normalized, normalizedUnit: facts.normalizedUnit, quantity: docStock, unit: docStock !== null ? stockUnit : null, name: nameOf(l) });
      if (facts.discount || l.packSize || facts.status === 'to_verify') priceLines.push(`• ${nameOf(l)}: ${priceText(facts)}${facts.status === 'to_verify' ? ' — da verificare' : ''}`);
    }
  }
  const leftAlready = p.lines.filter((l) => l.read && leftOpen(l));
  for (const l of leftAlready) {
    open.push(`• r.${l.position} ${nameOf(l)} — ${l.openReason}`);
    items.set(l.position!, `${l.position}. ${nameOf(l)} · Esclusa dal carico · ${l.openReason}`);
  }
  const sheet = p.lines.flatMap((l) => (l.read ? [sheetOf(l)!] : []));
  const a = p.document?.amounts;
  const eur = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toFixed(2).replace('.', ',')} €`);
  const goods = goodsCheck(sheet, a?.goods ?? null);
  const amountsLine = a && (a.goods !== null || a.total !== null)
    ? `Importi del DDT: merce ${eur(a.goods)}${goods ? (goods.ok ? ' (= somma delle righe)' : ` — somma delle righe ${eur(goods.sum)}, i conti non tornano`) : ''} · trasporto ${eur(a.transport)} · IVA ${eur(a.vat)}${a.other !== null ? ` · altro ${eur(a.other)}` : ''} · totale ${eur(a.total)}`
    : null;
  const loading = lines.filter((x) => (x.quantity ?? 0) > EPS);
  if (initial && (open.length > 0 || lines.length !== p.lines.length)) return blocked(['Completa ogni riga prima di inizializzare le giacenze.', ...open].join('\n'));
  if (!initial && loading.length === 0) {
    return blocked(['Di questa pratica non c\'è nessuna riga che posso caricare adesso:', ...open.slice(0, 10), 'Completa le righe dall\'app o dimmi le quantità arrivate.'].join('\n'));
  }
  // Le righe che la ricevuta elencherà: una per lotto e una per la parte fuori ordine (la ricevuta conta i movimenti).
  const moves = loading.reduce((t, x) => t + (x.lots && x.extra ? splitLotsOnOrder(x.lots, x.quantity! - x.extra).filter((y) => y.quantity > EPS).length
    : x.lots ? x.lots.filter((y) => y.quantity > EPS).length
    : x.extra ? (x.quantity! - x.extra > EPS ? 2 : 1) : 1), 0);
  const withoutPrice = prices.length === 0;
  const partial = p.document?.coverage === 'partial';
  // Resta aperta se qualcosa non si carica, se la lettura è parziale o se una riga arriva solo in parte.
  const stays = open.length > 0 || partial || lines.some((x) => x.openReason && (x.quantity ?? 0) > EPS);
  const command: receiving.DeliveryNoteCommand = {
    mode: 'receive', supplierId: p.supplierId, number: p.number, date: p.date, orderId: p.orderId,
    receiptId: p.id, incomplete: partial, documentId: p.documentId, lines, ...(initial ? { initialStock: true } : {}),
  };
  const repeat = initial ? null : await receiving.previewRepeat(command);
  if (repeat) command.repeatReview = repeat.review;
  // I prezzi sono quelli del documento, anche per le righe rimaste aperte o caricate in precedenza.
  const detailPrices: string[] = [];
  if (longDdt(p)) {
    for (const l of p.lines) {
      if (!l.read) continue;
      const facts = rowPrices.get(l.position!) ?? priceFacts(sheetOf(l)!, l.unit, l.packSize);
      const label = priceText(facts);
      if (!label) continue;
      if (facts.status === 'to_verify') priceChecks.push(l.position!);
      detailPrices.push(`${l.position}. ${nameOf(l)}\n${label}${facts.status === 'to_verify' ? ' · ⚠️ Da verificare' : ''}`);
    }
  }
  const ddt = longDdt(p) ? ddtPreview({
    number: p.number, supplier: p.supplierName!, date: p.date, delivery: p.document?.deliveryDate ?? null,
    orderDate: order?.orderDate ?? null, amounts: a, goods, initial, loading: loading.length, moves, creating,
    zero: initial ? lines.length - loading.length : 0, open: open.length, partial, stays, foreign: p.foreignPending.length,
    repeat: repeat?.message, expired: expiredLots, differences, checkPrices: priceChecks, prices: detailPrices,
    items: [
      ...[...items].sort(([i], [j]) => i - j).map(([, row]) => row.replace(/^• r\.(\d+) /u, '$1. ')),
      ...p.foreignPending.map(x => `Altro DDT${x.documentNumber ? ' ' + x.documentNumber : ''} · ${x.description} · ${qty(x.quantity, x.unit)} · Resta in bozza`),
    ],
  }) : undefined;
  return {
    ...(ddt ? { ddt } : {}),
    kind: 'ready',
    title: `${initial ? 'Giacenze iniziali' : 'Registra carico'} · DDT${p.number ? ` ${p.number}` : ''} · ${p.supplierName}`,
    confirmLabel: repeat ? 'È un’altra consegna' : 'Registra carico',
    lines: [
      ...(repeat ? [repeat.message] : []),
      ...(expired.length ? [`⚠️ Attenzione ai lotti scaduti. Oggi è il ${dmy(today)}.`, ...expired, 'Se confermi, la quantità entra in magazzino. La produzione esclude i lotti scaduti.'] : []),
      ...(initial ? ['Registro solo le quantità rimaste oggi. Le righe a zero si chiudono senza movimenti.'] : intake ? ['Hai scelto di registrare un arrivo effettivo.'] : []),
      `DDT${p.number ? ` ${p.number}` : ''} del ${dmy(p.date)}${p.document?.deliveryDate ? ` · consegna ${dmy(p.document.deliveryDate)}` : ''} · ${p.supplierName} · ${order ? `ordine del ${dmy(order.orderDate)}` : 'senza ordine'}`,
      ...(order ? ['Ordinato, documentato e ricevuto restano sulla stessa riga; ciò che non è nell\'ordine entra come non ordinato.'] : []),
      initial ? 'Quantità rimaste oggi' : `Pronte da caricare (${ready.length}):`, ...ready,
      ...(conversions.length > 0 ? ['Conversioni:', ...conversions] : []),
      ...(open.length > 0 ? [`Restano aperte, non le carico (${open.length}):`, ...open] : []),
      ...(partial ? ['Lettura parziale (foto tagliata): potrebbero mancare righe. Il ricevimento NON risulterà completo.'] : []),
      withoutPrice
        ? 'Sul DDT non ho trovato prezzi per queste righe.'
        : 'Il carico conserva i prezzi sul DDT. Per usarli nelle ricette serve una conferma separata.',
      ...priceLines,
      ...(amountsLine ? [amountsLine] : []),
      // Sessione di un ordine con più DDT: la conferma carica solo questo DDT; le bozze degli altri restano loro.
      ...(p.foreignPending.length > 0 ? [
        `Nella stessa sessione dell'ordine restano in bozza righe di un altro DDT: non le carico, restano da confermare (${p.foreignPending.length}):`,
        ...p.foreignPending.slice(0, 10).map((x) => `• ${x.description} · ${qty(x.quantity, x.unit)}${x.documentNumber ? ` (DDT ${x.documentNumber})` : ''}`),
      ] : []),
      `Alla conferma ${creating > 0 ? `creo ${creating === 1 ? 'un prodotto' : `${creating} prodotti`} (senza prezzo), ` : ''}collego le righe al fornitore${moves ? ` e carico a magazzino ${moves === 1 ? 'una riga' : `${moves} righe`}` : ' senza registrare movimenti'}. ${stays ? 'La pratica resta aperta per ciò che manca.' : 'La pratica si chiude.'}`,
    ],
    resolved: {
      kind: 'post', receiptId: p.id, supplierName: p.supplierName!, number: p.number, documentId: p.documentId, prices, priceLines, amountsLine,
      command,
    },
    // Anche i prodotti scelti: un ingrediente creato intanto dal sito (stesso codice) cambia il riepilogo, non nasce due volte.
    state: {
      repeat: repeat?.review, expired, intakeDate: intakeDate(p),
      // Solo le righe d'ordine di QUESTO DDT: la farina di un altro DDT della sessione non invalida il riepilogo dello zucchero.
      lines: p.lines.map((l) => [l.id, l.state]), status: p.status, supplier: p.supplierId,
      order: order ? order.lineItems.filter((li) => p.lines.some((l) => l.orderLineItemId === li.id)).map((li) => [li.id, li.quantityReceived]) : null,
      products: lines.map((x) => [x.key, x.link, x.productId, x.newName]),
    },
  };
}

/** Righe caricate con la confezione confermata il cui prezzo normalizzato non è sul documento (passo accessorio mancato). */
function missingPrices(p: PracticeState): PriceWrite[] {
  return p.lines.flatMap((l) => {
    const s = sheetOf(l);
    if (!s || !l.packSize || !l.read || l.read.normalized !== null || (!p.initialStock && loadedOf(l) <= EPS)) return [];
    const f = priceFacts(s, l.unit, l.packSize);
    return f.normalized === null ? [] : [{ position: l.position!, normalized: f.normalized, normalizedUnit: f.normalizedUnit, quantity: s.quantity! * l.packSize, unit: l.unit, name: nameOf(l) }];
  });
}

async function previewPractice(payload: PracticePayload, ctx: ActionContext): Promise<PreviewResult<PracticeResolved>> {
  const p = await loadPractice(payload.receiptId, payload.documentId);
  const name = `DDT${p.number ? ` ${p.number}` : ''}`;
  const link = practiceLink(p.id, p.documentId);
  if (p.status === 'cancelled') return blocked(`La pratica del ${name} è stata annullata.`);
  const answer = payload.answer ?? null;

  // Prezzi da completare dopo un carico (passo accessorio fallito): si rifà solo quello, anche da solo alla ripresa.
  const missing = missingPrices(p);
  if (answer?.kind === 'prices' || (!answer && missing.length > 0)) {
    if (!p.documentId) return blocked('Questa pratica non ha un documento archiviato.');
    const prices = missing;
    if (prices.length === 0) return { kind: 'done', message: `I prezzi del ${name} sono già completi sul documento.` };
    return {
      kind: 'ready', title: `Completa i prezzi · ${name}`, confirmLabel: 'Completa prezzi',
      lines: ['Il carico è già registrato; manca solo questo passo sul documento:', ...prices.map((x) => `• ${x.name}: ${x.normalized} €/${x.normalizedUnit}`), 'Solo sul documento: nessun carico, nessun prezzo del catalogo.'],
      resolved: { kind: 'prices', receiptId: p.id, documentId: p.documentId, prices, priceLines: [] },
      state: { prices: prices.map((x) => x.position) },
    };
  }
  // Chiusa anche quando il ricevimento resta aperto per un altro DDT della sessione (la farina in bozza): questo DDT è registrato.
  if (practiceClosed(p)) {
    if ((ctx.channel === 'telegram' || ctx.channel === 'web') && longDdt(p)) {
      const prices = priceHint(p.number, p.lines.some(l => (l.read?.normalized ?? 0) > 0));
      return { kind: 'done', message: closedDdtMessage(p, ctx.today, prices) };
    }
    const posted = p.lines.filter((l) => loadedOf(l) > EPS || p.initialStock);
    return {
      kind: 'done',
      message: [`La pratica del ${name}${p.supplierName ? ` di ${p.supplierName}` : ''} è chiusa: merce già registrata, non carico nulla una seconda volta.`,
        ...(p.initialStock ? ['Giacenze iniziali già registrate.'] : []),
        ...posted.slice(0, 15).map((l) => `• ${nameOf(l)}: ${qty(loadedOf(l), l.unit)}`),
        ...closedHints(p, ctx.today), ...(link ? [link] : [])].join('\n'),
    };
  }

  // Fornitore: un vecchio pulsante non cambia il fornitore già collegato; lo stesso fornitore → la prossima domanda.
  if (answer?.kind === 'supplier') {
    if (p.supplierId && p.supplierId !== answer.supplierId) return blocked(`Il ${name} è già collegato a ${p.supplierName}: non lo cambio da qui.`);
    if (!p.supplierId) {
      const supplier = ctx.catalog.suppliers.find((s) => s.id === answer.supplierId);
      if (!supplier) return blocked('Quel fornitore non è tra i fornitori della tua pasticceria.');
      return linkProposal(p, supplier);
    }
  }
  if (!p.supplierId && (payload.added || payload.supplierSearch)) return supplierQuestion(p, ctx, { added: payload.added, said: payload.supplierSearch });
  // Da qui la risposta sul fornitore è già nella pratica: si passa a ciò che manca.
  const current = answer?.kind === 'supplier' ? null : answer;

  const state = p.supplierId ? await receiving.loadReceivingState({ supplierId: p.supplierId, number: null, date: null }) : null;
  const q = nextQuestion(p, state?.links ?? [], state?.products ?? [], current, payload.reask !== false);
  if (q?.kind === 'supplier_missing') return supplierQuestion(p, ctx);
  if (q?.kind === 'remember') return askFor(q, p, state!.links, state!.products, current);
  if (current?.kind === 'links' && current.choice !== 'each') return draftLinks(p, current.choice);
  if (current && current.kind !== 'links') {
    // La risposta riguarda una riga che nel frattempo è stata completata (anche dall'app): non la riscrivo.
    return draftAnswer(p, current);
  }
  if (q) return askFor(q, p, state!.links, state!.products, null);
  const question = intakeQuestion(p, ctx.today, payload.intake);
  if (question) return question;
  return finalSummary(p, ctx.today, payload.intake, payload.overrides);
}

const BASIS = { as_document: 'quantità sul DDT', stated: 'quantità indicata da te' };
function expirySource(p: PracticeState | null, id: string, expiry: string): string {
  const line = p?.lines.flatMap(l => [l, ...l.parts]).find(x => x.id === id && x.expiry === expiry);
  if (line?.expiryBasis === 'read') return ' (letta sul DDT)';
  if (line?.expiryBasis === 'corrected') return ' (corretta)';
  if (line?.expiryBasis === 'confirmed') return ' (confermata)';
  return '';
}

async function applyPractice(resolved: PracticeResolved, ctx: ActionContext) {
  const link = practiceLink(resolved.receiptId, resolved.documentId);
  const next = { actionId: PRACTICE, payload: { receiptId: resolved.receiptId, documentId: resolved.documentId } };
  switch (resolved.kind) {
    case 'supplier': {
      const out = await receiving.setReceiptSupplier(resolved.receiptId, resolved.supplierId);
      return { lines: [`Pratica collegata a ${withStop(out.supplierName)}${out.changed ? '' : ' (Era già collegata.)'}`], next };
    }
    case 'draft': {
      await receiving.receiveDeliveryNote(resolved.command, ctx.requestKey);
      // Dopo una scelta «riga per riga» si resta riga per riga; dopo «Lascia aperta» quella riga non si richiede subito.
      const payload = { ...next.payload, ...(resolved.leftOpen ? { reask: false } : {}), ...(resolved.eachLink ? { answer: { kind: 'links' as const, choice: 'each' as const } } : {}) };
      return { lines: [`Salvato nella pratica: ${resolved.said}.`], next: { ...next, payload } };
    }
    case 'prices': {
      const done = await writePrices(resolved.documentId, resolved.prices);
      return { lines: [done.message] };
    }
    case 'post': {
      const { outcome } = await receiving.receiveDeliveryNote(resolved.command, ctx.requestKey);
      // Righe del DDT con una parte fuori ordine e più di una parte caricata (lotti): la ricevuta le riassume.
      const groups = new Map<string, typeof outcome.posted>();
      for (const x of outcome.posted) groups.set(x.partOf ?? x.lineId, [...(groups.get(x.partOf ?? x.lineId) ?? []), x]);
      const split = new Map([...groups].filter(([, g]) => g.length > 1 && g.some((x) => x.offOrder)));
      const byLot = new Set(resolved.command.lines.filter(l => (l.lots?.length ?? 0) > 1).map(l => l.lineId));
      const quantitySource = (x: typeof outcome.posted[number]) => {
        const id = x.partOf ?? x.lineId;
        if (byLot.has(id)) return ' (ripartizione per lotto indicata da te)';
        if (split.has(id)) return x.basis === 'stated' ? ' (totale indicato da te)' : ' (totale sul DDT)';
        return x.basis ? ` (${BASIS[x.basis]})` : '';
      };
      const priceOutcome = resolved.documentId && resolved.prices.length ? await writePrices(resolved.documentId, resolved.prices) : null;
      // Chiusa = la pratica di QUESTO DDT (nella sessione di un ordine il ricevimento può restare aperto per un altro).
      const after = await loadPractice(resolved.receiptId, resolved.documentId).catch(() => null);
      const status = outcome.status === 'completed' || (after && practiceClosed(after)) ? 'chiusa' : outcome.status === 'partial' ? 'aperta per ciò che manca' : outcome.status ?? 'aperta';
      const posted = outcome.posted.map((x) => `• ${x.name}: ${qty(x.quantity, x.unit)}${quantitySource(x)}${x.lot ? ` · lotto ${x.lot}` : ''}${x.expiry ? ` · scad. ${dmy(x.expiry)}${expirySource(after, x.lineId, x.expiry)}` : ''}${x.offOrder ? ' · fuori ordine' : split.has(x.partOf ?? x.lineId) ? ' · sull\'ordine' : ''}`);
      const zero = resolved.command.initialStock ? resolved.command.lines.filter(l => l.quantity === 0).map(l => `• ${l.description} · 0 ${l.unit}, nessun movimento.`) : [];
      // Una riga del DDT divisa fra ordine e fuori ordine: dove sono finiti tutti i suoi kg, in una riga.
      const splitLines = [...split.values()].map((g) => {
        const sum = (xs: typeof g) => round4(xs.reduce((t, x) => t + x.quantity, 0));
        const lots = (xs: typeof g) => xs.map((x) => `${qty(x.quantity, x.unit)}${x.lot ? ` lotto ${x.lot}` : ''}`).join(' + ');
        const on = g.filter((x) => !x.offOrder);
        const off = g.filter((x) => x.offOrder);
        return `Dalla stessa riga del DDT, ${g[0].name} ${qty(sum(g), g[0].unit)}: ${on.length > 0 ? `${qty(sum(on), g[0].unit)} sull'ordine (${lots(on)}) + ` : ''}${qty(sum(off), g[0].unit)} fuori ordine (${lots(off)}).`;
      });
      const hints = priceHint(resolved.number, !!priceOutcome?.saved && resolved.prices.some(x => (x.normalized ?? 0) > 0));
      const prices = [...resolved.priceLines, ...(resolved.amountsLine ? [resolved.amountsLine] : [])];
      const lines = [
        `DDT${resolved.number ? ` ${resolved.number}` : ''} di ${resolved.supplierName}: ${resolved.command.initialStock ? 'giacenze iniziali registrate' : 'merce registrata a magazzino'}${outcome.replayed ? ' (già registrata: nessun secondo carico)' : ''}.`,
        ...(outcome.created.length > 0 ? [`Prodotti creati (${outcome.created.length}, senza prezzo): ${outcome.created.map((x) => x.name).join(', ')}.`] : []),
        ...(outcome.posted.length ? [`Caricato (${outcome.posted.length} ${outcome.posted.length === 1 ? 'riga' : 'righe'}):`] : []),
        ...posted, ...zero, ...splitLines,
        ...(outcome.open.length > 0 ? [`Righe ancora aperte (${outcome.open.length}):`, ...outcome.open.map((o) => `• ${o.description} — ${o.reason}`)] : ['Righe ancora aperte: nessuna.']),
        ...(priceOutcome ? [priceOutcome.message] : []),
        ...hints, ...prices,
        ...[ddtLink(resolved.documentId)].filter((line): line is string => !!line),
        `Pratica ${status}.${link ? ` ${link}` : ''}`,
      ];
      if (!longDdt(after, resolved.command)) return { lines };

      // La ricevuta integrale resta disponibile anche sul sito. In chat ogni voce è consultabile separatamente.
      const created = new Map(outcome.created.map(x => [x.id, x.name]));
      const items = outcome.posted.map((x, i) => [
        posted[i],
        ...(created.delete(x.productId) ? ['prodotto nuovo, senza prezzo'] : []),
        ...(isExpired(x.expiry, ctx.today) ? ['⚠️ lotto scaduto'] : []),
      ].join(' · '));
      items.push(...zero, ...splitLines,
        ...outcome.open.map(o => `• ${o.description} · riga aperta · ${o.reason}`),
        ...[...created.values()].map(name => `• ${name} · prodotto nuovo, senza prezzo`));
      const notices = priceOutcome && !priceOutcome.saved ? [`⚠️ ${priceOutcome.message}`] : hints;
      const overview = receiptOverview(resolved, outcome, ctx.today, status === 'chiusa', notices);
      return {
        lines, ddt: {
          overview, items, prices: [...prices, ...(priceOutcome ? [priceOutcome.message] : [])],
          ...(priceOutcome ? { priceNotice: priceOutcome.message } : {}),
        },
      };
    }
  }
}

/** Prezzi normalizzati sul documento: passo accessorio dopo il carico. Non lancia, dice com'è andata. */
async function writePrices(documentId: string, prices: readonly PriceWrite[]) {
  try {
    for (const x of prices) {
      if (x.normalized === null && x.quantity === null) continue;
      await setNormalizedPrice(documentId, x.position, x.normalized, x.normalizedUnit, x.quantity, x.unit);
    }
    return { saved: true, message: 'Prezzi: salvati sul DDT come prezzi solo documentali. Il catalogo resta invariato.' };
  } catch (error) {
    return { saved: false, message: `Non ho aggiornato i prezzi sul DDT (${reasonOf(error)}). Il carico è registrato. Riprendi la pratica e tocca «Completa prezzi» per salvare solo i prezzi.` };
  }
}

export const practice: WriteAction<PracticePayload, PracticeResolved> = {
  id: PRACTICE, kind: 'write', domain: 'ricevimenti', roles: WRITERS, idempotent: true,
  effects: 'Completa il DDT e lo collega a un fornitore esistente. «Salva» aggiorna la bozza. Per le consegne passate chiede se registrare un arrivo o, quando possibile, le giacenze iniziali. Solo la conferma finale crea i prodotti senza prezzo e registra le quantità, separando i lotti e la parte fuori ordine. Per le giacenze iniziali chiede il residuo di ogni riga e chiude le righe a zero senza movimenti. I prezzi restano sul DDT.',
  service: 'goodsReceipts.receiveDeliveryNote (draft / carico) + setReceiptSupplier + documents.setNormalizedPrice',
  schema: practiceSchema,
  preview: previewPractice,
  apply: applyPractice,
};

// ── Risposte scritte o toccate alle domande della pratica ────────────────────
/** Una scadenza detta: «20/12/2026», «20/12/26», «20/12» (la prossima, mai nel passato). */
export function expiryOf(reply: string, today: string): string | null {
  const said = reply.trim().replace(/^scad\w*\s*[:.]?\s*/iu, '');
  const full = isoOf(said);
  if (full) return full;
  const m = /^(\d{1,2})[/.\-](\d{1,2})$/u.exec(said);
  if (!m) return null;
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const iso = isoOf(`${m[1]}/${m[2]}/${y}`);
    if (iso && iso >= today) return iso;
  }
  return null;
}

/**
 * La risposta alla domanda `field` sulla riga `position`: il payload con la risposta, o null se la risposta non
 * è per questa domanda. Il nome di un fornitore lo risolve il motore (`supplierId`).
 */
export function practiceAnswer(field: string, position: number | undefined, reply: string, payload: Record<string, unknown>, today: string, supplierId: string | null): Record<string, unknown> | null {
  const said = reply.trim();
  const base = { receiptId: payload.receiptId, ...(payload.documentId ? { documentId: payload.documentId } : {}) };
  const current = (payload.answer ?? null) as PracticeAnswer | null;
  const leave = /^lascia(?:la)? aperta$/iu.test(said);
  const number = (text: string) => {
    const m = /^(\d+(?:[.,]\d+)?)$/u.exec(text.trim());
    return m ? Number(m[1].replace(',', '.')) : null;
  };
  switch (field) {
    case 'practice_intake': {
      if (/^(?:arrival|arrivo(?: effettivo)?)$/iu.test(said)) return { ...payload, intake: { mode: 'arrival' } };
      if (/^(?:initial|giacenze iniziali|inventario)$/iu.test(said)) return { ...payload, intake: { mode: 'initial' } };
      return null;
    }
    case 'practice_remaining': {
      const intake = intakeSchema.safeParse(payload.intake);
      if (position === undefined || !intake.success || intake.data.mode !== 'initial' || !/^\d+(?:[.,]\d{1,4})?$/u.test(said)) return null;
      const quantity = number(said);
      if (quantity === null || quantity > 1_000_000) return null;
      const prior = (intake.data.remaining ?? []).filter(r => r.position !== position);
      return { ...payload, intake: { mode: 'initial', remaining: [...prior, { position, quantity }] } };
    }
    case 'practice_pack_unit': {
      if (position === undefined) return null;
      const format = /^pack:(\d+)$/u.exec(said);
      if (said !== 'pieces' && !format) return null;
      return { ...base, answer: { kind: 'pack', position, size: format ? Number(format[1]) : 1, remember: false } };
    }
    case 'practice_supplier':
      // «Fornitore aggiunto»: si rilegge (pratica e anagrafica), non si collega nulla da solo.
      if (said === 'controlla' || fold(said) === fold(ADDED_SUPPLIER)) return { ...base, added: true };
      if (said.startsWith('fornitore:')) return { ...base, answer: { kind: 'supplier', supplierId: said.slice(10) } };
      if (supplierId) return { ...base, answer: { kind: 'supplier', supplierId } };
      // Un nome che non indica UN fornitore: la pratica cerca e propone (mai il più simile da solo).
      return said ? { ...base, supplierSearch: said.slice(0, 200) } : null;
    case 'practice_pack': {
      if (position === undefined) return null;
      if (leave) return { ...base, answer: { kind: 'open', position, why: 'confezione da convertire' } };
      const remembered = /^confezione:(\d+(?:\.\d+)?):ricordata$/u.exec(said);
      if (remembered) return { ...base, answer: { kind: 'pack', position, size: Number(remembered[1]), remember: false } };
      // «0,25 kg»: non il formato ma la quantità arrivata, nella sua unità (la riga si registra in kg).
      const weighed = /^(\d+(?:[.,]\d+)?)\s*(kg|g|l|ml)$/iu.exec(said);
      if (weighed) return { ...base, answer: { kind: 'quantity', position, quantity: Number(weighed[1].replace(',', '.')), unit: weighed[2].toLowerCase() } };
      const n = number(said.replace(/\s*(?:uova|pezzi|pz|uovo)$/iu, ''));
      return n && n > 0 ? { ...base, answer: { kind: 'pack', position, size: n, remember: null } } : null;
    }
    case 'practice_remember': {
      if (current?.kind !== 'pack') return null;
      const yes = /^(?:ricorda:si|s[iì](?:,? ricordalo)?|ricordalo)$/iu.test(said);
      const no = /^(?:ricorda:no|no|solo questa volta)$/iu.test(said);
      if (!yes && !no) return null;
      return { ...base, answer: { ...current, remember: yes } };
    }
    case 'practice_lots': {
      if (position === undefined) return null;
      if (leave) return { ...base, answer: { kind: 'open', position, why: 'lotti da dividere' } };
      const parts = said.replace(/\s*(?:kg|g|l|ml|pz)\b/giu, '').split(/\s*(?:\+|,|e)\s*/u).map(number);
      if (parts.length < 2 || parts.some((x) => x === null || !(x > 0))) return null;
      return { ...base, answer: { kind: 'lots', position, quantities: parts as number[] } };
    }
    case 'practice_expiry': {
      if (position === undefined) return null;
      if (leave) return { ...base, answer: { kind: 'open', position, why: 'scadenza illeggibile' } };
      const iso = expiryOf(said, today);
      return iso ? { ...base, answer: { kind: 'expiry', position, expiry: iso } } : null;
    }
    case 'practice_quantity': {
      if (position === undefined) return null;
      if (leave) return { ...base, answer: { kind: 'open', position, why: 'quantità non arrivata o da verificare' } };
      const m = /^(\d+(?:[.,]\d+)?)\s*(kg|g|l|ml|pz)?$/iu.exec(said);
      if (!m) return null;
      return { ...base, answer: { kind: 'quantity', position, quantity: Number(m[1].replace(',', '.')), unit: (m[2]?.toLowerCase() ?? null) as UnitOfMeasure | null } };
    }
    case 'practice_links': {
      const m = /^collega:(stessi|nuovi|righe)$/u.exec(said) ?? (/^s[iì](?:,? sono quelli)?$/iu.test(said) ? [said, 'stessi'] : /^prodotti nuovi$/iu.test(said) ? [said, 'nuovi'] : /^riga per riga$/iu.test(said) ? [said, 'righe'] : null);
      if (!m) return null;
      return { ...base, answer: { kind: 'links', choice: m[1] === 'stessi' ? 'same' : m[1] === 'nuovi' ? 'new' : 'each' } };
    }
    case 'practice_link': {
      if (position === undefined) return null;
      if (fold(said) === 'nuovo' || fold(said) === 'prodotto nuovo') return { ...base, answer: { kind: 'link', position, productId: null } };
      if (said.startsWith('prodotto:')) return { ...base, answer: { kind: 'link', position, productId: said.slice(9) } };
      return null;
    }
    default:
      return null;
  }
}

/** «riprendi DDT 3304»: la pratica aperta con quel numero (nessuna lettura). */
export const RESUME = /^(?:riprendi|continua|apri)\s+(?:la\s+)?(?:pratica\s+(?:del\s+)?)?ddt\s*(?:n[°.]?\s*)?([A-Za-z0-9\-/.]{1,30})$/iu;

