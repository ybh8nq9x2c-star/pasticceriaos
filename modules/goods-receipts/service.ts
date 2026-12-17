// =============================================================================
// modules/goods-receipts/service.ts
// Business logic del GOODS RECEIPT ENGINE (unico per supplier e bakery).
//
// REGOLA NON NEGOZIABILE: lo stock cambia SOLO tramite la RPC transazionale
// complete_purchase_receipt (movimenti inbound + lotti + ordine collegato).
// Qui si gestisce il ciclo di vita del receipt e il matching; mai update
// diretti delle giacenze.
//
// RUOLI (coerenti col resto dell'app): qualunque membro dell'organizzazione
// può creare/aggiornare/completare ricevimenti e registrare discrepanze
// (stessa policy delle altre scritture operative, RLS per org). La creazione
// prodotto al volo riusa il catalog service (nessun gate aggiuntivo oggi).
// =============================================================================

import { readAllPages } from '@/lib/supabase/paging';
import { businessToday } from '@/lib/business-calendar';
import { requireOrgId, requireSession, requireUserId as identityUserId } from '@/modules/identity/service';
import { createClient } from '@/lib/supabase/server';
import { assertValidUpload, uploadCommercialDocument } from '@/lib/storage';
import { BusinessRuleError, mapSupabaseError, NotFoundError } from '@/lib/errors';
import * as documentsRepo from '@/modules/documents/repository';
import { refreshOrderComparisons } from '@/modules/documents/service';
import { createIngredient } from '@/modules/catalog/service';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import type { Database, ReceiptStatus, UnitOfMeasure } from '@/lib/database.types';
import * as repo from './repository';
import {
  acquireDocumentSchema,
  addLineSchema,
  attachDocumentSchema,
  createProductFromLineSchema,
  createReceiptSchema,
  fillLineSchema,
  importDdtSchema,
  resolveLineProductSchema,
  scanSchema,
  updateLineSchema,
} from './schemas';
import {
  AUTO_MATCH_THRESHOLD,
  matchProduct,
  normalizeBarcode,
  suggestProducts,
  type CatalogProductRef,
  type ProductMatch,
} from './matching';
import { parseDdtText, type ParsedDdt } from './ddt-parser';
import { extractPdfText } from './pdf-text';
import { parseGs1, gs1ToLineFields } from './gs1';
import { convertQty, unitConversionFactor } from './units';
import { planScan, rebalanceGroupExpected } from './scan-target';
import { mergeDdtIntoSession } from './ddt-merge';
import { sha256OfFile } from '@/lib/file-hash';
import { isDocumentPractice, partitionPractice, wholeLineQuantity } from './review';
import { codeKey, nameKey } from './item-links';
import { checkRepeatError } from './receipt-errors';
import { needsManualDdtCheck, manualDdtAdvice } from './manual-ddt';
import { loadPractice } from './practice-state';
export { ReceiptRepeatError } from './receipt-errors';
import type { ReceiptDetail, ReceiptListItem } from './types';

const OPEN_STATUSES: ReceiptStatus[] = ['draft', 'expected', 'partial'];

/** Chi sta scrivendo: la stessa verifica della sessione, una volta per richiesta (modules/identity). */
const requireUserId = (): Promise<string> => identityUserId();

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listReceipts(filter: repo.ListReceiptsFilter = {}): Promise<ReceiptListItem[]> {
  const orgId = await requireOrgId();
  return repo.listReceipts(orgId, filter);
}

export async function getReceipt(id: string): Promise<ReceiptDetail> {
  const orgId = await requireOrgId();
  const detail = await repo.getReceiptDetail(id);
  if (detail.organizationId !== orgId) throw new NotFoundError('Ricevimento');
  return detail;
}

export interface ScanLookupResult {
  match: ProductMatch | null;
  suggestions: ProductMatch[];
}

/** Lookup prodotto per scanner / inserimento manuale del codice. */
export async function lookupProduct(codeOrName: string): Promise<ScanLookupResult> {
  const orgId = await requireOrgId();
  const catalog = await repo.listCatalogRefs(orgId);
  const match = matchProduct(catalog, {
    barcode: codeOrName,
    sku: codeOrName,
    name: codeOrName,
  });
  if (match && match.confidence >= AUTO_MATCH_THRESHOLD) return { match, suggestions: [] };
  return { match: null, suggestions: suggestProducts(catalog, codeOrName, 5) };
}

// ---------------------------------------------------------------------------
// Creazione receipt
// ---------------------------------------------------------------------------

export async function createReceipt(raw: unknown): Promise<string> {
  const orgId = await requireOrgId();
  const userId = await requireUserId();
  const input = createReceiptSchema.parse(raw);

  const status: ReceiptStatus = 'draft';
  const lines: Database['public']['Tables']['purchase_receipt_lines']['Insert'][] = [];
  const supplierId = input.supplierId || null;

  // W4 (061): ricevimento da ORDINE = find-or-create ATOMICO in una RPC
  // (advisory lock per ordine + indice "un ricevimento aperto per ordine").
  // Prima erano due richieste (cerca, poi crea): due operatori potevano aprire
  // due sessioni sullo stesso residuo. Le righe nascono dal residuo di ogni riga
  // d'ordine e sono collegate a order_line_item_id (avanzamento per riga).
  if (input.purchaseOrderId) {
    return repo.openReceiptForOrder({
      orderId: input.purchaseOrderId,
      mode: input.mode,
      ddtNumber: input.ddtNumber || null,
      ddtDate: input.ddtDate || null,
      notes: input.notes || null,
    });
  }

  const receiptId = await repo.insertReceipt({
    organization_id: orgId,
    mode: input.mode,
    supplier_id: supplierId,
    purchase_order_id: input.purchaseOrderId || null,
    ddt_number: input.ddtNumber || null,
    ddt_date: input.ddtDate || null,
    status,
    notes: input.notes || null,
    created_by: userId,
  });

  if (lines.length > 0) {
    await repo.insertLines(lines.map((l) => ({ ...l, receipt_id: receiptId })));
  }
  return receiptId;
}

export interface ImportDdtResult {
  receiptId: string;
  parsed: ParsedDdt;
  matchedCount: number;
  unmatchedCount: number;
  /** V2: esito di archiviazione SEPARATO dal ricevimento (che esiste comunque). */
  archived: boolean;
  /** 091 — questo DDT era già stato acquisito: è il ricevimento di allora, niente di nuovo è stato creato. */
  duplicate?: DdtDuplicate | null;
}

/**
 * 091 — il DDT riconosciuto come già trattato.
 *   same_file     = lo stesso file;
 *   same_document = stesso fornitore, numero e data (la foto e poi il PDF dello stesso DDT);
 * `completed`: il ricevimento di allora ha già carichi a magazzino o è chiuso.
 * `linesAdded`: il documento di allora non aveva righe e questa lettura le ha portate.
 */
export interface DdtDuplicate {
  reason: 'same_file' | 'same_document';
  documentId: string;
  receiptStatus: ReceiptStatus;
  linesAdded: boolean;
}

