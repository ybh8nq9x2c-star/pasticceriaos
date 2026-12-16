// =============================================================================
// modules/sales/service.ts
// Orchestrazione vendite. DOMINIO (050): la vendita registra l'evento e scala i
// PRODOTTI FINITI (righe risolte su ricetta). NIENTE esplosione BOM, niente
// consumo materie prime: quello avviene al completamento produzione.
//   ingestSale: payload grezzo → adapter → CanonicalSale → risoluzione prodotto
//   → payload RPC → ingest_sale (atomico + idempotente, scala i finiti).
// =============================================================================

import { AuthError, BusinessRuleError } from '@/lib/errors';
import type { Json } from '@/lib/database.types';
import { requireSession } from '@/modules/identity/service';
import { getAdapter } from './adapters';
import { linkSaleLinesSchema, reverseSaleSchema, pickupSaleSchema, type PickupSale } from './schemas';
import { actorLabel } from '@/lib/passage-receipt';
import { aggregateSaleStatus, type CanonicalSale, type IngestSummary, type SaleLineStatus } from './types';
import * as repo from './repository';

async function requireWriter() {
  const session = await requireSession();
  if (session.role === 'viewer') {
    throw new AuthError('Non hai i permessi per registrare vendite.');
  }
  return session;
}

/**
 * Ingestione di una vendita da una sorgente registrata (default 'manual').
 * Tutta la deduzione avviene QUI, al momento della vendita — non in produzione.
 */
export async function ingestSale(source: string, raw: unknown): Promise<IngestSummary> {
  const session = await requireWriter();
  const adapter = getAdapter(source);
  const sale = adapter.toCanonical(raw);
  return ingestCanonicalSale(session.organizationId, sale);
}

/** L'adapter e il calcolo delle righe restano gli stessi. Il saldo è un consenso esplicito. */
export async function sellPickup(raw: unknown, details: unknown) {
  const session = await requireWriter();
  const pickup = pickupSaleSchema.parse(details);
  const sale = getAdapter('manual').toCanonical(raw);
  // Le voci personalizzate senza ricetta restano da collegare. Non applicare gli alias
  // della cassa a un articolo che l'operatore ha lasciato senza collegamento.
  const resolved = new Map(sale.lines.map((line, index) => [index, line.recipeId ?? null]));
  return ingestCanonicalSale(session.organizationId, sale, { pickup, resolved });
}

/**
 * Cuore dell'orchestrazione. `opts.client` inietta un client DB (il bordo POS usa
 * service-role, senza sessione); `opts.system` instrada sulla RPC org-esplicita
 * `ingest_sale_system`. Default = percorso di sessione (RLS, ingest_sale).
 */
export async function ingestCanonicalSale(
  orgId: string,
  sale: CanonicalSale,
  opts?: { client?: repo.SalesDb; system?: boolean; nameFallback?: boolean; pickup?: PickupSale; resolved?: ReadonlyMap<number, string | null> },
): Promise<IngestSummary> {
  // 1) Risolvi ogni riga in una ricetta (mapping esplicito → tabella → nome).
  const resolved = opts?.resolved ?? await repo.resolveRecipeIds(
    orgId,
    sale.source,
    sale.lines.map((l) => ({ externalProductRef: l.externalProductRef, productName: l.productName, recipeId: l.recipeId })),
    opts?.client,
    { nameFallback: opts?.nameFallback },
  );

  // 2) Stato riga: risolta → 'deducted' (la RPC scala i PRODOTTI FINITI per
  //    quella quantità); non risolta → 'unlinked' (registrata, nessuno scarico).
  //    Niente BOM: le materie prime le consuma la produzione, non la vendita.
  const lines = sale.lines.map((line, i) => {
    const recipeId = resolved.get(i) ?? null;
    const status: SaleLineStatus = recipeId ? 'deducted' : 'unlinked';
    return {
      line,
      recipeId,
      status,
      exception: recipeId ? null : 'Prodotto non collegato a una ricetta.',
    };
  });
  const saleStatus = aggregateSaleStatus(lines.map((l) => l.status));

  // 3) Payload per la RPC atomica (snake_case lato DB).
  const payload = {
    external_sale_id: sale.externalSaleId,
    external_store_id: sale.externalStoreId ?? '',
    source: sale.source,
    sold_at: sale.soldAt,
    status: saleStatus,
    total_amount: sale.totalAmount ?? null,
    customer_id: sale.customerId ?? null,
    notes: sale.notes ?? null,
    lines: lines.map((l, i) => ({
      external_line_id: l.line.externalLineId ?? null,
      external_product_ref: l.line.externalProductRef,
      product_name_snapshot: l.line.productName,
      recipe_id: l.recipeId,
      quantity: l.line.quantity,
      unit_price: l.line.unitPrice ?? null,
      // 107: aliquota della sorgente (se c'è) e importo di riga IVA inclusa.
      vat_rate: l.line.vatRate ?? null,
      vat_source: l.line.vatRate !== null && l.line.vatRate !== undefined ? (sale.source.startsWith('pos:') ? 'pos' : 'manual') : null,
      line_amount: l.line.lineAmount !== undefined ? l.line.lineAmount
        : l.line.unitPrice === null || l.line.unitPrice === undefined ? null : Math.round(l.line.quantity * l.line.unitPrice * 100) / 100,
      status: l.status,
      exception: l.exception,
      sort_order: i,
    })),
  };

  // 4) Scrittura atomica + idempotente (ON CONFLICT impedisce doppia deduzione).
  const effect = opts?.pickup
    ? await repo.registerPickupSale({ ...payload, previous_sales: opts.pickup.previousSales } as unknown as Json, opts.pickup)
    : await repo.ingestWithEffect(payload as unknown as Json, opts?.client, opts?.system ? orgId : undefined);
  return {
    saleId: effect.id,
    status: effect.linked === effect.total ? 'processed' : effect.linked ? 'partially_linked' : 'unlinked',
    linesTotal: effect.total,
    linesDeducted: effect.linked,
    linesNeedingAttention: effect.total - effect.linked,
    linesAbsorbedByCount: effect.absorbed,
    movementsCreated: effect.linked - effect.absorbed,
  };
}

