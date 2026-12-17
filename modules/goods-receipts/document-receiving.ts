// =============================================================================
// modules/goods-receipts/document-receiving.ts — DDT → catalogo → ricevimento.
//
// Un solo comando (`receive_delivery_note`, 094) crea i prodotti nuovi, salva i
// collegamenti verificati, scrive le righe del ricevimento con ciò che riporta
// il documento e carica la merce dichiarata arrivata, in UNA transazione. Lo
// stock si muove comunque solo da `complete_purchase_receipt`, chiamata lì dentro.
//
// Chat e sito non hanno un percorso diverso: la chat prepara il comando da una
// lettura, il sito prosegue sullo stesso ricevimento con i servizi di sempre.
// Questo file: stato da leggere prima del riepilogo, comando validato, esito
// VERIFICATO sul ricevimento riletto. L'allegato è un passo a parte (può fallire
// fuori dalla transazione senza perdere nulla).
// =============================================================================
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import type { Json } from '@/lib/database.generated';
import type { ReceiptStatus, UnitOfMeasure } from '@/lib/database.types';
import { requireOrgId } from '@/modules/identity/service';
import * as repo from './repository';
import { proposeLink, type DocumentItem, type LinkProduct, type VerifiedLink } from './item-links';
import type { ReceiptDetail } from './types';

const uuid = z.string().uuid();
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const basisSchema = z.enum(['read', 'confirmed', 'corrected']);
const lotSchema = z.object({
  lot: z.string().trim().min(1).max(60).nullable(), expiry: isoDate.nullable(), quantity: z.number().positive(),
  lotBasis: basisSchema.optional(), expiryBasis: basisSchema.optional(),
}).strict();

export const deliveryNoteLineSchema = z.object({
  /** Solo fatture salvate. Riferimento verificato nella stessa transazione del carico. */
  invoiceLineId: uuid.optional(),
  /** Chiave della riga dentro il documento (`documentKeys`). */
  key: z.string().min(3).max(240),
  description: z.string().trim().min(1).max(300),
  code: z.string().trim().max(100).nullable(),
  link: z.enum(['existing', 'new', 'open']),
  productId: uuid.nullable(),
  newName: z.string().trim().min(1).max(200).nullable(),
  newUnit: unit.nullable(),
  /** Chiave con cui il collegamento si salva per il fornitore (`itemKey`); null = non si salva. */
  linkKey: z.string().regex(/^(code|name):.{1,220}$/u).nullable(),
  /** Riga del ricevimento VISTA nel riepilogo; null = la riga non esisteva. */
  lineId: uuid.nullable(),
  /** Riga d'ordine che questa riga evade, quando il ricevimento dell'ordine non è ancora aperto. */
  orderLineId: uuid.nullable(),
  /** Quantità già caricata vista nel riepilogo, nell'unità della riga del ricevimento. */
  seenPosted: z.number().min(0),
  /** Totale arrivato voluto per la riga, in `unit`; null = la riga non cambia quantità. */
  quantity: z.number().min(0).max(1_000_000).nullable(),
  unit,
  /** Quantità attesa (ciò che riporta il documento), in `unit`. */
  expected: z.number().positive().nullable(),
  docQuantity: z.number().positive().nullable(),
  docUnit: z.string().max(20).nullable(),
  basis: z.enum(['as_document', 'stated']),
  openReason: z.string().trim().max(200).nullable(),
  // ── 100: pratica del DDT ──
  /** Posizione della riga sul foglio (da 1). */
  position: z.number().int().min(1).max(500).optional(),
  /** Lotto e scadenza della riga (un solo lotto), con la loro provenienza. */
  lot: z.string().trim().min(1).max(60).nullable().optional(),
  expiry: isoDate.nullable().optional(),
  lotBasis: basisSchema.optional(),
  expiryBasis: basisSchema.optional(),
  /** Più lotti: la somma delle quantità è `quantity` (il database lo ricontrolla, P0293). */
  lots: z.array(lotSchema).max(10).optional(),
  /** Parte di `quantity` dichiarata fuori ordine (entra a magazzino senza avanzare l'ordine). */
  extra: z.number().positive().nullable().optional(),
  /** Confezione: pezzi per unità del documento, confermati o ricordati; `remember` = salvala per l'articolo. */
  pack: z.object({ size: z.number().positive(), basis: z.enum(['stated', 'remembered']), remember: z.boolean() }).strict().nullable().optional(),
  /** Stato della riga visto nel riepilogo (`receipt_line_states`): cambiato nel frattempo → P0290. */
  seenState: z.string().max(64).nullable().optional(),
  /** Ricevuto della riga d'ordine visto nel riepilogo (sua unità): cambiato nel frattempo → P0290 'order'. */
  seenOrderReceived: z.number().min(0).nullable().optional(),
}).strict().superRefine((line, ctx) => {
  if (line.link === 'existing' && !line.productId) ctx.addIssue({ code: 'custom', message: 'Riga collegata senza ingrediente.' });
  if (line.link === 'new' && (!line.newName || !line.newUnit)) ctx.addIssue({ code: 'custom', message: 'Prodotto nuovo senza nome o unità.' });
  if (line.link === 'open' && (line.quantity ?? 0) > 0) ctx.addIssue({ code: 'custom', message: 'Una riga senza prodotto non si carica.' });
});