/**
 * Cerca il DDT fra i documenti già acquisiti e, se c'è, il suo ricevimento
 * ancora valido. Il riconoscimento usa l'impronta del file e, quando la lettura
 * dà numero e data, l'identità commerciale: fornitore + numero + data. Numero e
 * data da soli NON bastano (senza fornitore non si deduce nulla).
 */
async function findAcquiredDdt(
  orgId: string, sha: string, key: { supplierId: string | null; number: string | null; date: string | null },
): Promise<{ twin: documentsRepo.DocumentTwin; receiptId: string | null; receiptStatus: ReceiptStatus | null } | null> {
  const twins = await documentsRepo.findTwins(orgId, {
    sha, supplierId: key.supplierId, documentType: 'delivery_note', number: key.number, date: key.date,
  });
  const twin = twins.find((t) => t.relation === 'same_file') ?? twins.find((t) => t.relation === 'same_identity') ?? null;
  if (!twin) return null;
  const live = (await documentsRepo.listReceiptsOfDocument(twin.id)).filter((r) => r.status !== 'cancelled');
  const receipt = live[live.length - 1] ?? null;
  return { twin, receiptId: receipt?.id ?? null, receiptStatus: (receipt?.status as ReceiptStatus | undefined) ?? null };
}

const ddtLines = (parsed: ParsedDdt): documentsRepo.InsertLineRow[] =>
  parsed.lines.map((l) => ({
    orderLineItemId: null,
    ingredientProductId: null,
    description: l.rawName,
    quantity: l.qty,
    unit: l.unit,
    unitPrice: null,
    source: 'document_read' as const,
  }));

/**
 * Il DDT è già stato acquisito e ha un ricevimento valido: si torna a quello.
 * Unica cosa che una seconda copia può aggiungere: le righe, se il documento di
 * allora non ne aveva (foto senza lettura) e questa lettura sì. Mai un secondo
 * ricevimento, mai quantità proposte due volte.
 */
async function reuseAcquiredDdt(
  orgId: string,
  found: { twin: documentsRepo.DocumentTwin; receiptId: string; receiptStatus: ReceiptStatus },
  parsed: ParsedDdt | null,
): Promise<DdtDuplicate> {
  let linesAdded = false;
  if (parsed && parsed.lines.length > 0 && found.twin.linesCount === 0) {
    await documentsRepo.insertLines(found.twin.id, ddtLines(parsed));
    linesAdded = true;
    if (OPEN_STATUSES.includes(found.receiptStatus)) await mergeParsedDdt(found.receiptId, orgId, parsed);
  }
  return {
    reason: found.twin.relation === 'same_file' ? 'same_file' : 'same_document',
    documentId: found.twin.id,
    receiptStatus: found.receiptStatus,
    linesAdded,
  };
}

type LineInsert = Database['public']['Tables']['purchase_receipt_lines']['Insert'];
type PreparedDdtLine = Omit<LineInsert, 'receipt_id'>;

/**
 * Matching righe DDT → catalogo dell'org. UNITÀ: mai coercizzare all'unità del
 * prodotto senza convertire la quantità (DDT "25 kg" su prodotto in grammi
 * deve diventare 25000 g, non "25 g"). Unità NON convertibile → il match
 * automatico decade a 'pending' con avviso: decide l'operatore.
 */
function prepareDdtLines(
  parsed: ParsedDdt,
  catalog: CatalogProductRef[],
  supplierId: string | null,
): { lines: PreparedDdtLine[]; matched: number; source: ParsedDdt['lines'] } {
  let matched = 0;
  const lines = parsed.lines.map((l, i) => {
    // Il codice articolo vale fra i prodotti del fornitore del ricevimento (094): mai su tutto il catalogo.
    const m = matchProduct(catalog, { sku: l.sku, name: l.rawName, supplierId });
    let auto = Boolean(m && m.confidence >= AUTO_MATCH_THRESHOLD);
    let qtyExpected = l.qty;
    let unit: UnitOfMeasure = l.unit;
    if (auto && m) {
      const converted = convertQty(l.qty, l.unit, m.product.unit);
      if (converted === null) {
        auto = false;
        parsed.warnings.push(
          `"${l.rawName}": unità DDT (${l.unit}) non convertibile in quella del prodotto "${m.product.name}" (${m.product.unit}) — riga da risolvere manualmente.`,
        );
      } else {
        qtyExpected = converted;
        unit = m.product.unit;
      }
    }
    if (auto) matched++;
    return {
      product_id: auto && m ? m.product.id : null,
      raw_product_name: l.rawName,
      sku: l.sku,
      qty_expected: qtyExpected,
      unit,
      lot_number: l.lotNumber,
      line_status: (auto ? 'matched' : 'pending') as LineInsert['line_status'],
      sort_order: i,
    };
  });
  return { lines, matched, source: parsed.lines };
}

/**
 * Archivia il file nel bucket documenti. V2: un fallimento di STORAGE non
 * blocca il ricevimento (che esiste e si lavora), ma l'esito torna separato
 * (`archived: false` → path null sul documento) e la UI lo dice, con
 * «Riallega il file». Un file NON VALIDO invece viene rifiutato prima, da
 * assertValidUpload: è un errore per l'utente, non un archivio fallito.
 */
async function tryArchive(file: File, orgId: string): Promise<string | null> {
  try {
    return await uploadCommercialDocument(file, orgId, 'delivery_note');
  } catch (err) {
    console.error('[goods-receipts] archiviazione DDT fallita', err);
    return null;
  }
}

/**
 * Aggiorna updated_at della testata: «ultimo salvataggio» della bozza. Best-effort.
 * ADR 011 D4 (073): con `lineId` registra anche l'ultima riga modificata, così
 * «Riprendi dalla riga» funziona da qualsiasi dispositivo (FK: riga di QUESTO ricevimento).
 */
async function touchReceipt(receiptId: string, lineId?: string): Promise<void> {
  try {
    await repo.patchReceipt(receiptId, lineId ? { last_line_id: lineId, last_line_at: new Date().toISOString() } : {});
  } catch (err) {
    console.error('[goods-receipts] aggiornamento ultimo salvataggio fallito', err);
  }
}

/**
 * Import DDT PDF: estrae testo → parsing → documento conservato (storage +
 * commercial_documents) → receipt 'expected' con righe matchate sul catalogo.
 * Best-effort: righe non riconosciute restano 'pending' e si risolvono in UI.
 */
