// =============================================================================
// modules/documents/service.ts
// Business logic ciclo documentale: creazione, matching documento↔ordine,
// anomalie, PROPOSTA dei prezzi da fattura verificata (ADR 007: l'utente applica).
// =============================================================================

import { cache } from 'react';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { requireSupplierSession } from '@/modules/identity/workspace';
import { createClient } from '@/lib/supabase/server';
import {
  uploadCommercialDocument, getDocumentSignedUrl, supplierDocumentPath, storeSupplierDocument,
  removeSupplierDocument, getSupplierDocumentSignedUrl,
} from '@/lib/storage';
import { prepareUpload, type AllowedUploadType } from '@/lib/upload-validation';
import { AuthError, BusinessRuleError, NotFoundError, mapSupabaseError, getErrorMessage } from '@/lib/errors';
import { z } from 'zod';
import { getPriceHeadDates, getPriceHeads, listAppliedInvoiceLines, recordIngredientPrice } from '@/modules/catalog/service';
import {
  isPriceProposalEligible, proposeInvoicePrices, type InvoicePriceProposal,
} from './invoice-prices';
import * as repo from './repository';
export { packHistory } from './repository';
import { refreshVatCheck } from './vat';
import { commonItem, matchedCount, normalizeName } from './matching';
import { compareDocument, type VerificationLimit } from './compare';
import { createDocumentSchema, supplierUploadSchema, resolveAnomalySchema } from './schemas';
import { DOCUMENT_TYPE_LABELS, type CommercialDocument, type DocumentListItem } from './types';
import type { DocumentStatus, DocumentType, UnitOfMeasure } from '@/lib/database.types';
import { sha256OfFile } from '@/lib/file-hash';
import { IN_LIST_MAX, normalizeSearch, supplierSearchFilter } from '@/lib/supabase/paging';
import { unitConversionFactor } from '@/lib/units';


/** Scritture sui documenti: il viewer legge soltanto (091: anche RLS restrittiva). */
async function requireWriterOrg(action: string): Promise<string> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError(`Non hai i permessi per ${action}.`);
  return session.organizationId;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listDocuments(): Promise<DocumentListItem[]> {
  const orgId = await requireOrgId();
  return repo.listDocuments(orgId);
}

const PAGE_SIZE = 50;
const normalize = normalizeSearch;
/** Ricerca per fornitore come filtro (in / not.in sotto il limite dell'URL): lib/supabase/paging.ts. */
export { supplierSearchFilter };

/**
 * Pagina dell'elenco documenti (/documents). Stessa ricerca di prima — numero, nome del fornitore
 * o tipo, senza accenti né maiuscole — ma eseguita nel DB: i nomi dei fornitori e le etichette dei
 * tipi si risolvono qui in id e codici. Il filtro di stato conserva la ricerca e il tipo.
 */
const documentPageSchema = z.object({
  status: z.enum(['received', 'matched', 'anomaly', 'archived']).nullable(),
  type: z.enum(['order_confirmation', 'delivery_note', 'invoice', 'credit_note']).nullable(),
  q: z.string().transform((v) => v.trim().slice(0, 80)),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});

export async function listDocumentsPage(raw: {
  status: DocumentStatus | null;
  type: DocumentType | null;
  q: string;
  page: number | string;
}): Promise<repo.DocumentPage & { pageSize: number; supplierSearchTooBroad: boolean }> {
  const orgId = await requireOrgId();
  const input = documentPageSchema.parse(raw);
  const { q, page } = input;
  const needle = normalize(q);
  const searchReadNames = !!needle && (!input.type || input.type === 'delivery_note');
  const [suppliers, unlinked] = await Promise.all([
    q ? repo.listSupplierNames(orgId) : [],
    searchReadNames ? repo.listUnlinkedDdtNames(orgId) : [],
  ]);
  const supplierFilter = q ? supplierSearchFilter(suppliers, needle) : null;
  // I due elenchi di id viaggiano nella stessa richiesta. Il testo letto dalla foto non entra nel filtro.
  const remaining = IN_LIST_MAX - (supplierFilter?.ids.length ?? 0);
  const unlinkedFilter = searchReadNames ? supplierSearchFilter(unlinked, needle, remaining) : null;
  const supplierSearchTooBroad = (q !== '' && supplierFilter === null) || (searchReadNames && unlinkedFilter === null);
  const result = await repo.listDocumentsPage(orgId, {
    status: input.status,
    type: input.type,
    numberLike: q ? q : null,
    suppliers: supplierFilter,
    unlinkedDocuments: unlinkedFilter,
    types: q ? (Object.keys(DOCUMENT_TYPE_LABELS) as DocumentType[]).filter((t) => normalize(DOCUMENT_TYPE_LABELS[t]).includes(needle)) : [],
    page,
    pageSize: PAGE_SIZE,
  });
  return { ...result, pageSize: PAGE_SIZE, supplierSearchTooBroad };
}

export async function getDocument(id: string): Promise<CommercialDocument> {
  const orgId = await requireOrgId();
  const doc = await repo.getDocumentById(id);
  if (doc.organizationId !== orgId) throw new NotFoundError('Documento');
  return doc;
}