export const deliveryNoteCommandSchema = z.object({
  repeatReview: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  mode: z.enum(['receive', 'catalog']),
  /** null solo per aprire la pratica di un DDT archiviato (`practice` + `documentId`): righe aperte, nessuna quantità. */
  supplierId: uuid.nullable(),
  /** 100 — pratica del DDT: documento archiviato (identità senza fornitore), bozza senza carico. */
  practice: z.boolean().optional(),
  initialStock: z.boolean().optional(),
  draft: z.boolean().optional(),
  documentId: uuid.nullable().optional(),
  invoiceId: uuid.optional(),
  number: z.string().trim().max(100).nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).nullable(),
  orderId: uuid.nullable(),
  /** Ricevimento VISTO nel riepilogo; null = per questo documento non ce n'era uno. */
  receiptId: uuid.nullable(),
  /** La lettura può aver perso righe: il ricevimento non risulterà completo. */
  incomplete: z.boolean(),
  lines: z.array(deliveryNoteLineSchema).min(1).max(200),
}).strict().superRefine((command, ctx) => {
  if (!command.supplierId && !(command.practice && command.documentId)) ctx.addIssue({ code: 'custom', message: 'Serve il fornitore.' });
  if (command.mode === 'receive' && !command.date) ctx.addIssue({ code: 'custom', message: 'Per registrare la merce serve la data del documento.' });
  if (command.mode === 'catalog' && command.lines.some((l) => l.link === 'open')) ctx.addIssue({ code: 'custom', message: 'Nel solo catalogo ogni riga ha un prodotto.' });
  if (new Set(command.lines.map((l) => l.key)).size !== command.lines.length) ctx.addIssue({ code: 'custom', message: 'Due righe del documento hanno la stessa chiave.' });
  if (command.initialStock && (command.mode !== 'receive' || command.draft || !command.receiptId || !command.documentId
    || command.orderId || command.invoiceId || command.incomplete || command.lines.some(l => l.quantity === null
      || l.seenPosted !== 0 || !l.position || l.link === 'open' || l.openReason))) {
    ctx.addIssue({ code: 'custom', message: 'Per inizializzare le scorte serve un DDT completo senza ordine. Indica ogni residuo, anche zero.' });
  }
  if (command.invoiceId) {
    if (command.documentId || command.practice || command.draft || command.repeatReview || command.receiptId || !command.supplierId ||
        command.lines.some(l => !l.invoiceLineId || !l.position || l.key !== 'invoice·' + l.invoiceLineId ||
          (command.mode === 'receive' && (l.link !== 'existing' || !l.quantity)))) {
      ctx.addIssue({ code: 'custom', message: 'Ricontrolla i collegamenti della fattura prima di registrare la merce.' });
    }
  } else if (command.lines.some(l => l.invoiceLineId)) {
    ctx.addIssue({ code: 'custom', message: 'Manca il riferimento alla fattura.' });
  }
});

export type DeliveryNoteLine = z.infer<typeof deliveryNoteLineSchema>;
export type DeliveryNoteCommand = z.infer<typeof deliveryNoteCommandSchema>;