export async function importDdt(raw: unknown, file: File): Promise<ImportDdtResult> {
  const orgId = await requireOrgId();
  const userId = await requireUserId();
  const input = importDdtSchema.parse(raw);

  await assertValidUpload(file);
  const text = await extractPdfText(file);
  const parsed = parseDdtText(text);
  if (parsed.lines.length === 0) {
    parsed.warnings.push('Nessuna riga leggibile nel PDF: aggiungi le righe a mano o scansiona i colli.');
  }

  // 091 — DDT già trattato: si torna al ricevimento di allora, senza crearne un secondo.
  const sha = await sha256OfFile(file);
  const found = await findAcquiredDdt(orgId, sha, {
    supplierId: input.supplierId || null, number: parsed.header.ddtNumber, date: parsed.header.ddtDate,
  });
  if (found?.receiptId && found.receiptStatus) {
    const duplicate = await reuseAcquiredDdt(orgId, { twin: found.twin, receiptId: found.receiptId, receiptStatus: found.receiptStatus }, parsed);
    return { receiptId: found.receiptId, parsed, matchedCount: 0, unmatchedCount: 0, archived: !!found.twin.storagePath, duplicate };
  }

  // Il DDT viene SEMPRE conservato come documento collegato (tracciabilità).
  // Documento già in archivio ma senza un ricevimento valido (annullato): si riusa, non se ne crea un altro.
  const storagePath = found ? found.twin.storagePath : await tryArchive(file, orgId);
  if (found && found.twin.linesCount === 0) await documentsRepo.insertLines(found.twin.id, ddtLines(parsed));

  const documentId = found?.twin.id ?? await documentsRepo.insertDocument(
    {
      organizationId: orgId,
      supplierId: input.supplierId || null,
      purchaseOrderId: null,
      marketplaceOrderId: null,
      documentType: 'delivery_note',
      documentNumber: parsed.header.ddtNumber,
      // La colonna è obbligatoria: senza data letta resta il giorno di acquisizione, DICHIARATO nelle note.
      documentDate: parsed.header.ddtDate ?? businessToday(),
      dueDate: null,
      totalAmount: null,
      notes: [
        parsed.header.supplierName
          ? `Importato dal goods receipt engine — mittente dichiarato: ${parsed.header.supplierName}`
          : 'Importato dal goods receipt engine.',
        ...(parsed.header.ddtDate ? [] : ['Data del documento non letta: quella indicata è il giorno di acquisizione.']),
      ].join(' '),
      uploadedByOrgId: orgId,
      storagePath,
      contentSha256: sha,
      readingCoverage: parsed.lines.length > 0 ? 'complete' : null,
    },
    ddtLines(parsed),
  );

  // Matching PRIMA di creare il receipt, così gli avvisi sulle unità finiscono nelle note.
  const catalog = await repo.listCatalogRefs(orgId);
  const prepared = prepareDdtLines(parsed, catalog, input.supplierId || null);

  const receiptId = await repo.insertReceipt({
    organization_id: orgId,
    mode: input.mode,
    supplier_id: input.supplierId || null,
    source_document_id: documentId,
    ddt_number: parsed.header.ddtNumber,
    ddt_date: parsed.header.ddtDate,
    status: 'expected',
    notes: parsed.warnings.length > 0 ? `Avvisi lettura DDT: ${parsed.warnings.join(' · ')}` : null,
    created_by: userId,
  });

  await repo.insertLines(prepared.lines.map((l) => ({ ...l, receipt_id: receiptId })));

  return {
    receiptId,
    parsed,
    matchedCount: prepared.matched,
    unmatchedCount: parsed.lines.length - prepared.matched,
    archived: storagePath !== null,
  };
}

export interface AcquireResult {
  receiptId: string;
  kind: 'photo' | 'pdf';
  archived: boolean;
  /** Righe lette dal documento (solo PDF con testo); null per la foto. */
  linesRead: number | null;
  /** 091 — DDT già acquisito: nessun nuovo ricevimento, nessuna quantità proposta una seconda volta. */
  duplicate?: DdtDuplicate | null;
}

/**
 * V2 — CAPTURE-FIRST. Tre ingressi alla STESSA bozza durevole:
 *   • foto del DDT (kind 'photo'): niente OCR. Si apre la bozza (dall'ordine,
 *     se indicato: righe dal residuo; altrimenti vuota), si archivia la foto
 *     come commercial_documents collegato, le righe si compilano a mano,
 *     dall'ordine o con lo scanner;
 *   • PDF (kind 'pdf'): senza ordine = importDdt; con ordine = le righe lette
 *     si appoggiano alle righe attese della sessione dell'ordine (ddt-merge);
 *   • scansione: createReceipt + scanner sul dettaglio.
 * La bozza nasce PRIMA dell'archiviazione: se lo storage fallisce il
 * ricevimento c'è e l'esito (archived) torna separato. Nessun movimento di
 * magazzino qui: quello avviene solo con completeReceipt.
 */
export async function acquireDocument(raw: unknown, file: File): Promise<AcquireResult> {
  const orgId = await requireOrgId();
  const input = acquireDocumentSchema.parse(raw);
  const { type } = await assertValidUpload(file);

  if (input.kind === 'pdf' && type !== 'application/pdf') {
    throw new BusinessRuleError('Per «Carica PDF» serve un PDF. Per una foto usa «Scatta DDT».');
  }

  if (input.kind === 'pdf' && !input.purchaseOrderId) {
    const r = await importDdt({ mode: input.mode, supplierId: input.supplierId }, file);
    return { receiptId: r.receiptId, kind: 'pdf', archived: r.archived, linesRead: r.parsed.lines.length, duplicate: r.duplicate ?? null };
  }

  // Lettura PRIMA di aprire la bozza: un PDF illeggibile non lascia gusci.
  const parsed = type === 'application/pdf' ? parseDdtText(await extractPdfText(file)) : null;

  // 091 — DDT già trattato (stesso file, o stesso fornitore/numero/data): si
  // torna al suo ricevimento. Vale anche se quel ricevimento è già chiuso: lo
  // stesso DDT non giustifica un secondo carico.
  const sha = await sha256OfFile(file);
  let keySupplier = input.supplierId || null;
  if (!keySupplier && input.purchaseOrderId && (parsed?.header.ddtNumber ?? input.ddtNumber)) {
    keySupplier = (await listReceivableOrders()).find((o) => o.id === input.purchaseOrderId)?.supplierId ?? null;
  }
  // Numero e data: dal PDF letto qui, oppure da chi ha già letto la foto (la chat).
  const ddtNumber = parsed?.header.ddtNumber ?? input.ddtNumber ?? null;
  const ddtDate = parsed?.header.ddtDate ?? input.ddtDate ?? null;
  const found = await findAcquiredDdt(orgId, sha, { supplierId: keySupplier, number: ddtNumber, date: ddtDate });
  if (found?.receiptId && found.receiptStatus) {
    const duplicate = await reuseAcquiredDdt(orgId, { twin: found.twin, receiptId: found.receiptId, receiptStatus: found.receiptStatus }, parsed);
    return {
      receiptId: found.receiptId, kind: type === 'application/pdf' ? 'pdf' : 'photo',
      archived: !!found.twin.storagePath, linesRead: parsed ? parsed.lines.length : null, duplicate,
    };
  }

  const receiptId = await createReceipt({
    mode: input.mode,
    supplierId: input.supplierId || '',
    purchaseOrderId: input.purchaseOrderId || '',
  });
  const receipt = await repo.getReceiptRow(receiptId);

  // Documento già in archivio senza un ricevimento valido: si riusa (file già caricato una volta).
  const storagePath = found ? found.twin.storagePath : await tryArchive(file, orgId);
  let documentId: string | null = found?.twin.id ?? null;
  try {
    if (found && parsed && parsed.lines.length > 0 && found.twin.linesCount === 0) {
      await documentsRepo.insertLines(found.twin.id, ddtLines(parsed));
    }
    documentId ??= await documentsRepo.insertDocument(
      {
        organizationId: orgId,
        supplierId: receipt.supplier_id,
        purchaseOrderId: parsed ? receipt.purchase_order_id : null,
        marketplaceOrderId: null,
        documentType: 'delivery_note',
        documentNumber: ddtNumber ?? receipt.ddt_number,
        documentDate: ddtDate ?? receipt.ddt_date ?? businessToday(),
        dueDate: null,
        totalAmount: null,
        notes: parsed ? 'DDT PDF caricato sul ricevimento dell\'ordine.' : 'Foto del DDT acquisita dal ricevimento (senza lettura automatica).',
        uploadedByOrgId: orgId,
        storagePath,
        contentSha256: sha,
        readingCoverage: parsed && parsed.lines.length > 0 ? 'complete' : null,
      },
      parsed ? ddtLines(parsed) : [],
    );
  } catch (err) {
    console.error('[goods-receipts] registrazione documento fallita', err);
  }

  if (documentId && !receipt.source_document_id) {
    await repo.patchReceipt(receiptId, {
      source_document_id: documentId,
      ddt_number: receipt.ddt_number ?? ddtNumber,
      ddt_date: receipt.ddt_date ?? ddtDate,
    });
  } else {
    await touchReceipt(receiptId);
  }

  if (parsed) await mergeParsedDdt(receiptId, orgId, parsed);

  return {
    receiptId,
    kind: type === 'application/pdf' ? 'pdf' : 'photo',
    archived: storagePath !== null && documentId !== null,
    linesRead: parsed ? parsed.lines.length : null,
  };
}