// ---------------------------------------------------------------------------
// Acquisizione (lato bakery) — identità, ripresa, nessun doppione (091)
// ---------------------------------------------------------------------------

/** Esiste già un documento con la stessa identità: serve una scelta esplicita, non un secondo documento. */
export class DocumentTwinError extends BusinessRuleError {
  constructor(message: string, readonly twinId: string) {
    super(message);
    this.name = 'DocumentTwinError';
  }
}

export interface AcquireOutcome {
  documentId: string;
  /**
   * null = documento nuovo · same_file = lo stesso file era già acquisito ·
   * resumed = acquisizione ripresa (mancavano righe o file) · correction/distinct
   * = documento nuovo, dichiarato tale rispetto a uno con la stessa identità.
   */
  reused: null | 'same_file' | 'resumed' | 'correction' | 'distinct';
  /** Esito dell'archiviazione del file, separato dal documento (che esiste comunque). */
  fileStored: boolean;
  /** Il confronto con l'ordine, se è stato fatto; `error` se il documento c'è ma il confronto è fallito. */
  comparison: MatchOutcome | { error: string } | null;
}

/** Documenti già in archivio che potrebbero essere questo (stesso file, o stessa identità commerciale). */
export async function findDocumentTwins(raw: {
  sha?: string | null; supplierId: string | null; documentType: DocumentType; number: string | null; date: string | null;
}): Promise<repo.DocumentTwin[]> {
  const orgId = await requireOrgId();
  return repo.findTwins(orgId, {
    sha: raw.sha ?? null, supplierId: raw.supplierId, documentType: raw.documentType, number: raw.number, date: raw.date,
  });
}

export async function orderProducts(supplierId: string, ids: readonly string[]) {
  return repo.orderProducts(await requireOrgId(), supplierId, ids);
}

const unrelatedOrder = 'Nessun prodotto del documento corrisponde all’ordine. Verifica gli ingredienti o salva senza ordine.';

async function compareSafely(documentId: string): Promise<AcquireOutcome['comparison']> {
  try {
    return await matchDocumentToOrder(documentId);
  } catch (err) {
    // Il documento è salvato: il confronto si riprova dalla sua pagina, non si perde nulla.
    return { error: getErrorMessage(err) };
  }
}

/**
 * Acquisisce un documento UNA volta.
 *   • Stesso file già acquisito → si riusa quel documento. Se l'acquisizione di
 *     prima si era fermata (testata senza righe, file non archiviato, confronto
 *     non fatto) questo passaggio la completa: nessun dato da ricopiare.
 *   • Stessa identità (fornitore, tipo, numero, data) con un file diverso: se
 *     il documento esistente è ancora senza righe lo si completa (la foto e poi
 *     il PDF dello stesso DDT sono un documento solo); se è già compilato serve
 *     dire se questo è una CORREZIONE o un documento DISTINTO (`sameAs`).
 * L'esito è per parti: documento, file, confronto. Mai un «fatto» globale se
 * una parte è rimasta indietro.
 */