/** Il riepilogo è ricalcolato al tap. Il database confronta di nuovo i movimenti prima del commit. */
export async function previewRepeat(command: DeliveryNoteCommand, deltas?: ReadonlyMap<string, number>) {
  if (!command.supplierId || !command.date || command.draft || command.mode !== 'receive') return null;
  // Su una riga d'ordine già avviata, seenPosted può essere in kg e il DDT in g.
  // In quel caso si usa la differenza già convertita per il riepilogo.
  const lines = command.lines.map(l => ({
    source: 'document', order_id: command.orderId, product_id: l.productId, unit: l.unit,
    quantity: l.quantity === null ? 0 : deltas?.get(l.key) ?? l.quantity - l.seenPosted,
  })).filter(l => l.quantity > 0);
  if (!lines.length || lines.some(l => !l.product_id)) return null;
  // Un numero di fattura diverso dal numero del DDT non distingue due consegne.
  const data = await repo.receiptRepeatPreview(command.supplierId, command.date, command.receiptId, command.invoiceId ? null : command.number, lines);
  return z.object({ review: z.string(), message: z.string() }).nullable().parse(data);
}

export async function previewManualRepeat(supplier: string | null, day: string, product: string, unit: UnitOfMeasure, quantity: number) {
  const data = await repo.receiptRepeatPreview(supplier, day, null, null, [{ product_id: product, unit, quantity }]);
  return z.object({ review: z.string(), message: z.string() }).nullable().parse(data);
}

export async function previewOrderRepeat(supplier: string, day: string, order: string, receipt: string | null,
  lines: { ingredientProductId: string; unit: UnitOfMeasure; quantity: number }[]) {
  const data = await repo.receiptRepeatPreview(supplier, day, receipt, null,
    lines.map(l => ({ order_id: order, product_id: l.ingredientProductId, unit: l.unit, quantity: l.quantity })));
  return z.object({ review: z.string(), message: z.string() }).nullable().parse(data);
}

export interface DeliveryNoteOutcome {
  mode: 'receive' | 'catalog';
  receiptId: string | null;
  status: ReceiptStatus | null;
  created: { id: string; name: string; unit: UnitOfMeasure }[];
  /** Prodotti «nuovi» che nel frattempo erano già a catalogo per questo fornitore: riusati, non ricreati. */
  reused: { id: string; name: string; unit: UnitOfMeasure }[];
  linked: number;
  /** Quantità caricate da QUESTA conferma, per riga. */
  posted: {
    lineId: string; key: string | null; productId: string; name: string; quantity: number; unit: UnitOfMeasure; basis: 'as_document' | 'stated' | null;
    lot?: string | null; expiry?: string | null; offOrder?: boolean; partOf?: string | null;
  }[];
  open: { lineId: string; key: string | null; description: string; reason: string }[];
  replayed: boolean;
}

export interface ReceivingState {
  /** Ingredienti attivi, con fornitore e codice articolo. */
  products: LinkProduct[];
  /** Tutti i nomi già usati a catalogo (anche disattivati), in minuscolo. */
  takenNames: string[];
  links: VerifiedLink[];
  /** Il ricevimento valido di questo DDT (fornitore, numero, data), se c'è. */
  receipt: ReceiptDetail | null;
}

/** Ciò che serve a preparare il riepilogo: catalogo, collegamenti verificati, ricevimento già esistente del documento. */
export async function loadReceivingState(input: { supplierId: string; number: string | null; date: string | null }): Promise<ReceivingState> {
  const orgId = await requireOrgId();
  const [products, names, links, receiptId] = await Promise.all([
    repo.listLinkProducts(orgId),
    repo.listProductNames(orgId),
    repo.listItemLinks(orgId, input.supplierId),
    input.number && input.date ? repo.findDeliveryNoteReceipt(input.supplierId, input.number, input.date) : Promise.resolve(null),
  ]);
  const receipt = receiptId ? await repo.getReceiptDetail(receiptId) : null;
  return {
    products, links, takenNames: names.map((n) => n.trim().toLowerCase()),
    receipt: receipt && receipt.organizationId === orgId ? receipt : null,
  };
}

/** Per ogni riga, l'ingrediente a cui è collegata SENZA dubbi (collegamento verificato, codice, nome identico), o null. */
export async function resolveItemLinks(supplierId: string, items: readonly DocumentItem[]): Promise<(string | null)[]> {
  const orgId = await requireOrgId();
  const [products, links] = await Promise.all([repo.listLinkProducts(orgId), repo.listItemLinks(orgId, supplierId)]);
  return items.map((item) => {
    const proposal = proposeLink(item, supplierId, products, links);
    return proposal.kind === 'existing' ? proposal.product.id : null;
  });
}