/** Applica le righe di un DDT letto alla sessione aperta (vedi ddt-merge.ts). */
async function mergeParsedDdt(receiptId: string, orgId: string, parsed: ParsedDdt): Promise<void> {
  const catalog = await repo.listCatalogRefs(orgId);
  const detail = await repo.getReceiptDetail(receiptId);
  const prepared = prepareDdtLines(parsed, catalog, detail.supplier?.id ?? null);
  assertOpen(detail.status);

  const plan = mergeDdtIntoSession(
    detail.lines.map((l) => ({
      id: l.id,
      productId: l.productId,
      unit: l.unit,
      qtyReceived: l.qtyReceived,
      qtyPosted: l.qtyPosted,
      lotNumber: l.lotNumber,
    })),
    prepared.lines.map((l) => ({
      productId: l.product_id ?? null,
      qty: Number(l.qty_expected ?? 0),
      unit: l.unit as UnitOfMeasure,
      lotNumber: l.lot_number ?? null,
      payload: l,
    })),
  );

  for (const u of plan.updates) {
    const current = detail.lines.find((l) => l.id === u.lineId)!;
    await repo.patchLine(u.lineId, {
      qty_received: u.qtyReceived, lot_number: u.lotNumber,
      ...(current.qtyPosted > 0 ? { expiry_date: null } : {}),
    }, current.qtyPosted);
  }
  if (plan.extras.length > 0) {
    // Merce in più rispetto all'ordine: quantità del DDT come proposta, nessun atteso.
    await repo.insertLines(
      plan.extras.map((l, i) => ({
        ...l,
        receipt_id: receiptId,
        qty_received: l.qty_expected ?? 0,
        qty_expected: null,
        sort_order: detail.lines.length + i,
      })),
    );
  }
  const warnings = [
    ...parsed.warnings,
    ...(parsed.lines.length === 0 ? ['Nessuna riga leggibile nel PDF: le righe restano quelle dell\'ordine.'] : []),
  ];
  if (warnings.length > 0) {
    await repo.patchReceipt(receiptId, {
      notes: [detail.notes, `Avvisi lettura DDT: ${warnings.join(' · ')}`].filter(Boolean).join('\n'),
    });
  }
}

/**
 * V2 — «Riallega il file»: archivia (di nuovo) il documento di un ricevimento.
 * Qui un fallimento di storage È un errore: è il tentativo esplicito.
 */
export async function attachReceiptDocument(raw: unknown, file: File): Promise<void> {
  const orgId = await requireOrgId();
  const input = attachDocumentSchema.parse(raw);
  const receipt = await repo.getReceiptRow(input.receiptId);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  if (receipt.status === 'cancelled') throw new BusinessRuleError('Il ricevimento è annullato.');

  const sha = await sha256OfFile(file);
  const path = await uploadCommercialDocument(file, orgId, 'delivery_note');

  if (receipt.source_document_id) {
    const doc = await documentsRepo.getDocumentById(receipt.source_document_id);
    if (doc.storagePath) {
      throw new BusinessRuleError('Il documento di questo ricevimento è già archiviato.');
    }
    await documentsRepo.patchDocument(receipt.source_document_id, { storagePath: path, contentSha256: doc.contentSha256 ?? sha });
  } else {
    const documentId = await documentsRepo.insertDocument(
      {
        organizationId: orgId,
        supplierId: receipt.supplier_id,
        purchaseOrderId: null,
        marketplaceOrderId: null,
        documentType: 'delivery_note',
        documentNumber: receipt.ddt_number,
        documentDate: receipt.ddt_date ?? businessToday(),
        dueDate: null,
        totalAmount: null,
        notes: 'Allegato al ricevimento.',
        uploadedByOrgId: orgId,
        storagePath: path,
        contentSha256: sha,
      },
      [],
    );
    await repo.patchReceipt(receipt.id, { source_document_id: documentId });
  }
}

// ---------------------------------------------------------------------------
// Righe: scan, aggiornamento, risoluzione matching
// ---------------------------------------------------------------------------

function assertOpen(status: ReceiptStatus): void {
  if (!OPEN_STATUSES.includes(status)) {
    throw new BusinessRuleError(
      `Il ricevimento è "${status}": non è più modificabile.`,
    );
  }
}

export interface ScanOutcome {
  status: 'matched' | 'unmatched';
  lineId: string | null;
  productName: string | null;
  suggestions: ProductMatch[];
  /**
   * V2 (UX-13): dove è finita la lettura.
   *   increment          → stessa riga (stesso prodotto e lotto)
   *   attach_to_expected → la riga attesa dell'ordine ha preso il lotto
   *   new_lot_same_line  → «Nuovo lotto per la stessa consegna» (stessa riga d'ordine)
   *   new_line           → riga nuova (prodotto non presente o codice ignoto)
   */
  link: 'increment' | 'attach_to_expected' | 'new_lot_same_line' | 'new_line';
  lotNumber: string | null;
  /** 091 — questa scansione (stessa chiave) era già stata registrata: nessun incremento ora. */
  replayed?: boolean;
}

/**
 * Mantiene coerente l'atteso tra le righe di lotto di una stessa riga d'ordine
 * (scan-target.rebalanceGroupExpected): il totale atteso non cambia e ogni riga
 * di lotto mostra il proprio atteso. Lo stato non dipende più da questo: dalla
 * 068 (ADR 006) la RPC lo calcola per riga d'ordine sommando i lotti.
 * Tocca solo qty_expected; mai qty_posted né il ledger.
 */