export async function acquireDocument(raw: unknown, file?: File | null, detail?: import('./reading-detail').ReadingDetail): Promise<AcquireOutcome> {
  const orgId = await requireWriterOrg('registrare un documento');
  const input = createDocumentSchema.parse(raw);
  const hasFile = !!file && file.size > 0;
  const sha = hasFile ? await sha256OfFile(file as File) : null;
  const orderId = input.purchaseOrderId || null;
  const lines: repo.InsertLineRow[] = input.lines.map((l) => ({
    orderLineItemId:     l.orderLineItemId || null,
    ingredientProductId: l.ingredientProductId || null,
    description:         l.description,
    quantity:            l.quantity,
    unit:                l.unit,
    unitPrice:           l.unitPrice,
    source:              l.source ?? 'operator',
    vatRate:             l.vatRate ?? null,
  }));

  // Verifica anche le richieste dal sito e le conferme già in attesa, prima di scrivere la testata.
  if (orderId && input.documentType === 'invoice') {
    const ordered = await repo.orderProducts(orgId, input.supplierId, [orderId]);
    if (!lines.some(line => ordered.some(o => commonItem(line, o)))) throw new BusinessRuleError(unrelatedOrder);
  }
  const twins = await repo.findTwins(orgId, {
    sha, supplierId: input.supplierId, documentType: input.documentType, number: input.documentNumber || null, date: input.documentDate,
  });
  const sameFile = twins.find((t) => t.relation === 'same_file') ?? null;
  const sameIdentity = twins.filter((t) => t.relation === 'same_identity');
  const unfinished = sameIdentity.find((t) => t.linesCount === 0) ?? null;
  const target = sameFile ?? (input.sameAs ? null : unfinished);

  if (target) {
    const resumed = target.linesCount === 0 || !target.storagePath || (!!orderId && !target.purchaseOrderId);
    if (target.linesCount === 0) await repo.insertLines(target.id, lines);
    let stored = !!target.storagePath;
    if (!stored && hasFile) {
      const storagePath = await uploadCommercialDocument(file as File, orgId, input.documentType).catch(() => null);
      if (storagePath) {
        await repo.patchDocument(target.id, { storagePath, contentSha256: target.contentSha256 ?? sha });
        stored = true;
      }
    }
    if (orderId && !target.purchaseOrderId) await repo.patchDocument(target.id, { purchaseOrderId: orderId });
    const linked = orderId ?? target.purchaseOrderId;
    return {
      documentId: target.id,
      reused: sameFile && !resumed ? 'same_file' : 'resumed',
      fileStored: stored,
      comparison: linked && resumed ? await compareSafely(target.id) : null,
    };
  }

  if (sameIdentity.length > 0 && !input.sameAs) {
    const t = sameIdentity[0];
    throw new DocumentTwinError(
      `${DOCUMENT_TYPE_LABELS[t.documentType]} n. ${t.documentNumber} del ${t.documentDate.split('-').reverse().join('/')} di questo fornitore è già in archivio. ` +
      'Se questo è una correzione di quel documento, o un documento diverso con lo stesso numero, indicalo e lo salvo come tale.',
      t.id,
    );
  }

  // Upload PRIMA del record. Se fallisce: per un documento scritto a mano si
  // ferma tutto (nessun documento orfano di file); il chiamante che vuole
  // comunque la testata la riprende rimandando lo stesso file.
  let storagePath: string | null = null;
  if (hasFile) storagePath = await uploadCommercialDocument(file as File, orgId, input.documentType);

  let documentId: string;
  try {
    documentId = await repo.insertDocument(
      {
        organizationId:     orgId,
        supplierId:         input.supplierId,
        purchaseOrderId:    orderId,
        marketplaceOrderId: null,
        documentType:       input.documentType,
        documentNumber:     input.documentNumber || null,
        documentDate:       input.documentDate,
        dueDate:            input.dueDate || null,
        totalAmount:        input.totalAmount,
        notes:              input.notes || null,
        uploadedByOrgId:    orgId,
        storagePath,
        contentSha256:      sha,
        readingCoverage:    input.readingCoverage ?? null,
        readingDetail:      detail,
        twinDocumentId:     input.sameAs ? sameIdentity[0]?.id ?? null : null,
        twinRelation:       input.sameAs ?? null,
      },
      lines,
    );
  } catch (err) {
    // Due caricamenti simultanei dello stesso file: l'indice unico ne lascia passare uno.
    const again = sha ? (await repo.findTwins(orgId, { sha, supplierId: null, documentType: input.documentType, number: null, date: null }))[0] : null;
    if (again) return { documentId: again.id, reused: 'same_file', fileStored: !!again.storagePath, comparison: null };
    throw err;
  }

  // 106 — quadratura IVA di fatture e note di credito: un esito in più, mai un blocco.
  await refreshVatCheck(documentId).catch(() => null);

  return {
    documentId,
    reused: sameIdentity.length > 0 && input.sameAs ? input.sameAs : null,
    fileStored: storagePath !== null,
    comparison: orderId ? await compareSafely(documentId) : null,
  };
}

/** Compatibilità: i chiamanti che vogliono solo l'identificativo. */
export async function createDocument(raw: unknown, file?: File | null): Promise<string> {
  return (await acquireDocument(raw, file)).documentId;
}

// ---------------------------------------------------------------------------
// Confronto ordinato · ricevuto · documentato (compare.ts)
// ---------------------------------------------------------------------------

interface OrderLineRow {
  id: string;
  ingredient_product_id: string;
  quantity_ordered: number;
  quantity_received: number | null;
  unit: UnitOfMeasure;
  unit_price_snapshot: number | null;
  ingredient_products: { name: string } | null;
}

export interface MatchOutcome {
  /** unverified = nessuna differenza, ma la fonte non permette di dirlo verificato. */
  status: 'matched' | 'anomaly' | 'unverified';
  anomaliesCount: number;
  pricesToApply: number;
  limit: VerificationLimit | null;
  notes: string[];
}

function sumInOrderUnit(rows: repo.LinkedQuantityRow[], unitOf: Map<string, UnitOfMeasure>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const target = unitOf.get(r.orderLineItemId);
    if (!target) continue;
    const f = unitConversionFactor(r.unit, target);
    if (f === null) continue; // unità non confrontabile: non entra in una somma di quantità
    out.set(r.orderLineItemId, Math.round(((out.get(r.orderLineItemId) ?? 0) + r.quantity * f) * 10000) / 10000);
  }
  return out;
}

/**
 * Rifà il confronto dei documenti di un ordine che aspettavano il RICEVUTO:
 * quelli fermi su «i DDT non coincidono con il ricevuto» e quelli con una
 * differenza aperta rispetto al ricevuto. Lo chiamano la chiusura di un
 * ricevimento e il confronto di un altro documento dello stesso ordine: così
 * ordine, consegne parziali, DDT e fatture si ricompongono senza che nessuno
 * debba riaprire i documenti uno a uno. Un errore su un documento non ferma gli altri.
 */
export async function refreshOrderComparisons(orderId: string, exceptDocumentId?: string): Promise<number> {
  const orgId = await requireOrgId();
  const waiting = (await repo.listDocumentsOfOrder(orgId, orderId)).filter((d) =>
    d.id !== exceptDocumentId &&
    (d.documentStatus === 'received' || d.documentStatus === 'anomaly') &&
    (d.verificationLimit === 'received_differs' || (d.openAnomalyTypes.received_mismatch ?? 0) > 0));
  let done = 0;
  for (const d of waiting) {
    try {
      await matchDocumentToOrder(d.id, undefined, { cascade: false });
      done++;
    } catch { /* il documento resta com'era: si riprova dalla sua pagina */ }
  }
  return done;
}