const toRpc = (command: DeliveryNoteCommand): Json => ({
  mode: command.mode, supplier_id: command.supplierId, ddt_number: command.number, ddt_date: command.date,
  order_id: command.orderId, receipt_id: command.receiptId, incomplete: command.incomplete,
  lines: command.lines.map((l) => ({
    ...(l.invoiceLineId ? { invoice_line_id: l.invoiceLineId } : {}),
    key: l.key, description: l.description, code: l.code, link: l.link, product_id: l.productId, new_name: l.newName, new_unit: l.newUnit,
    link_key: l.linkKey, line_id: l.lineId, order_line_id: l.orderLineId, seen_posted: l.seenPosted, quantity: l.quantity, unit: l.unit,
    expected: l.expected, doc_quantity: l.docQuantity, doc_unit: l.docUnit, basis: l.basis, open_reason: l.openReason,
    ...(l.position ? { position: l.position } : {}),
    ...(l.lot !== undefined ? { lot: l.lot } : {}), ...(l.expiry !== undefined ? { expiry: l.expiry } : {}),
    ...(l.lotBasis ? { lot_basis: l.lotBasis } : {}), ...(l.expiryBasis ? { expiry_basis: l.expiryBasis } : {}),
    ...(l.lots ? { lots: l.lots.map((x) => ({ lot: x.lot, expiry: x.expiry, quantity: x.quantity, ...(x.lotBasis ? { lot_basis: x.lotBasis } : {}), ...(x.expiryBasis ? { expiry_basis: x.expiryBasis } : {}) })) } : {}),
    ...(l.extra ? { extra: l.extra } : {}),
    ...(l.pack ? { pack: { size: l.pack.size, basis: l.pack.basis, remember: l.pack.remember } } : {}),
    ...(l.seenState ? { seen_state: l.seenState } : {}),
    ...(l.seenOrderReceived !== undefined && l.seenOrderReceived !== null ? { seen_order_received: l.seenOrderReceived } : {}),
  })),
  ...(command.practice ? { practice: true } : {}), ...(command.draft ? { draft: true } : {}),
  ...(command.initialStock ? { initial_stock: true } : {}),
  ...(command.documentId ? { document_id: command.documentId } : {}),
  ...(command.invoiceId ? { invoice_id: command.invoiceId } : {}),
});

const productSchema = z.object({ id: uuid, name: z.string(), unit });
const outcomeSchema = z.object({
  mode: z.enum(['receive', 'catalog']),
  receipt_id: uuid.nullable().optional(),
  status: z.string().nullable().optional(),
  created: z.array(productSchema), reused: z.array(productSchema), linked: z.number(),
  posted: z.array(z.object({
    line_id: uuid, key: z.string().nullable(), product_id: uuid, name: z.string(), quantity: z.number(), unit, basis: z.enum(['as_document', 'stated']).nullable(),
    lot: z.string().nullable().optional(), expiry: z.string().nullable().optional(), off_order: z.boolean().optional(), part_of: uuid.nullable().optional(),
  })),
  open: z.array(z.object({ line_id: uuid, key: z.string().nullable(), description: z.string(), reason: z.string() })),
  replayed: z.boolean().optional(),
});

/**
 * Esegue il comando e restituisce l'esito VERIFICATO: il ricevimento viene riletto e ogni quantità
 * dichiarata caricata deve risultare contabilizzata sulla sua riga. Stessa chiave e stesso contenuto =
 * stesso esito, nessun secondo effetto; stessa chiave e contenuto diverso = rifiuto (P0270).
 */