async function rebalanceOrderLineGroup(receiptId: string, orderLineItemId: string | null): Promise<void> {
  if (!orderLineItemId) return;
  const detail = await repo.getReceiptDetail(receiptId);
  const group = detail.lines.filter((l) => l.orderLineItemId === orderLineItemId);
  if (group.length < 2) return;
  const changes = rebalanceGroupExpected(group, group[0].id);
  for (const c of changes) {
    await repo.patchLine(c.id, { qty_expected: c.qtyExpected });
  }
}

/**
 * Registra una lettura barcode sul receipt (V2: vedi scan-target.ts):
 *  • stessa riga per prodotto+lotto → incrementa qty_received;
 *  • riga attesa vuota + lotto → la riga attesa prende il lotto;
 *  • altro lotto dello stesso prodotto → riga di lotto agganciata alla stessa
 *    riga d'ordine, atteso ridistribuito;
 *  • altrimenti riga nuova (matchata se il codice è in catalogo).
 * Lotto e scadenza vengono SOLO dalla lettura corrente: mai ereditati.
 * Un codice ignoto NON è un errore: torna 'unmatched' con suggerimenti.
 */
export async function registerScan(raw: unknown): Promise<ScanOutcome> {
  const orgId = await requireOrgId();
  await requireUserId();
  const input = scanSchema.parse(raw);

  const receipt = await repo.getReceiptRow(input.receiptId);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const code = normalizeBarcode(input.code) || input.code.trim();
  const catalog = await repo.listCatalogRefs(orgId);
  const match = matchProduct(catalog, { barcode: input.code, sku: input.code, supplierId: receipt.supplier_id });
  const lot = (input.lotNumber ?? '').trim() || null;
  const expiry = input.expiryDate || null;
  const scanKey = (input.scanKey ?? '').trim() || null;

  // Tracciabilità GS1: riparsa il raw payload (server = unica fonte) e ricava le
  // colonne canoniche + raw + mappa AI completa. Nessun dato GS1 utile va perso.
  const gs1 = input.gs1Raw ? gs1ToLineFields(parseGs1(input.gs1Raw)) : null;
  const gs1Plan = gs1
    ? {
        gtin: gs1.gtin,
        sscc: gs1.sscc,
        case_quantity: gs1.caseQuantity,
        production_date: gs1.productionDate,
        gs1_raw: gs1.gs1Raw,
        gs1_ai: gs1.gs1Ai,
      }
    : {};

  // Il piano nasce dalla lettura corrente; la SCRITTURA è della RPC (091), che
  // sotto il lock del ricevimento incrementa a partire dal valore vero in quel
  // momento e riconosce la chiave di una scansione già registrata. Così due
  // scansioni simultanee sono due incrementi e il retry della stessa nessuno.
  const detail = await repo.getReceiptDetail(input.receiptId);
  const common = { qty: input.qty, lot, expiry, barcode: code, gs1: gs1Plan };

  if (match && match.confidence >= AUTO_MATCH_THRESHOLD) {
    const plan = planScan(detail.lines, match.product.id, lot);
    const base = { status: 'matched' as const, productName: match.product.name, suggestions: [], lotNumber: lot };
    const parent = plan.kind === 'new_lot_same_line' ? detail.lines.find((l) => l.id === plan.parentLineId) : null;
    const applied = await repo.applyScan(input.receiptId, scanKey, {
      ...common,
      kind: plan.kind,
      line_id: plan.kind === 'increment' || plan.kind === 'attach_to_expected' ? plan.lineId : null,
      product_id: match.product.id,
      order_line_item_id: plan.kind === 'new_lot_same_line' ? plan.orderLineItemId : null,
      raw_name: match.product.name,
      sku: match.product.sku,
      unit: parent?.unit ?? match.product.unit,
    });
    const link = (['increment', 'attach_to_expected', 'new_lot_same_line', 'new_line'] as const).find((k) => k === applied.link) ?? plan.kind;
    if (!applied.replayed && applied.lineId) {
      const line = (await repo.getReceiptDetail(input.receiptId)).lines.find((l) => l.id === applied.lineId);
      await rebalanceOrderLineGroup(input.receiptId, line?.orderLineItemId ?? null);
    }
    return { ...base, lineId: applied.lineId, link, replayed: applied.replayed };
  }

  // Codice non riconosciuto: riga pending con il codice, scelta manuale in UI.
  const applied = await repo.applyScan(input.receiptId, scanKey, { ...common, kind: 'unmatched', unit: 'pz', raw_name: `Codice ${code}` });
  return {
    status: 'unmatched',
    lineId: applied.lineId,
    productName: null,
    suggestions: suggestProducts(catalog, code, 5),
    link: 'new_line',
    lotNumber: lot,
    replayed: applied.replayed,
  };
}

/**
 * V2 (UX-04) — «Tutta la riga»: mette in bozza l'intero atteso della riga.
 * Solo bozza: nessun movimento finché non si conferma il ricevimento.
 */
export async function fillWholeLine(raw: unknown): Promise<void> {
  const orgId = await requireOrgId();
  const input = fillLineSchema.parse(raw);
  const line = await repo.getLineById(input.lineId);
  const receipt = await repo.getReceiptRow(line.receipt_id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const qty = wholeLineQuantity({
    qtyExpected: line.qty_expected === null ? null : Number(line.qty_expected),
    qtyPosted: Number(line.qty_posted),
  });
  if (qty === null) {
    throw new BusinessRuleError('Questa riga non ha una quantità attesa: scrivi la quantità ricevuta.');
  }
  await repo.patchLine(line.id, {
    qty_received: qty,
    ...(Number(line.qty_posted) > 0 && Number(line.qty_posted) === Number(line.qty_received)
      ? { lot_number: null, expiry_date: null } : {}),
    // 094/4C: come updateLine, su una riga di un DDT la quantità «tutta la riga» è DETTA da chi riceve
    // (il documento resta in qty_documented) e, con un prodotto, la riga non è più aperta.
    ...((line as { document_key?: string | null }).document_key
      ? { received_basis: 'stated' as const, ...(line.product_id ? { open_reason: null } : {}) }
      : {}),
  }, Number(line.qty_posted));
  await touchReceipt(receipt.id, input.lineId);
}

/**
 * V2 — «Segna tutto arrivato»: mette in bozza l'atteso di tutte le righe
 * associate non ancora piene. NON contabilizza: il carico resta a
 * «Conferma e aggiorna magazzino» (completeReceipt), dopo la revisione.
 */
export async function fillAllExpected(id: string): Promise<number> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const detail = await repo.getReceiptDetail(id);
  // 4C: su un ricevimento nato da un DDT letto l'atteso è l'ordine, non il documento: le righe si
  // segnano «come sul DDT» (fillAsDocumented), le differenze una per una.
  if (isDocumentPractice(detail.lines)) {
    throw new BusinessRuleError('Questo ricevimento viene da un DDT letto: usa «Le altre righe arrivate come sul DDT» e controlla le differenze una per una.');
  }
  const toFill = detail.lines.filter(
    (l) => l.productId && l.qtyExpected !== null && l.qtyReceived < (l.qtyExpected ?? 0),
  );
  for (const l of toFill) {
    await repo.patchLine(l.id, {
      qty_received: l.qtyExpected ?? 0,
      ...(l.qtyPosted > 0 && l.qtyPosted === l.qtyReceived ? { lot_number: null, expiry_date: null } : {}),
    }, l.qtyPosted);
  }
  await touchReceipt(id);
  return toFill.length;
}

