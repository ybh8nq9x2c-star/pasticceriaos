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

import { requireOrgId, requireSession } from '@/modules/identity/service';
import { createClient } from '@/lib/supabase/server';
import { assertValidUpload, uploadCommercialDocument } from '@/lib/storage';
import { AuthError, BusinessRuleError, mapSupabaseError, NotFoundError } from '@/lib/errors';
import * as documentsRepo from '@/modules/documents/repository';
import { createIngredient } from '@/modules/catalog/service';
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
import { wholeLineQuantity } from './review';
import type { ReceiptDetail, ReceiptListItem, ReceiptMode } from './types';

const OPEN_STATUSES: ReceiptStatus[] = ['draft', 'expected', 'partial'];

async function requireUserId(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();
  return user.id;
}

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
): { lines: PreparedDdtLine[]; matched: number; source: ParsedDdt['lines'] } {
  let matched = 0;
  const lines = parsed.lines.map((l, i) => {
    const m = matchProduct(catalog, { sku: l.sku, name: l.rawName });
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

  // Il DDT viene SEMPRE conservato come documento collegato (tracciabilità).
  const storagePath = await tryArchive(file, orgId);

  const documentId = await documentsRepo.insertDocument(
    {
      organizationId: orgId,
      supplierId: input.supplierId || null,
      purchaseOrderId: null,
      marketplaceOrderId: null,
      documentType: 'delivery_note',
      documentNumber: parsed.header.ddtNumber,
      documentDate: parsed.header.ddtDate ?? new Date().toISOString().slice(0, 10),
      dueDate: null,
      totalAmount: null,
      notes: parsed.header.supplierName
        ? `Importato dal goods receipt engine — mittente dichiarato: ${parsed.header.supplierName}`
        : 'Importato dal goods receipt engine.',
      uploadedByOrgId: orgId,
      storagePath,
    },
    parsed.lines.map((l) => ({
      orderLineItemId: null,
      ingredientProductId: null,
      description: l.rawName,
      quantity: l.qty,
      unit: l.unit,
      unitPrice: null,
    })),
  );

  // Matching PRIMA di creare il receipt, così gli avvisi sulle unità finiscono nelle note.
  const catalog = await repo.listCatalogRefs(orgId);
  const prepared = prepareDdtLines(parsed, catalog);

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
    return { receiptId: r.receiptId, kind: 'pdf', archived: r.archived, linesRead: r.parsed.lines.length };
  }

  // Lettura PRIMA di aprire la bozza: un PDF illeggibile non lascia gusci.
  const parsed = type === 'application/pdf' ? parseDdtText(await extractPdfText(file)) : null;

  const receiptId = await createReceipt({
    mode: input.mode,
    supplierId: input.supplierId || '',
    purchaseOrderId: input.purchaseOrderId || '',
  });
  const receipt = await repo.getReceiptRow(receiptId);

  const storagePath = await tryArchive(file, orgId);
  let documentId: string | null = null;
  try {
    documentId = await documentsRepo.insertDocument(
      {
        organizationId: orgId,
        supplierId: receipt.supplier_id,
        purchaseOrderId: parsed ? receipt.purchase_order_id : null,
        marketplaceOrderId: null,
        documentType: 'delivery_note',
        documentNumber: parsed?.header.ddtNumber ?? receipt.ddt_number,
        documentDate: parsed?.header.ddtDate ?? receipt.ddt_date ?? new Date().toISOString().slice(0, 10),
        dueDate: null,
        totalAmount: null,
        notes: parsed ? 'DDT PDF caricato sul ricevimento dell\'ordine.' : 'Foto del DDT acquisita dal ricevimento (senza lettura automatica).',
        uploadedByOrgId: orgId,
        storagePath,
      },
      (parsed?.lines ?? []).map((l) => ({
        orderLineItemId: null,
        ingredientProductId: null,
        description: l.rawName,
        quantity: l.qty,
        unit: l.unit,
        unitPrice: null,
      })),
    );
  } catch (err) {
    console.error('[goods-receipts] registrazione documento fallita', err);
  }

  if (documentId && !receipt.source_document_id) {
    await repo.patchReceipt(receiptId, {
      source_document_id: documentId,
      ddt_number: receipt.ddt_number ?? parsed?.header.ddtNumber ?? null,
      ddt_date: receipt.ddt_date ?? parsed?.header.ddtDate ?? null,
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
  const prepared = prepareDdtLines(parsed, catalog);
  const detail = await repo.getReceiptDetail(receiptId);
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
    await repo.patchLine(u.lineId, { qty_received: u.qtyReceived, lot_number: u.lotNumber });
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

  const path = await uploadCommercialDocument(file, orgId, 'delivery_note');

  if (receipt.source_document_id) {
    const doc = await documentsRepo.getDocumentById(receipt.source_document_id);
    if (doc.storagePath) {
      throw new BusinessRuleError('Il documento di questo ricevimento è già archiviato.');
    }
    await documentsRepo.patchDocument(receipt.source_document_id, { storagePath: path });
  } else {
    const documentId = await documentsRepo.insertDocument(
      {
        organizationId: orgId,
        supplierId: receipt.supplier_id,
        purchaseOrderId: null,
        marketplaceOrderId: null,
        documentType: 'delivery_note',
        documentNumber: receipt.ddt_number,
        documentDate: receipt.ddt_date ?? new Date().toISOString().slice(0, 10),
        dueDate: null,
        totalAmount: null,
        notes: 'Allegato al ricevimento.',
        uploadedByOrgId: orgId,
        storagePath: path,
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
  const userId = await requireUserId();
  const input = scanSchema.parse(raw);

  const receipt = await repo.getReceiptRow(input.receiptId);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const code = normalizeBarcode(input.code) || input.code.trim();
  const catalog = await repo.listCatalogRefs(orgId);
  const match = matchProduct(catalog, { barcode: input.code, sku: input.code });
  const now = new Date().toISOString();
  const lot = (input.lotNumber ?? '').trim() || null;
  const expiry = input.expiryDate || null;

  // Tracciabilità GS1: riparsa il raw payload (server = unica fonte) e ricava le
  // colonne canoniche + raw + mappa AI completa. Nessun dato GS1 utile va perso.
  const gs1 = input.gs1Raw ? gs1ToLineFields(parseGs1(input.gs1Raw)) : null;
  const gs1Cols = gs1
    ? {
        gtin: gs1.gtin,
        sscc: gs1.sscc,
        case_quantity: gs1.caseQuantity,
        production_date: gs1.productionDate,
        gs1_raw: gs1.gs1Raw,
        gs1_ai: gs1.gs1Ai,
      }
    : {};

  const detail = await repo.getReceiptDetail(input.receiptId);

  if (match && match.confidence >= AUTO_MATCH_THRESHOLD) {
    const plan = planScan(detail.lines, match.product.id, lot);
    const base = { status: 'matched' as const, productName: match.product.name, suggestions: [], lotNumber: lot };

    if (plan.kind === 'increment' || plan.kind === 'attach_to_expected') {
      const existing = detail.lines.find((l) => l.id === plan.lineId)!;
      await repo.patchLine(existing.id, {
        qty_received: existing.qtyReceived + input.qty,
        // increment: stesso lotto già sulla riga; attach: la riga attesa prende QUESTO lotto.
        lot_number: plan.kind === 'attach_to_expected' ? lot : existing.lotNumber,
        // Scadenza solo dalla lettura corrente; se non c'è resta quella della riga.
        expiry_date: expiry ?? existing.expiryDate,
        scanned_by: userId,
        scanned_at: now,
        line_status: existing.lineStatus === 'pending' ? 'matched' : existing.lineStatus,
        // Riempi i dati GS1 solo se la scan ne porta (non azzerarli su re-scan).
        ...gs1Cols,
      });
      await rebalanceOrderLineGroup(input.receiptId, existing.orderLineItemId);
      await touchReceipt(input.receiptId, existing.id);
      return { ...base, lineId: existing.id, link: plan.kind };
    }

    const lineId = await repo.insertLine({
      receipt_id: input.receiptId,
      product_id: match.product.id,
      order_line_item_id: plan.kind === 'new_lot_same_line' ? plan.orderLineItemId : null,
      raw_product_name: match.product.name,
      sku: match.product.sku,
      barcode: code,
      qty_received: input.qty,
      unit:
        plan.kind === 'new_lot_same_line'
          ? detail.lines.find((l) => l.id === plan.parentLineId)?.unit ?? match.product.unit
          : match.product.unit,
      lot_number: lot,
      expiry_date: expiry,
      line_status: 'matched',
      sort_order: detail.lines.length,
      scanned_by: userId,
      scanned_at: now,
      ...gs1Cols,
    });
    if (plan.kind === 'new_lot_same_line') {
      await rebalanceOrderLineGroup(input.receiptId, plan.orderLineItemId);
    }
    await touchReceipt(input.receiptId, lineId);
    return { ...base, lineId, link: plan.kind };
  }

  // Codice non riconosciuto: riga pending con il codice, scelta manuale in UI.
  const lineId = await repo.insertLine({
    receipt_id: input.receiptId,
    raw_product_name: `Codice ${code}`,
    barcode: code,
    qty_received: input.qty,
    unit: 'pz',
    lot_number: lot,
    expiry_date: expiry,
    line_status: 'pending',
    sort_order: detail.lines.length,
    scanned_by: userId,
    scanned_at: now,
    ...gs1Cols,
  });
  await touchReceipt(input.receiptId, lineId);
  return {
    status: 'unmatched',
    lineId,
    productName: null,
    suggestions: suggestProducts(catalog, code, 5),
    link: 'new_line',
    lotNumber: lot,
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
  await repo.patchLine(line.id, { qty_received: qty });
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
  const toFill = detail.lines.filter(
    (l) => l.productId && l.qtyExpected !== null && l.qtyReceived < (l.qtyExpected ?? 0),
  );
  for (const l of toFill) {
    await repo.patchLine(l.id, { qty_received: l.qtyExpected ?? 0 });
  }
  await touchReceipt(id);
  return toFill.length;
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

export async function updateLine(raw: unknown): Promise<void> {
  const orgId = await requireOrgId();
  const userId = await requireUserId();
  const input = updateLineSchema.parse(raw);

  const line = await repo.getLineById(input.lineId);
  const receipt = await repo.getReceiptRow(line.receipt_id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  if (input.qtyReceived !== undefined && input.qtyReceived < Number(line.qty_posted)) {
    throw new BusinessRuleError(
      `Quantità già contabilizzata a magazzino: ${line.qty_posted}. Per correggere al ribasso usa una rettifica di magazzino.`,
    );
  }

  await repo.patchLine(input.lineId, {
    qty_received: input.qtyReceived,
    lot_number: input.lotNumber === undefined ? undefined : input.lotNumber || null,
    expiry_date: input.expiryDate === undefined ? undefined : input.expiryDate || null,
    discrepancy_reason:
      input.discrepancyReason === undefined ? undefined : input.discrepancyReason || null,
    line_status: input.discrepancyReason ? 'discrepancy' : undefined,
    scanned_by: input.viaScan ? userId : undefined,
    scanned_at: input.viaScan ? new Date().toISOString() : undefined,
  });
  if (input.qtyReceived !== undefined) {
    await rebalanceOrderLineGroup(receipt.id, line.order_line_item_id ?? null);
  }
  await touchReceipt(receipt.id, input.lineId);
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
  const lineUnit = line.unit as UnitOfMeasure;
  const factor = unitConversionFactor(lineUnit, product.unit);
  if (factor === null) {
    throw new BusinessRuleError(
      `Unità incompatibili: la riga è in ${lineUnit}, il prodotto "${product.name}" è in ${product.unit}. ` +
      `Azzera la quantità di questa riga e aggiungine una manuale in ${product.unit}, oppure scegli un altro prodotto.`,
    );
  }

  await repo.patchLine(input.lineId, {
    product_id: product.id,
    unit: product.unit,
    qty_received: convertQty(Number(line.qty_received), lineUnit, product.unit) ?? Number(line.qty_received),
    qty_expected:
      line.qty_expected === null ? null : convertQty(Number(line.qty_expected), lineUnit, product.unit),
    line_status: 'matched',
  });
  await touchReceipt(receipt.id, input.lineId);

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
  const qtyReceivedConv = convertQty(Number(line.qty_received), lineUnit, input.unit);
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
  });
  await touchReceipt(receipt.id);
}

// ---------------------------------------------------------------------------
// Completamento / annullamento
// ---------------------------------------------------------------------------

/** Contabilizza il ricevimento (RPC transazionale). Ritorna lo stato finale. */
export async function completeReceipt(id: string): Promise<ReceiptStatus> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const detail = await repo.getReceiptDetail(id);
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

  const supabase = await createClient<Database>();
  const { data, error } = await supabase.rpc('complete_purchase_receipt', { p_receipt_id: id });
  if (error) throw mapSupabaseError(error);
  return data as ReceiptStatus;
}

/**
 * "Ricevuto tutto" in un tap (caso standard "il fornitore ha consegnato tutto"):
 * imposta qty_received = qty_expected su ogni riga MATCHATA non ancora piena, poi
 * completa riusando completeReceipt (stessi movimenti/idempotenza). Le righe non
 * associate a un prodotto restano fuori → il ricevimento resta 'partial' (nessun
 * blocco). Evita all'utente di compilare a mano ogni riga quando è tutto arrivato.
 */
export async function receiveAllAndComplete(id: string): Promise<ReceiptStatus> {
  const orgId = await requireOrgId();
  const receipt = await repo.getReceiptRow(id);
  if (receipt.organization_id !== orgId) throw new NotFoundError('Ricevimento');
  assertOpen(receipt.status);

  const detail = await repo.getReceiptDetail(id);
  const toFill = detail.lines.filter(
    (l) => l.productId && l.qtyExpected !== null && l.qtyReceived < (l.qtyExpected ?? 0),
  );
  for (const l of toFill) {
    await repo.patchLine(l.id, { qty_received: l.qtyExpected ?? 0, line_status: 'received' });
  }
  return completeReceipt(id);
}

/**
 * SPRINT 1 MOBILE — "Ricevuto" in un tap dalla lista ordini: ricezione TOTALE
 * (o del residuo, su ordini parziali) componendo ESCLUSIVAMENTE l'engine
 * esistente: createReceipt prefillato dall'ordine → receiveAllAndComplete →
 * RPC complete_purchase_receipt. Nessun nuovo write-path di stock; se esiste
 * già un ricevimento aperto collegato all'ordine viene riusato (niente doppioni).
 */
export async function receiveOrderInFull(orderId: string): Promise<ReceiptStatus> {
  await requireOrgId();
  // 061: la RPC restituisce la sessione aperta esistente o ne crea una (atomico).
  const receiptId = await createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: orderId });
  return receiveAllAndComplete(receiptId);
}

/**
 * P1-B — pulizia liste: i draft VUOTI (zero righe) più vecchi di 7 giorni
 * vengono archiviati (status 'cancelled': nessun ledger toccato, sono gusci).
 * Best-effort e idempotente: la chiama l'indice ricevimenti al caricamento.
 */
export async function archiveStaleDraftReceipts(maxAgeDays = 7): Promise<number> {
  const orgId = await requireOrgId();
  const drafts = await repo.listReceipts(orgId, { status: ['draft'] });
  const cutoff = Date.now() - maxAgeDays * 24 * 3600_000;
  // V2: una bozza con il DDT acquisito (foto/PDF) non è un guscio, anche senza righe.
  const stale = drafts.filter(
    (r) => r.linesCount === 0 && !r.sourceDocumentId && new Date(r.createdAt).getTime() < cutoff,
  );
  for (const r of stale) {
    await repo.patchReceipt(r.id, { status: 'cancelled' });
  }
  return stale.length;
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
  supplierId: string | null;
  supplierName: string;
  orderDate: string;
  status: string;
  linesCount: number;
}

/** Ordini collegabili a un ricevimento (inviati/confermati, non ricevuti). */
export async function listReceivableOrders(): Promise<ReceivableOrder[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('purchase_orders')
    .select('id, supplier_id, order_date, status, suppliers(name)')
    .eq('organization_id', orgId)
    .in('status', ['sent', 'confirmed', 'partial'])
    .order('order_date', { ascending: false })
    .limit(50)
    .returns<{
      id: string;
      supplier_id: string | null;
      order_date: string;
      status: string;
      suppliers: { name: string } | null;
    }[]>();
  if (error) throw mapSupabaseError(error);

  const ids = (data ?? []).map((o) => o.id);
  const counts = new Map<string, number>();
  if (ids.length > 0) {
    const { data: lines, error: linesErr } = await supabase
      .from('order_line_items')
      .select('purchase_order_id')
      .in('purchase_order_id', ids);
    if (linesErr) throw mapSupabaseError(linesErr);
    for (const l of lines ?? []) {
      counts.set(l.purchase_order_id, (counts.get(l.purchase_order_id) ?? 0) + 1);
    }
  }

  return (data ?? []).map((o) => ({
    id: o.id,
    supplierId: o.supplier_id,
    supplierName: o.suppliers?.name ?? '—',
    orderDate: o.order_date,
    status: o.status,
    linesCount: counts.get(o.id) ?? 0,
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
  return (data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    type: s.supplier_org_id ? 'bakeryos_connected' : 'external_supplier',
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