export async function receiveDeliveryNote(raw: unknown, requestKey: string | null): Promise<{ outcome: DeliveryNoteOutcome; receipt: ReceiptDetail | null }> {
  const orgId = await requireOrgId();
  const command = deliveryNoteCommandSchema.parse(raw);
  if (command.invoiceId && !requestKey) throw new BusinessRuleError('Manca la chiave di conferma della fattura.');
  const result = outcomeSchema.parse(command.invoiceId
    ? await repo.receiveInvoiceItems(toRpc(command), requestKey!)
    : await repo.receiveDeliveryNote(toRpc(command), requestKey, command.repeatReview));
  const outcome: DeliveryNoteOutcome = {
    mode: result.mode, receiptId: result.receipt_id ?? null, status: (result.status ?? null) as ReceiptStatus | null,
    created: result.created, reused: result.reused, linked: result.linked,
    posted: result.posted.map((p) => ({
      lineId: p.line_id, key: p.key, productId: p.product_id, name: p.name, quantity: p.quantity, unit: p.unit, basis: p.basis,
      lot: p.lot ?? null, expiry: p.expiry ?? null, offOrder: p.off_order === true, partOf: p.part_of ?? null,
    })),
    open: result.open.map((o) => ({ lineId: o.line_id, key: o.key, description: o.description, reason: o.reason })),
    replayed: result.replayed === true,
  };

  // Esito persistito, non la sola risposta della chiamata.
  if (outcome.created.length > 0) {
    const known = new Set((await repo.listLinkProducts(orgId)).map((p) => p.id));
    if (outcome.created.some((p) => !known.has(p.id))) throw new BusinessRuleError('Un prodotto creato non risulta a catalogo: controlla dal sito prima di riprovare.');
  }
  if (outcome.mode === 'catalog' || !outcome.receiptId) return { outcome, receipt: null };
  const receipt = await repo.getReceiptDetail(outcome.receiptId);
  if (command.invoiceId && receipt.sourceDocumentId !== command.invoiceId) {
    throw new BusinessRuleError('Non trovo la fattura allegata al ricevimento. Verifica nella pagina Ricevimenti prima di riprovare.');
  }
  if (receipt.organizationId !== orgId) throw new BusinessRuleError('Il ricevimento non risulta registrato: controlla dal sito prima di riprovare.');
  for (const posted of outcome.posted) {
    const line = receipt.lines.find((l) => l.id === posted.lineId);
    if (!line || line.productId !== posted.productId || line.qtyPosted + 0.0005 < posted.quantity) {
      throw new BusinessRuleError(`Il carico di «${posted.name}» non risulta sul ricevimento: controlla dal sito prima di riprovare.`);
    }
  }
  return { outcome, receipt };
}

/** Collega al ricevimento un DDT già in archivio (anche a ricevimento chiuso). true = collegato a QUESTO documento. */
export async function attachDocumentToReceipt(receiptId: string, documentId: string): Promise<boolean> {
  await requireOrgId();
  return repo.attachReceiptDocument(uuid.parse(receiptId), uuid.parse(documentId));
}

const linkSchema = z.object({
  supplierId: uuid, itemKey: z.string().regex(/^(code|name):.{1,220}$/u), itemCode: z.string().trim().max(100).nullable(),
  itemDescription: z.string().trim().min(1).max(300), productId: uuid.nullable(),
}).strict();

/** Salva, corregge o toglie (productId null) il collegamento verificato di un articolo del fornitore. */
export async function setItemLink(raw: unknown): Promise<void> {
  await requireOrgId();
  await repo.setSupplierItemLink(linkSchema.parse(raw));
}

// ── 100: pratica del DDT ─────────────────────────────────────────────────────
/** Stato di ogni riga del DDT (con i suoi lotti) com'è adesso: va nel riepilogo e torna alla conferma. */
export async function lineStates(receiptId: string): Promise<Map<string, string>> {
  await requireOrgId();
  return repo.receiptLineStates(uuid.parse(receiptId));
}

/** Collega la pratica a un fornitore ESISTENTE (sotto lock: chi arriva secondo con un altro fornitore riceve P0290). */
export async function setReceiptSupplier(receiptId: string, supplierId: string): Promise<{ supplierName: string; changed: boolean }> {
  await requireOrgId();
  return repo.setReceiptSupplier(uuid.parse(receiptId), uuid.parse(supplierId));
}

export const practiceSupplierSchema = z.object({
  receiptId: uuid,
  name: z.string().trim().min(1, 'Il nome è obbligatorio').max(200),
  email: z.string().trim().email('Email non valida').toLowerCase(),
  phone: z.string().trim().max(50).optional().or(z.literal('')),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
}).strict();

/**
 * Dall'APP (sessione della persona, mai dal canale: P0260): crea il fornitore, o riusa quello con lo stesso
 * nome, e lo collega alla pratica. In fila sulla pratica: due colleghi non creano due fornitori.
 */
export async function addPracticeSupplier(raw: unknown): Promise<{ supplierId: string; created: boolean; alreadyLinked: boolean }> {
  await requireOrgId();
  const input = practiceSupplierSchema.parse(raw);
  return repo.addPracticeSupplier(input);
}