/** Storno vendita: la RPC inserisce i movimenti inversi (storia immutata). */
export async function reverseSale(raw: unknown): Promise<{ saleId: string }> {
  await requireWriter();
  const { saleId } = reverseSaleSchema.parse(raw);
  await repo.reverseSaleRpc(saleId);
  return { saleId };
}

// ── Percorso di SISTEMA (bordo POS: webhook, nessuna sessione) ────────────────
// Stesso motore (risoluzione ricetta + RPC idempotente sui FINITI), ma org esplicita
// e client service-role iniettato. Gli invarianti restano qui.

export async function ingestSaleAsSystem(
  orgId: string,
  sale: CanonicalSale,
  client: repo.SalesDb,
): Promise<IngestSummary> {
  // nameFallback FALSE: per il POS il collegamento prodotto→ricetta è SOLO via
  // product_mappings esplicito (niente auto-link per nome ricetta).
  return ingestCanonicalSale(orgId, sale, { client, system: true, nameFallback: false });
}

export async function reverseSaleAsSystem(orgId: string, saleId: string, client: repo.SalesDb): Promise<void> {
  await repo.reverseSaleSystemRpc(orgId, saleId, client);
}

export async function findSaleIdForExternal(
  orgId: string,
  source: string,
  externalSaleId: string,
  client: repo.SalesDb,
  externalStoreId = '',
): Promise<string | null> {
  return repo.findSaleIdByExternal(orgId, source, externalSaleId, client, externalStoreId);
}

/**
 * Ricollega righe unlinked di una vendita ESISTENTE dopo la correzione del
 * mapping (replay dall'inbox POS): RPC atomica, deduzione finiti solo per le
 * righe appena risolte, stato vendita ricalcolato. Idempotente per riga.
 */
export async function relinkSaleLines(saleId: string, lines: repo.RelinkLine[]): Promise<number> {
  await requireWriter();
  if (lines.length === 0) return 0;
  return repo.relinkSaleLinesRpc(saleId, lines);
}

// ── Letture per la UI ─────────────────────────────────────────────────────────

export async function listSales() {
  const session = await requireSession();
  return repo.listRecentSales(session.organizationId);
}

export async function getSaleLines(saleId: string) {
  const session = await requireSession();
  return repo.listSaleLines(session.organizationId, saleId);
}

export async function getSale(saleId: string) {
  const session = await requireSession();
  const sale = await repo.getSale(session.organizationId, saleId);
  return sale ? { ...sale, actor: actorLabel(sale.createdBy, session.userId) } : null;
}

/**
 * V5 (vecchio U4) — «Collega e aggiorna» dal dettaglio vendita: le righe ancora
 * non collegate prendono la ricetta scelta e scalano il banco per la LORO
 * quantità (pezzi venduti). Riusa la RPC esistente relink_sale_lines (050,
 * atomica, idempotente per riga): nessuna RPC nuova. La ricetta deve essere
 * attiva in questa org (la RPC non lo verifica: guard qui).
 */
export async function linkSaleLines(raw: unknown): Promise<{ linked: number; requested: number }> {
  const session = await requireWriter();
  const { saleId, links } = linkSaleLinesSchema.parse(raw);
  const [lines, recipes] = await Promise.all([
    repo.listSaleLines(session.organizationId, saleId),
    repo.listActiveRecipes(session.organizationId),
  ]);
  const recipeIds = new Set(recipes.map((r) => r.id));
  const byId = new Map(lines.map((l) => [l.id, l]));
  const payload: repo.RelinkLine[] = [];
  for (const link of links) {
    const line = byId.get(link.saleLineId);
    if (!line) throw new BusinessRuleError('Riga non trovata in questa vendita.');
    if (!recipeIds.has(link.recipeId)) throw new BusinessRuleError('Ricetta non trovata tra quelle attive.');
    if (line.status === 'deducted') continue; // già collegata: idempotente
    payload.push({ sale_line_id: line.id, recipe_id: link.recipeId, quantity: line.quantity });
  }
  if (payload.length === 0) return { linked: 0, requested: links.length };
  const linked = await repo.relinkSaleLinesRpc(saleId, payload);
  return { linked, requested: links.length };
}

export async function listUnlinkedProducts() {
  const session = await requireSession();
  return repo.listUnlinkedProducts(session.organizationId);
}

export async function listLinkableRecipes() {
  const session = await requireSession();
  return repo.listActiveRecipes(session.organizationId);
}