/**
 * 4C — «Le altre righe arrivate come sul DDT»: chi riceve dichiara arrivate, come riporta il documento,
 * le righe in cui il DDT dice esattamente ciò che l'ordine aspetta ancora (review.partitionPractice,
 * ricalcolata qui sul server: il client non sceglie né righe né quantità). Le differenze restano da
 * verificare una per una. Solo bozza (`received_basis` = come da DDT): il magazzino si muove con
 * «Conferma e aggiorna magazzino».
 */
export async function fillAsDocumented(id: string): Promise<number> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const [detail, catalog] = await Promise.all([repo.getReceiptDetail(id), repo.listCatalogRefs(orgId)]);
  const practice = partitionPractice(detail.lines, detail.orderLines, new Map(catalog.map((p) => [p.id, p.unit] as const)));
  if (!practice) throw new BusinessRuleError('Questo ricevimento non viene da un DDT letto: non ci sono righe «come sul DDT».');
  for (const { line, check } of practice.asDocument) {
    await repo.patchLine(line.id, { qty_received: check.quantity, received_basis: 'as_document' });
  }
  await touchReceipt(id);
  return practice.asDocument.length;
}

export async function addManualLine(raw: unknown): Promise<string> {
  const orgId = await requireOrgId();
  const userId = await requireUserId();
  const input = addLineSchema.parse(raw);

  const receipt = await repo.getReceiptRow(input.receiptId);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  // P1-E: l'incompatibilità di unità emerge QUANDO la riga nasce, non al
  // completamento (quando il corriere è già andato via).
  if (input.productId) {
    const catalog = await repo.listCatalogRefs(orgId);
    const product = catalog.find((p) => p.id === input.productId);
    if (product && unitConversionFactor(input.unit, product.unit) === null) {
      throw new BusinessRuleError(
        `Unità incompatibili: "${product.name}" è a magazzino in ${product.unit}, la riga è in ${input.unit}. ` +
        `Usa ${product.unit} (o un'unità convertibile) per questa riga.`,
      );
    }
  }

  const detail = await repo.getReceiptDetail(input.receiptId);
  const newLineId = await repo.insertLine({
    receipt_id: input.receiptId,
    product_id: input.productId || null,
    raw_product_name: input.rawProductName,
    sku: input.sku || null,
    barcode: input.barcode ? normalizeBarcode(input.barcode) : null,
    qty_expected: input.qtyExpected ?? null,
    qty_received: input.qtyReceived,
    unit: input.unit,
    lot_number: input.lotNumber || null,
    expiry_date: input.expiryDate || null,
    line_status: input.productId ? 'matched' : 'pending',
    sort_order: detail.lines.length,
    scanned_by: input.viaScan ? userId : null,
    scanned_at: input.viaScan ? new Date().toISOString() : null,
  });
  await touchReceipt(input.receiptId, newLineId);
  return newLineId;
}

/** Consegna successiva già contata. Resta sulla stessa riga d'ordine, senza
 * modificare il documento, il lotto o la scadenza della consegna precedente. */
export async function addOrderArrival(raw: unknown): Promise<void> {
  const orgId = await requireOrgId();
  const input = updateLineSchema.parse(raw);
  const line = await repo.getLineById(input.lineId);
  const receipt = await repo.getReceiptRow(line.receipt_id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);
  if (!input.qtyArrived || !line.order_line_item_id || !line.product_id || !input.seenPosted
    || Number(line.qty_posted) !== input.seenPosted || Number(line.qty_received) !== input.seenPosted) {
    throw new BusinessRuleError('La riga dell’ordine è cambiata. Controlla il ricevimento prima di aggiungere altra merce.');
  }
  const detail = await repo.getReceiptDetail(line.receipt_id);
  if (detail.lines.some((l) => l.qtyReceived > l.qtyPosted)) {
    throw new BusinessRuleError('C’è già una consegna da confermare nell’app. Controlla il ricevimento.');
  }
  const id = await repo.insertLine({
    receipt_id: line.receipt_id, order_line_item_id: line.order_line_item_id, product_id: line.product_id,
    raw_product_name: line.raw_product_name, unit: line.unit, qty_received: input.qtyArrived,
    lot_number: input.lotNumber || null, expiry_date: input.expiryDate || null,
    line_status: 'matched', sort_order: detail.lines.length,
  });
  await rebalanceOrderLineGroup(line.receipt_id, line.order_line_item_id);
  await touchReceipt(line.receipt_id, id);
}