export async function matchDocumentToOrder(documentId: string, purchaseOrderId?: string, opts: { cascade?: boolean } = {}): Promise<MatchOutcome> {
  const orgId = await requireWriterOrg('confrontare un documento con l\'ordine');
  const doc = await repo.getDocumentById(documentId);
  if (doc.organizationId !== orgId) throw new NotFoundError('Documento');

  const supabase = await createClient();

  // Auto-associazione: se il documento nasce da un ordine marketplace e la
  // merce è già stata registrata, il PO specchio è ricavabile senza che
  // l'utente debba selezionarlo a mano (BUG-03).
  let targetOrderId = purchaseOrderId ?? doc.purchaseOrderId;
  if (!targetOrderId && doc.marketplaceOrderId) {
    const { data: mirrorPo, error: mirrorErr } = await supabase
      .from('purchase_orders')
      .select('id')
      .eq('marketplace_order_id', doc.marketplaceOrderId)
      .maybeSingle();
    if (mirrorErr) throw mapSupabaseError(mirrorErr);
    targetOrderId = mirrorPo?.id ?? null;
    if (!targetOrderId) {
      throw new BusinessRuleError(
        'La merce di questo ordine non è ancora stata registrata a magazzino: ' +
        'registra il carico dall\'ordine marketplace, poi esegui la verifica.',
      );
    }
  }
  if (!targetOrderId) {
    throw new BusinessRuleError('Associa il documento a un ordine prima di eseguire il matching.');
  }
  const { data: orderLines, error } = await supabase
    .from('order_line_items')
    .select('id, ingredient_product_id, quantity_ordered, quantity_received, unit, unit_price_snapshot, ingredient_products(name)')
    .eq('purchase_order_id', targetOrderId)
    .returns<OrderLineRow[]>();
  if (error) throw mapSupabaseError(error);
  if (!orderLines || orderLines.length === 0) {
    throw new BusinessRuleError('L\'ordine selezionato non ha righe.');
  }

  if (doc.documentType === 'invoice' && doc.supplierId) {
    const ordered = await repo.orderProducts(orgId, doc.supplierId, [targetOrderId]);
    if (!doc.lines.some(line => ordered.some(o => commonItem(line, o)))) throw new BusinessRuleError(unrelatedOrder);
  }

  const unitOf = new Map(orderLines.map((o) => [o.id, o.unit]));
  const [others, receipts] = await Promise.all([
    repo.listOtherDocumented(orgId, targetOrderId, doc.documentType, documentId),
    repo.listReceiptsOfDocument(documentId),
  ]);
  const own = receipts.filter((r) => r.status !== 'cancelled' && r.purchaseOrderId === targetOrderId);
  const posted = await repo.listPostedOnReceipts(own.map((r) => r.id));

  const result = compareDocument({
    documentType: doc.documentType,
    coverage: doc.readingCoverage,
    totalAmount: doc.totalAmount,
    lines: doc.lines.map((l) => ({
      id: l.id, orderLineItemId: l.orderLineItemId, ingredientProductId: l.ingredientProductId, description: l.description,
      quantity: l.quantity, unit: l.unit, docQuantity: l.docQuantity, docUnit: l.docUnit,
      unitPrice: l.unitPrice, source: l.source,
    })),
    orderLines: orderLines.map((o) => ({
      id: o.id, ingredientProductId: o.ingredient_product_id, name: o.ingredient_products?.name ?? null,
      ordered: Number(o.quantity_ordered), unit: o.unit,
      unitPrice: o.unit_price_snapshot !== null ? Number(o.unit_price_snapshot) : null,
      received: Number(o.quantity_received ?? 0),
    })),
    otherDocumented: sumInOrderUnit(others, unitOf),
    receivedOnOwnReceipt: posted.length > 0 ? sumInOrderUnit(posted, unitOf) : null,
  });

  // Reset anomalie aperte precedenti (re-matching idempotente).
  await repo.deleteAnomalies(documentId);
  const now = new Date().toISOString();
  for (const l of result.lines) {
    await repo.patchLineMatch(l.lineId, {
      orderLineItemId: l.orderLineItemId,
      ingredientProductId: l.ingredientProductId,
      quantityVariance: l.quantityVariance,
      priceVariance: l.priceVariance,
      matchedAt: l.matched ? now : null,
    });
  }
  await repo.insertAnomalies(documentId, result.anomalies);

  // Backfill fornitore: i documenti caricati dal fornitore possono nascere
  // senza supplier_id (anagrafica cliente non ancora creata al momento
  // dell'upload); l'ordine associato lo conosce.
  let supplierIdPatch: string | null | undefined;
  if (!doc.supplierId) {
    const { data: poSupplier, error: poSupErr } = await supabase
      .from('purchase_orders')
      .select('supplier_id')
      .eq('id', targetOrderId)
      .maybeSingle();
    if (poSupErr) throw mapSupabaseError(poSupErr);
    supplierIdPatch = poSupplier?.supplier_id ?? undefined;
  }

  // «Verificato» solo senza differenze E con una fonte che lo permette. Senza
  // differenze ma con righe copiate dall'ordine o lettura parziale il documento
  // resta «da controllare»: il confronto non ha verificato nulla di nuovo.
  await repo.patchDocument(documentId, {
    status: result.status === 'matched' ? 'matched' : result.status === 'anomaly' ? 'anomaly' : 'received',
    purchaseOrderId: targetOrderId,
    supplierId: supplierIdPatch,
    matchedAt: result.status === 'matched' ? now : null,
    comparison: { comparedAt: now, limit: result.limit, notes: result.notes, figures: result.figures },
  });

  // ADR 007 (069, decisione 2): la fattura verificata senza anomalie NON scrive
  // più il prezzo degli ingredienti. Lo PROPONE: la pagina del documento mostra
  // «Applica i N prezzi della fattura» con il prima/dopo per riga, e
  // applyInvoicePrices registra gli eventi `invoice`. Qui si conta solo la proposta
  // (il beneficio della verifica resta visibile: P1-F).
  let pricesToApply = 0;
  if (result.status === 'matched' && doc.documentType === 'invoice') {
    const proposal = await getInvoicePriceProposal(documentId).catch(() => null);
    pricesToApply = proposal?.toApply ?? 0;
  }

  // Questo documento cambia il «documentato» dell'ordine: gli altri che
  // aspettavano il ricevuto vanno riguardati (una volta, senza ricorsione).
  if (opts.cascade !== false) await refreshOrderComparisons(targetOrderId, documentId).catch(() => 0);

  return { status: result.status, anomaliesCount: result.anomalies.length, pricesToApply, limit: result.limit, notes: result.notes };
}