export async function updateLine(raw: unknown): Promise<void> {
  const orgId = await requireOrgId();
  const userId = await requireUserId();
  const input = updateLineSchema.parse(raw);

  const line = await repo.getLineById(input.lineId);
  const receipt = await repo.getReceiptRow(line.receipt_id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const posted = Number(line.qty_posted);
  if (input.qtyArrived !== undefined && (input.qtyReceived !== undefined || input.seenPosted !== posted)) {
    throw new BusinessRuleError('La quantità a magazzino è cambiata. Riapri il ricevimento e verifica il nuovo arrivo.');
  }
  const total = input.qtyArrived === undefined ? input.qtyReceived : Math.round((posted + input.qtyArrived) * 10000) / 10000;
  const newDelivery = posted > 0 && Number(line.qty_received) === posted && total !== undefined && total > posted;
  if (total !== undefined && total < posted) {
    throw new BusinessRuleError(
      `Quantità già contabilizzata a magazzino: ${line.qty_posted}. Per correggere al ribasso usa una rettifica di magazzino.`,
    );
  }

  await repo.patchLine(input.lineId, {
    qty_received: total,
    lot_number: !newDelivery && input.lotNumber === undefined ? undefined : input.lotNumber || null,
    expiry_date: !newDelivery && input.expiryDate === undefined ? undefined : input.expiryDate || null,
    discrepancy_reason:
      input.discrepancyReason === undefined ? undefined : input.discrepancyReason || null,
    line_status: input.discrepancyReason ? 'discrepancy' : undefined,
    scanned_by: input.viaScan ? userId : undefined,
    scanned_at: input.viaScan ? new Date().toISOString() : undefined,
    // 094: su una riga nata da un DDT, la quantità scritta dal sito è DETTA da chi ha ricevuto
    // (ciò che riporta il documento resta in qty_documented); se la riga ha un prodotto non è più aperta.
    ...(total !== undefined && (line as { document_key?: string | null }).document_key
      ? { received_basis: 'stated', ...(line.product_id ? { open_reason: null } : {}) }
      : {}),
  }, total === undefined ? undefined : posted);
  if (total !== undefined) {
    await rebalanceOrderLineGroup(receipt.id, line.order_line_item_id ?? null);
  }
  await touchReceipt(receipt.id, input.lineId);
}

/**
 * 094 — una riga collegata a mano (o con un prodotto creato dalla riga) è una scelta verificata: la
 * prossima volta lo stesso articolo di quel fornitore non si chiede più. Vale per le righe che portano
 * la descrizione del documento, quindi non per quelle precompilate dall'ordine. Il collegamento della
 * riga è già scritto: se il salvataggio della scelta fallisce non la si perde, lo si annota e basta.
 */
async function rememberItemLink(
  receipt: { supplier_id: string | null },
  line: { sku: string | null; raw_product_name: string; order_line_item_id?: string | null },
  productId: string,
  documentKey: string | null,
): Promise<void> {
  if (!receipt.supplier_id || (line.order_line_item_id && !documentKey)) return;
  const itemKey = codeKey(line.sku) ?? nameKey(line.raw_product_name);
  if (!itemKey) return;
  try {
    await repo.setSupplierItemLink({
      supplierId: receipt.supplier_id, itemKey, itemCode: line.sku, itemDescription: line.raw_product_name.slice(0, 300), productId,
    });
  } catch (error) {
    console.error('[goods-receipts] collegamento articolo-fornitore non salvato', { code: (error as { pgCode?: string })?.pgCode ?? 'senza_codice' });
  }
}

/** Associa manualmente una riga non riconosciuta a un prodotto del catalogo. */
export async function resolveLineProduct(raw: unknown): Promise<void> {
  const orgId = await requireOrgId();
  const input = resolveLineProductSchema.parse(raw);

  const line = await repo.getLineById(input.lineId);
  const receipt = await repo.getReceiptRow(line.receipt_id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const catalog = await repo.listCatalogRefs(orgId);
  const product = catalog.find((p) => p.id === input.productId);
  if (!product) throw new NotFoundError('Prodotto');

  if (Number(line.qty_posted) > 0) {
    throw new BusinessRuleError(
      'Questa riga ha già quantità contabilizzate a magazzino: non può cambiare prodotto o unità. Usa una rettifica.',
    );
  }

  // UNITÀ: la riga passa all'unità del prodotto SOLO convertendo le quantità.
  // Non convertibile → errore esplicito (mai "2 pz" che diventano "2 kg").
  // 094: una riga rimasta aperta senza quantità (unità del documento non convertibile) non ha nulla da
  // convertire: prende l'unità del prodotto e basta.
  const lineUnit = line.unit as UnitOfMeasure;
  const nothingToConvert = Number(line.qty_received) === 0 && line.qty_expected === null;
  const factor = unitConversionFactor(lineUnit, product.unit);
  if (factor === null && !nothingToConvert) {
    throw new BusinessRuleError(
      `Unità incompatibili: la riga è in ${lineUnit}, il prodotto "${product.name}" è in ${product.unit}. ` +
      `Azzera la quantità di questa riga e aggiungine una manuale in ${product.unit}, oppure scegli un altro prodotto.`,
    );
  }

  await repo.patchLine(input.lineId, {
    product_id: product.id,
    unit: product.unit,
    qty_received: nothingToConvert ? 0 : convertQty(Number(line.qty_received), lineUnit, product.unit) ?? Number(line.qty_received),
    qty_expected:
      line.qty_expected === null ? null : convertQty(Number(line.qty_expected), lineUnit, product.unit),
    line_status: 'matched',
    // 094: la riga non è più «da collegare».
    open_reason: null,
  });
  await touchReceipt(receipt.id, input.lineId);
  await rememberItemLink(receipt, line, product.id, (line as { document_key?: string | null }).document_key ?? null);

  // Apprendimento barcode: se la riga ha un codice e il prodotto non ne ha uno,
  // salvalo sul prodotto (i prossimi scan matchano da soli).
  if (line.barcode && !product.barcode) {
    const supabase = await createClient<Database>();
    const { error } = await supabase
      .from('ingredient_products')
      .update({ barcode: line.barcode })
      .eq('id', product.id)
      .is('barcode', null);
    if (error) {
      console.error('[goods-receipts] salvataggio barcode su prodotto fallito', error);
    }
  }
}

/** Crea il prodotto al volo dal nome riga e lo associa (riusa il catalog service). */
export async function createProductFromLine(raw: unknown): Promise<void> {
  const orgId = await requireOrgId();
  const input = createProductFromLineSchema.parse(raw);

  const line = await repo.getLineById(input.lineId);
  const receipt = await repo.getReceiptRow(line.receipt_id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  if (Number(line.qty_posted) > 0) {
    throw new BusinessRuleError(
      'Questa riga ha già quantità contabilizzate a magazzino: non può cambiare prodotto o unità. Usa una rettifica.',
    );
  }

  // UNITÀ: il nuovo prodotto nasce in input.unit e la riga vi si aggancia —
  // le quantità della riga vanno convertite, o l'unità scelta è incompatibile.
  const lineUnit = line.unit as UnitOfMeasure;
  // 094: riga aperta senza quantità → nulla da convertire, il prodotto nasce nell'unità scelta.
  const qtyReceivedConv = Number(line.qty_received) === 0 && line.qty_expected === null ? 0 : convertQty(Number(line.qty_received), lineUnit, input.unit);
  if (qtyReceivedConv === null) {
    throw new BusinessRuleError(
      `Unità incompatibili: la riga è in ${lineUnit} ma stai creando il prodotto in ${input.unit}. ` +
      `Crea il prodotto in ${lineUnit}, oppure azzera la riga e aggiungine una manuale in ${input.unit}.`,
    );
  }

  const created = await createIngredient({
    name: input.name,
    sku: input.sku ?? '',
    unit: input.unit,
    supplierId: receipt.supplier_id ?? '',
    unitPrice: '',
    notes: 'Creato dal ricevimento merce.',
  });

  const barcode = input.barcode ? normalizeBarcode(input.barcode) : line.barcode;
  if (barcode) {
    const supabase = await createClient<Database>();
    const { error } = await supabase
      .from('ingredient_products')
      .update({ barcode })
      .eq('id', created.id);
    if (error) console.error('[goods-receipts] set barcode su nuovo prodotto fallito', error);
  }

  await repo.patchLine(input.lineId, {
    product_id: created.id,
    raw_product_name: input.name,
    unit: input.unit,
    qty_received: qtyReceivedConv,
    qty_expected:
      line.qty_expected === null ? null : convertQty(Number(line.qty_expected), lineUnit, input.unit),
    line_status: 'matched',
    open_reason: null,
  });
  await touchReceipt(receipt.id);
  // La chiave nasce dalla descrizione del documento, non dal nome scelto per il prodotto.
  await rememberItemLink(receipt, line, created.id, (line as { document_key?: string | null }).document_key ?? null);
}

// ---------------------------------------------------------------------------
// Completamento / annullamento
// ---------------------------------------------------------------------------

async function checkManualDdt(detail: ReceiptDetail) {
  if (!needsManualDdtCheck(detail)) return;
  const advice = manualDdtAdvice(await loadPractice(detail.id), businessToday());
  if (advice?.kind === 'practice') throw new BusinessRuleError(advice.message);
}

/** Contabilizza il ricevimento (RPC transazionale). Ritorna lo stato finale. */
export async function completeReceipt(id: string, review?: string, newReceipt = false): Promise<ReceiptStatus> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const detail = await repo.getReceiptDetail(id);
  await checkManualDdt(detail);
  const toPost = detail.lines.filter((l) => l.qtyReceived > l.qtyPosted);
  if (toPost.length === 0) {
    throw new BusinessRuleError('Nessuna quantità ricevuta da contabilizzare.');
  }
  const unmatched = toPost.filter((l) => !l.productId);
  if (unmatched.length > 0) {
    throw new BusinessRuleError(
      `${unmatched.length} rig${unmatched.length === 1 ? 'a' : 'he'} senza prodotto associato (${unmatched
        .map((l) => l.rawProductName)
        .slice(0, 3)
        .join(', ')}…): risolvi il matching prima di completare.`,
    );
  }

  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = review
    ? await supabase.rpc('complete_distinct_receipt', { p_receipt_id: id, p_review: review, p_new: newReceipt })
    : await supabase.rpc('complete_purchase_receipt', { p_receipt_id: id });
  checkRepeatError(error);
  if (error) throw mapSupabaseError(error);
  // 091: il ricevuto dell'ordine è cambiato. I DDT e le fatture che aspettavano
  // la merce si riconfrontano da soli; il carico è già scritto e non dipende da questo.
  if (receipt.purchase_order_id) await refreshOrderComparisons(receipt.purchase_order_id).catch(() => 0);
  return data as ReceiptStatus;
}

/** 126. Le quantità della bozza e i movimenti cambiano nella stessa transazione. */
async function postInFull(target: { p_order_id: string } | { p_receipt_id: string }, orderId: string | null, review?: string): Promise<ReceiptStatus> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('receive_in_full', {
    ...target, ...(review ? { p_review: review } : {}),
  });
  checkRepeatError(error);
  if (error) throw mapSupabaseError(error);
  if (orderId) await refreshOrderComparisons(orderId).catch(() => 0);
  return data as ReceiptStatus;
}

export async function receiveAllAndComplete(id: string, review?: string): Promise<ReceiptStatus> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);
  if (receipt.mode === 'bakery' && receipt.source_document_id && !receipt.purchase_order_id) {
    await checkManualDdt(await repo.getReceiptDetail(id));
  }
  return postInFull({ p_receipt_id: id }, receipt.purchase_order_id, review);
}

/** Il database apre o riprende la sessione e verifica il residuo sotto lock. */
export async function receiveOrderInFull(orderId: string, review?: string): Promise<ReceiptStatus> {
  await requireOrgId();
  return postInFull({ p_order_id: orderId }, orderId, review);
}

/**
 * P1-B — pulizia liste: i draft VUOTI (zero righe) più vecchi di 7 giorni
 * vengono archiviati (status 'cancelled': nessun ledger toccato, sono gusci).
 * Best-effort e idempotente: l'indice ricevimenti la avvia INSIEME alle sue letture (non prima).
 * Recuperabile: ciò che non riesce ora si riprova alla prossima apertura dell'elenco.
 * Dalla 096 è una sola scrittura nel DB che ricontrolla al momento della modifica che ogni bozza
 * sia ancora un guscio (righe comprese). Senza la 096 (deploy dell'app prima della migration):
 * percorso precedente, ma in una scrittura per blocco invece che una bozza alla volta.
 */
export async function archiveStaleDraftReceipts(maxAgeDays = 7): Promise<number> {
  const orgId = await requireOrgId();
  const archivedInDb = await repo.rpcArchiveStaleDraftReceipts(maxAgeDays);
  if (archivedInDb !== null) return archivedInDb;

  const drafts = await repo.listReceipts(orgId, { status: ['draft'] });
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 3600_000);
  // V2: una bozza con il DDT acquisito (foto/PDF) non è un guscio, anche senza righe.
  const stale = drafts.filter(
    (r) => r.linesCount === 0 && !r.sourceDocumentId && new Date(r.createdAt).getTime() < cutoff.getTime(),
  );
  // A blocchi di 100 id: un elenco `in.(…)` troppo lungo supera il limite dell'URL (414).
  const ids = stale.map((r) => r.id);
  const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, k) => ids.slice(k * 100, k * 100 + 100));
  const archived = await Promise.all(chunks.map((chunk) => repo.archiveDraftShells(orgId, chunk, cutoff.toISOString())));
  return archived.flat().length;
}

export async function cancelReceipt(id: string): Promise<void> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');

  if (receipt.status === 'completed' || receipt.status === 'cancelled') {
    throw new BusinessRuleError(`Il ricevimento è già ${receipt.status}.`);
  }
  const detail = await repo.getReceiptDetail(id);
  if (detail.lines.some((l) => l.qtyPosted > 0)) {
    throw new BusinessRuleError(
      'Sono già stati registrati carichi a magazzino: il ricevimento non può essere annullato. Usa una rettifica.',
    );
  }
  await repo.patchReceipt(id, { status: 'cancelled' });
}

// ---------------------------------------------------------------------------
// Supporto wizard
// ---------------------------------------------------------------------------

export interface ReceivableOrder {
  id: string;
  marketplaceOrderId?: string | null;
  supplierId: string | null;
  supplierName: string;
  orderDate: string;
  status: string;
  linesCount: number;
}

/** Ordini collegabili a un ricevimento (inviati/confermati, non ricevuti). */
export async function listReceivableOrders(): Promise<ReceivableOrder[]> {
  const orgId = await requireOrgId();
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((from, to) => db.from('purchase_orders')
    .select('id, supplier_id, marketplace_order_id, order_date, status, suppliers(name), order_line_items(count)')
    .eq('organization_id', orgId).in('status', ['sent', 'confirmed', 'partial'])
    .order('order_date', { ascending: false }).order('id').range(from, to));
  if (error) throw new BusinessRuleError(error.message);
  return data.map(o => ({
    id: o.id, supplierId: o.supplier_id, marketplaceOrderId: o.marketplace_order_id,
    supplierName: o.suppliers?.name ?? '—', orderDate: o.order_date, status: o.status,
    linesCount: o.order_line_items[0]?.count ?? 0,
  }));
}

export interface SupplierOption {
  id: string;
  name: string;
  type: 'bakeryos_connected' | 'external_supplier';
}

export async function listSupplierOptions(): Promise<SupplierOption[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('suppliers')
    .select('id, name, supplier_org_id')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .order('name');
  if (error) throw mapSupabaseError(error);
  const active = new Set<string>();
  if (data?.some(s => s.supplier_org_id)) {
    const linked = await (await createClient<GeneratedDatabase>()).from('supplier_customer_connections')
      .select('supplier_org_id').eq('customer_org_id', orgId).eq('status', 'active');
    if (linked.error) throw mapSupabaseError(linked.error);
    for (const c of linked.data) active.add(c.supplier_org_id);
  }
  return (data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    type: s.supplier_org_id && active.has(s.supplier_org_id) ? 'bakeryos_connected' : 'external_supplier',
  }));
}

/** Catalogo per la selezione manuale prodotto in UI. */
export async function listCatalogForPicker(): Promise<CatalogProductRef[]> {
  const orgId = await requireOrgId();
  return repo.listCatalogRefs(orgId);
}

// Garantisce che requireSession resti l'unico punto di verità per i ruoli
// quando in futuro serviranno gate più fini (es. rettifiche solo owner).
export { requireSession };