/**
 * L'operatore dichiara di aver controllato sul documento le righe che erano
 * state copiate dall'ordine: da quel momento sono una sua dichiarazione, e il
 * confronto si rifà. È l'unico modo in cui un documento precompilato dall'ordine
 * può diventare «verificato».
 */
export async function confirmCopiedLines(documentId: string): Promise<MatchOutcome | null> {
  const orgId = await requireWriterOrg('confermare le righe di un documento');
  const doc = await repo.getDocumentById(documentId);
  if (doc.organizationId !== orgId) throw new NotFoundError('Documento');
  if (doc.documentStatus === 'archived') throw new BusinessRuleError('Il documento è archiviato.');
  const changed = await repo.markCopiedLinesChecked(documentId);
  if (changed === 0) throw new BusinessRuleError('Questo documento non ha righe copiate dall\'ordine da controllare.');
  return doc.purchaseOrderId || doc.marketplaceOrderId ? matchDocumentToOrder(documentId) : null;
}

// La scheda condivide la stessa lettura autorizzata tra i suoi pannelli.
// React la scarta al termine del render. Le scritture usano sempre getDocument.
export const getDocumentForView = cache(getDocument);

export async function getDocumentLinksForView(documentId: string) {
  const doc = await getDocumentForView(documentId);
  return { receipts: await repo.listReceiptsOfDocument(doc.id) };
}

export async function getInvoicePriceProposalForView(documentId: string) {
  return invoicePricesFor(await getDocumentForView(documentId));
}

/** Collegamenti di un documento: i ricevimenti che ne sono nati. */
export async function getDocumentLinks(documentId: string): Promise<{ receipts: repo.DocumentReceiptLink[] }> {
  const orgId = await requireOrgId();
  const doc = await repo.getDocumentById(documentId);
  if (doc.organizationId !== orgId) throw new NotFoundError('Documento');
  return { receipts: await repo.listReceiptsOfDocument(documentId) };
}

/** Documenti collegati a un ordine d'acquisto (scheda dell'ordine). */
export async function listDocumentsForOrder(orderId: string): Promise<DocumentListItem[]> {
  const orgId = await requireOrgId();
  return repo.listDocumentsOfOrder(orgId, z.string().uuid().parse(orderId));
}

// ---------------------------------------------------------------------------
// Prezzi da fattura verificata: proposta e applicazione (ADR 007, decisione 2)
// ---------------------------------------------------------------------------

export async function getInvoicePriceProposal(documentId: string): Promise<InvoicePriceProposal> {
  return invoicePricesFor(await getDocument(documentId));
}

async function invoicePricesFor(doc: CommercialDocument): Promise<InvoicePriceProposal> {
  if (!isPriceProposalEligible(doc.documentType, doc.documentStatus)) {
    return { eligible: false, rows: [], toApply: 0, late: 0 };
  }
  const ingredientIds = [...new Set(doc.lines.map((l) => l.ingredientProductId).filter((x): x is string => !!x))];
  const [heads, applied, headDates] = await Promise.all([
    getPriceHeads(ingredientIds),
    listAppliedInvoiceLines(doc.lines.map((l) => l.id)),
    getPriceHeadDates(ingredientIds),
  ]);
  return proposeInvoicePrices({
    documentType: doc.documentType,
    documentStatus: doc.documentStatus,
    documentDate: doc.documentDate,
    headDates,
    lines: doc.lines.flatMap((l) => l.unit === null ? [] : [{
      id: l.id, ingredientProductId: l.ingredientProductId, description: l.description,
      unitPrice: l.unitPrice === null ? null : Number(l.unitPrice), unit: l.unit,
    }]),
    ingredients: new Map([...heads].map(([id, h]) => [id, {
      name: h.name, unit: h.unit as UnitOfMeasure, unitPrice: h.unitPrice, provisional: h.provisional,
    }])),
    appliedLineIds: applied,
  });
}

export interface ApplyInvoicePricesResult {
  applied: number;
  failed: { lineId: string; name: string; reason: string }[];
  /** 091 — righe non applicate perché la fattura è più vecchia del prezzo corrente. */
  late: { lineId: string; name: string; currentPriceDate: string }[];
}

/**
 * Applica le righe proposte (tutte, o quelle indicate) come eventi `invoice`.
 * Ogni riga è un evento indipendente e idempotente (la RPC restituisce lo
 * stesso evento per una riga già applicata): un errore a metà si ritenta.
 */
export async function applyInvoicePrices(
  documentId: string, rawLineIds?: unknown, opts: { allowLate?: boolean } = {},
): Promise<ApplyInvoicePricesResult> {
  const only = rawLineIds === undefined ? null : new Set(z.array(z.string().uuid()).max(500).parse(rawLineIds));
  const proposal = await getInvoicePriceProposal(documentId);
  if (!proposal.eligible) {
    throw new BusinessRuleError('I prezzi si applicano solo da una fattura verificata.');
  }
  // Regola temporale (091): una fattura più vecchia del prezzo corrente non lo
  // cambia. Si applica solo su richiesta esplicita, riga per riga.
  const wanted = proposal.rows.filter((r) => only === null || only.has(r.lineId));
  const rows = wanted.filter((r) => r.status === 'apply' || (opts.allowLate === true && r.status === 'late'));
  const result: ApplyInvoicePricesResult = {
    applied: 0, failed: [],
    late: opts.allowLate ? [] : wanted.filter((r) => r.status === 'late').map((r) => ({ lineId: r.lineId, name: r.ingredientName, currentPriceDate: r.currentPriceDate ?? '' })),
  };
  for (const r of rows) {
    try {
      await recordIngredientPrice({
        ingredientProductId: r.ingredientProductId,
        unitPrice: r.invoicePrice,
        unit: r.invoiceUnit,
        source: 'invoice',
        sourceId: r.lineId,
        allowLate: r.status === 'late',
      });
      result.applied++;
    } catch (err) {
      result.failed.push({ lineId: r.lineId, name: r.ingredientName, reason: getErrorMessage(err) });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Anomalie
// ---------------------------------------------------------------------------

export async function resolveAnomaly(raw: unknown): Promise<void> {
  await requireWriterOrg('chiudere un\'anomalia');
  const { anomalyId } = resolveAnomalySchema.parse(raw);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();

  const documentId = await repo.resolveAnomaly(anomalyId, user.id);

  // Ultima anomalia risolta -> il documento diventa verificato, a meno che la
  // fonte non lo permetta (righe copiate dall'ordine, lettura parziale: 091).
  const open = await repo.countOpenAnomalies(documentId);
  if (open === 0) {
    const doc = await repo.getDocumentById(documentId);
    // Chiudere una segnalazione non crea alcun collegamento. Vale anche per i confronti storici.
    const allMatched = doc.lines.length > 0 && matchedCount(doc.lines) === doc.lines.length;
    if (!allMatched || doc.comparison?.limit) await repo.patchDocument(documentId, {
      status: 'received', matchedAt: null,
      ...(!allMatched && doc.comparison && !doc.comparison.limit
        ? { comparison: { ...doc.comparison, limit: 'unmatched_lines' as const } } : {}),
    });
    else await repo.patchDocument(documentId, { status: 'matched', matchedAt: new Date().toISOString() });
  }
}

export async function archiveDocument(id: string): Promise<void> {
  const orgId = await requireWriterOrg('archiviare un documento');
  const doc = await repo.getDocumentById(id);
  if (doc.organizationId !== orgId) throw new NotFoundError('Documento');
  await repo.patchDocument(id, { status: 'archived' });
}

// ---------------------------------------------------------------------------
// Upload dal supplier workspace (org fornitore)
// ---------------------------------------------------------------------------

export interface SupplierDocumentOutcome {
  documentId: string;
  /** true = lo stesso file era già stato inviato per questo cliente: nessun secondo documento. */
  reused: boolean;
  fileStored: boolean;
}

/**
 * Invio di un DDT o di una fattura dal workspace fornitore, con il file originale.
 *
 * Accesso: sessione del fornitore e RLS (l'ordine dev'essere suo, attivo). Il file va
 * nella cartella del CLIENTE (lib/storage: client admin dopo questi controlli), la
 * testata e le righe col client del fornitore (policy cd_insert_supplier).
 * Un invio = un documento: l'identità è l'impronta del file nell'organizzazione del
 * cliente (indice uq_cd_org_sha, 091). Un nuovo tentativo (risposta persa, errore fra
 * storage e database, righe non scritte) ritrova il documento e lo completa.
 * Senza file (solo riferimenti) resta il comportamento storico.
 * Nessun movimento di magazzino: la merce entra solo col ricevimento del cliente.
 */
export async function supplierUploadDocument(raw: unknown, file?: File | null): Promise<SupplierDocumentOutcome> {
  const { orgId: supplierOrgId, role } = await requireSupplierSession();
  if (role === 'viewer') throw new AuthError('Non hai i permessi per inviare documenti.');
  const input = supplierUploadSchema.parse(raw);
  const hasFile = !!file && file.size > 0;
  if (hasFile && !input.documentNumber) throw new BusinessRuleError('Scrivi il numero del documento.');

  const supabase = await createClient();
  const { data: mo, error } = await supabase
    .from('marketplace_orders')
    .select('id, customer_org_id, supplier_org_id, status')
    .eq('id', input.marketplaceOrderId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!mo || mo.supplier_org_id !== supplierOrgId) throw new NotFoundError('Ordine');
  if (mo.status === 'draft' || mo.status === 'cancelled') {
    throw new BusinessRuleError('Puoi allegare documenti solo a ordini attivi.');
  }

  // File: validato e ripulito PRIMA di ogni scrittura (un file rifiutato non lascia nulla).
  let prepared: { type: AllowedUploadType; extension: string; body: Uint8Array<ArrayBuffer> } | null = null;
  let sha: string | null = null;
  if (hasFile) {
    const p = await prepareUpload(file as File);
    if (!p.ok) throw new BusinessRuleError(p.message);
    prepared = { type: p.type, extension: p.extension, body: p.body };
    sha = await sha256OfFile(file as File);
  }

  // Anagrafica fornitore lato cliente, se già creata dal ponte ricezione.
  const { data: supplierRow } = await supabase
    .from('suppliers')
    .select('id')
    .eq('organization_id', mo.customer_org_id)
    .eq('supplier_org_id', supplierOrgId)
    .maybeSingle();

  // PO specchio, se la merce è già stata registrata a magazzino.
  const { data: poRow } = await supabase
    .from('purchase_orders')
    .select('id')
    .eq('marketplace_order_id', mo.id)
    .maybeSingle();

  // Se il PO specchio esiste, le sue righe permettono di popolare subito
  // order_line_item_id / ingredient_product_id sulle righe documento
  // (BUG-03: la provenienza è nota, gli ID non devono restare null).
  // Mappa per nome normalizzato: è la stessa chiave usata dal ponte di
  // ricezione per creare le righe PO dagli snapshot marketplace.
  const poLineByName = new Map<string, { id: string; ingredient_product_id: string }>();
  if (poRow) {
    const { data: poLines, error: poLinesErr } = await supabase
      .from('order_line_items')
      .select('id, ingredient_product_id, ingredient_products(name)')
      .eq('purchase_order_id', poRow.id)
      .returns<{ id: string; ingredient_product_id: string; ingredient_products: { name: string } | null }[]>();
    if (poLinesErr) throw mapSupabaseError(poLinesErr);
    for (const pl of poLines ?? []) {
      const key = normalizeName(pl.ingredient_products?.name);
      if (key && !poLineByName.has(key)) {
        poLineByName.set(key, { id: pl.id, ingredient_product_id: pl.ingredient_product_id });
      }
    }
  }

  // Le righe del documento sono lo snapshot delle righe ordine marketplace.
  const { data: moLines, error: linesErr } = await supabase
    .from('marketplace_order_lines')
    .select('name_snapshot, quantity, unit, unit_price_snapshot')
    .eq('order_id', mo.id)
    .order('sort_order');
  if (linesErr) throw mapSupabaseError(linesErr);

  const lines: repo.InsertLineRow[] = (moLines ?? []).map((l) => {
    const poLine = poLineByName.get(normalizeName(l.name_snapshot)) ?? null;
    return {
      orderLineItemId:     poLine?.id ?? null,
      ingredientProductId: poLine?.ingredient_product_id ?? null,
      description:         l.name_snapshot,
      quantity:            Number(l.quantity),
      unit:                l.unit,
      unitPrice:           l.unit_price_snapshot !== null ? Number(l.unit_price_snapshot) : null,
      // 091: sono lo snapshot dell'ordine, non una lettura del documento. Il
      // confronto non può dichiararle verificate finché il cliente non le controlla.
      source:              'order_copy' as const,
    };
  });

  // Stesso file già inviato a questo cliente (risposta persa, doppio tocco): si completa quello.
  const findSent = async () => {
    if (!sha) return null;
    const { data, error: twinErr } = await supabase
      .from('commercial_documents')
      .select('id, storage_path, marketplace_order_id')
      .eq('organization_id', mo.customer_org_id)
      .eq('uploaded_by_org_id', supplierOrgId)
      .eq('content_sha256', sha)
      .maybeSingle();
    if (twinErr) throw mapSupabaseError(twinErr);
    return data;
  };
  const complete = async (doc: { id: string; storage_path: string | null; marketplace_order_id: string | null }): Promise<SupplierDocumentOutcome> => {
    if (doc.marketplace_order_id !== mo.id) {
      throw new BusinessRuleError('Questo file è già stato inviato alla pasticceria con un altro ordine.');
    }
    const { count, error: cErr } = await supabase
      .from('document_line_items').select('id', { count: 'exact', head: true }).eq('document_id', doc.id);
    if (cErr) throw mapSupabaseError(cErr);
    if ((count ?? 0) === 0) await repo.insertLines(doc.id, lines);
    return { documentId: doc.id, reused: true, fileStored: !!doc.storage_path };
  };

  const already = await findSent();
  if (already) return complete(already);

  let storagePath: string | null = null;
  if (prepared && sha) {
    storagePath = supplierDocumentPath(mo.customer_org_id, input.documentType, mo.id, sha, prepared.extension);
    await storeSupplierDocument(storagePath, prepared.body, prepared.type);
  }

  let documentId: string;
  try {
    documentId = await repo.insertDocumentHeader({
      organizationId:     mo.customer_org_id,
      supplierId:         supplierRow?.id ?? null,
      purchaseOrderId:    poRow?.id ?? null,
      marketplaceOrderId: mo.id,
      documentType:       input.documentType,
      documentNumber:     input.documentNumber || null,
      documentDate:       input.documentDate,
      dueDate:            null,
      totalAmount:        input.totalAmount,
      notes:              input.notes || null,
      uploadedByOrgId:    supplierOrgId,
      storagePath,
      contentSha256:      sha,
    });
  } catch (err) {
    // Due invii simultanei dello stesso file: l'indice ne lascia passare uno, l'altro lo ritrova.
    const twin = await findSent().catch(() => null);
    if (twin) return complete(twin);
    if ((err as { code?: string })?.code === '23505' || /uq_cd_org_sha|duplicate key/i.test(getErrorMessage(err))) {
      throw new BusinessRuleError('La pasticceria ha già questo file fra i suoi documenti: non serve inviarlo di nuovo.');
    }
    if (storagePath) await removeSupplierDocument(storagePath);
    throw err;
  }
  await repo.insertLines(documentId, lines);
  return { documentId, reused: false, fileStored: storagePath !== null };
}

/** Documenti che il fornitore ha inviato per un ordine (RLS cd_select_supplier), con il file apribile. */
export async function listSupplierSentDocuments(marketplaceOrderId: string): Promise<SentDocumentView[]> {
  const { orgId } = await requireSupplierSession();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('commercial_documents')
    .select('id, document_type, document_number, document_date, storage_path, created_at')
    .eq('marketplace_order_id', marketplaceOrderId)
    .eq('uploaded_by_org_id', orgId)
    .order('created_at', { ascending: false });
  if (error) throw mapSupabaseError(error);
  return Promise.all((data ?? []).map(async (d) => ({
    id: d.id,
    documentType: d.document_type,
    documentNumber: d.document_number,
    documentDate: d.document_date,
    sentAt: d.created_at,
    hasFile: !!d.storage_path,
    fileUrl: d.storage_path ? await getSupplierDocumentSignedUrl(d.storage_path).catch(() => null) : null,
  })));
}

/** Documenti che il fornitore ha inviato a una pasticceria (scheda cliente), dal più recente, a pagine. */
export async function listSupplierDocumentsForCustomer(customerOrgId: string, limit = 20): Promise<{ documents: (SentDocumentView & { marketplaceOrderId: string | null })[]; total: number }> {
  const { orgId } = await requireSupplierSession();
  const supabase = await createClient();
  const { data, error, count } = await supabase
    .from('commercial_documents')
    .select('id, document_type, document_number, document_date, storage_path, created_at, marketplace_order_id', { count: 'exact' })
    .eq('uploaded_by_org_id', orgId)
    .eq('organization_id', customerOrgId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(0, limit - 1);
  if (error) throw mapSupabaseError(error);
  const documents = await Promise.all((data ?? []).map(async (d) => ({
    id: d.id,
    documentType: d.document_type,
    documentNumber: d.document_number,
    documentDate: d.document_date,
    sentAt: d.created_at,
    hasFile: !!d.storage_path,
    fileUrl: d.storage_path ? await getSupplierDocumentSignedUrl(d.storage_path).catch(() => null) : null,
    marketplaceOrderId: d.marketplace_order_id,
  })));
  return { documents, total: count ?? documents.length };
}

/** Lato cliente: documenti di un ordine condiviso (DDT e fatture del fornitore), con il file apribile. */
export async function listMarketplaceOrderDocuments(marketplaceOrderId: string): Promise<SentDocumentView[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('commercial_documents')
    .select('id, document_type, document_number, document_date, storage_path, created_at')
    .eq('organization_id', orgId)
    .eq('marketplace_order_id', marketplaceOrderId)
    .order('created_at', { ascending: false });
  if (error) throw mapSupabaseError(error);
  return Promise.all((data ?? []).map(async (d) => ({
    id: d.id,
    documentType: d.document_type,
    documentNumber: d.document_number,
    documentDate: d.document_date,
    sentAt: d.created_at,
    hasFile: !!d.storage_path,
    fileUrl: d.storage_path ? await getDocumentSignedUrl(d.storage_path).catch(() => null) : null,
  })));
}

export interface SentDocumentView {
  id: string;
  documentType: DocumentType;
  documentNumber: string | null;
  documentDate: string;
  sentAt: string;
  hasFile: boolean;
  /** Link temporaneo (1 ora) al file originale; null se il documento ha solo i riferimenti o il file non si apre. */
  fileUrl: string | null;
}
