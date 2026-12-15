// =============================================================================
// app/(main)/documents/page.tsx
// Documenti commerciali (DDT, fatture, conferme) — vista «Documenti» dell'area
// Magazzino. Ogni documento ancora da guardare dice PERCHÉ (modules/documents/
// cause.ts) e porta al suo ordine. Filtri e ricerca stanno nell'indirizzo e
// vengono ricordati per vista (lib/warehouse-views.ts).
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { listDocumentsPage } from '@/modules/documents/service';
import { DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { documentCause } from '@/modules/documents/cause';
import { DocumentFactTag } from '@/components/documents/DocumentFactTag';
import { DocumentsOnReturn } from '@/components/documents/DocumentsOnReturn';
import { DocumentAmount } from '@/components/documents/DocumentAmounts';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import { formatCurrency } from '@/lib/utils';
import { PageHeader } from '@/components/ui/PageHeader';
import type { DocumentStatus, DocumentType } from '@/lib/database.types';
import { FACT_LABELS } from '@/lib/fact-state';

export const metadata: Metadata = { title: 'Documenti · Magazzino' };

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' });
}

function supplierLabel(doc: { supplierName: string | null; supplierNameRead: string | null }) {
  return doc.supplierName ?? (doc.supplierNameRead ? `${doc.supplierNameRead} · da collegare` : '—');
}

const STATUSES: readonly DocumentStatus[] = ['received', 'anomaly', 'matched', 'archived'];
const TYPES: readonly DocumentType[] = ['delivery_note', 'invoice', 'order_confirmation', 'credit_note'];
export default async function DocumentsPage(
  props: {
    searchParams: Promise<{ stato?: string; tipo?: string; q?: string; pagina?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const filter = STATUSES.find((s) => s === searchParams.stato);
  const type = TYPES.find((t) => t === searchParams.tipo);
  const q = (searchParams.q ?? '').trim().slice(0, 80);
  // Filtri, ricerca, pagina e conteggi nel DB (prima: tutto l'archivio letto e filtrato qui,
  // con il troncamento silenzioso a 1000 righe e il 414 oltre ~200 documenti).
  const { items: filtered, total, counts: allCounts, page, pageSize, supplierSearchTooBroad } = await listDocumentsPage({
    status: filter ?? null, type: type ?? null, q, page: searchParams.pagina ?? 1,
  });
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const counts = {
    da_verificare: allCounts.received,
    anomalie: allCounts.anomaly,
  };
  const hrefWith = (next: { stato?: string | null; tipo?: string | null; pagina?: number }) => {
    const p = new URLSearchParams();
    const stato = next.stato === undefined ? filter : next.stato;
    const tipo = next.tipo === undefined ? type : next.tipo;
    if (stato) p.set('stato', stato);
    if (tipo) p.set('tipo', tipo);
    if (q) p.set('q', q);
    if (next.pagina && next.pagina > 1) p.set('pagina', String(next.pagina));
    const s = p.toString();
    return s ? `/documents?${s}` : '/documents';
  };
  const chip = (active: boolean) => `px-3 min-h-[44px] inline-flex items-center rounded-full text-xs font-semibold border transition-colors ${
    active ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]' : 'bg-surface-2 text-ink-muted border-border hover:text-ink'}`;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <DocumentsOnReturn />
      <PageHeader
        title="Documenti"
        subtitle="DDT, fatture e conferme ordine: ordinato, ricevuto e documentato a confronto"
        action={
<div className="flex flex-wrap gap-2">
            <Link
              href="/documents/importa"
              data-testid="documents-import-einvoice"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg border border-border bg-surface-2 text-sm font-semibold text-ink hover:bg-surface-3 transition-colors"
            >
              Importa fattura XML
            </Link>
                      <Link
              href="/documents/new"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              + Registra documento
            </Link>
          </div>
        }
      />
      <WarehouseTabs
        active="documenti"
        query={filtersQuery('documenti', searchParams)}
        attention={{ documenti: counts.da_verificare + counts.anomalie }}
      />

      {/* Ricerca e filtri: tutti nell'indirizzo (GET), funzionano senza JavaScript. */}
      <form method="get" className="flex flex-wrap items-end gap-2" data-testid="documents-search" role="search">
        {filter && <input type="hidden" name="stato" value={filter} />}
        <label className="flex-1 min-w-[12rem] text-xs font-semibold text-ink-muted">
          Cerca per numero o fornitore
          <input
            type="search" name="q" defaultValue={q} maxLength={80} placeholder="Es. FT-2026-0031 o Molino"
            className="mt-1 block h-11 w-full rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink"
          />
        </label>
        <label className="text-xs font-semibold text-ink-muted">
          Tipo
          <select name="tipo" defaultValue={type ?? ''} className="mt-1 block h-11 rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink">
            <option value="">Tutti</option>
            {TYPES.map((t) => <option key={t} value={t}>{DOCUMENT_TYPE_LABELS[t]}</option>)}
          </select>
        </label>
        <button type="submit" className="inline-flex items-center justify-center h-11 rounded-lg border border-border bg-surface-2 px-4 text-sm font-semibold text-ink hover:bg-surface-offset">Cerca</button>
        {(q || type) && (
          <Link href={filter ? `/documents?stato=${filter}` : '/documents'} className="h-11 inline-flex items-center rounded-lg border border-border px-3 text-sm font-semibold text-ink hover:bg-surface-offset">
            Azzera
          </Link>
        )}
      </form>

      {supplierSearchTooBroad && (
        <p role="status" className="text-sm text-ink-muted" data-testid="documents-search-broad">
          La ricerca «{q}» è troppo ampia per verificare tutti i fornitori. Scrivi qualche lettera in più o cerca il numero del documento.
        </p>
      )}

      <nav aria-label="Filtra per stato" className="flex flex-wrap gap-2" data-testid="documents-status-filter">
        {[
          { key: null, label: `Attivi (${allCounts.active})` },
          // V1: stesse etichette di scorte e ricevimento (lib/fact-state.ts).
          { key: 'received', label: `${FACT_LABELS.to_verify} · da confrontare (${counts.da_verificare})` },
          { key: 'anomaly', label: `${FACT_LABELS.to_verify} · differenze (${counts.anomalie})` },
          { key: 'matched', label: 'Registrati' },
          { key: 'archived', label: 'Archiviati' },
        ].map((f) => (
          <Link
            key={f.key ?? 'all'}
            href={hrefWith({ stato: f.key })}
            aria-current={(filter ?? null) === f.key ? 'page' : undefined}
            className={chip((filter ?? null) === f.key)}
          >
            {f.label}
          </Link>
        ))}
      </nav>

      {filter === 'archived' && (!type || type === 'delivery_note') && (
        <p className="text-sm text-ink-muted">
          Hai scelto «Merce arrivata» su Telegram? Trovi i nuovi DDT tra gli attivi.{' '}
          <Link className="font-semibold text-primary link" href={hrefWith({ stato: null, tipo: 'delivery_note' })}>
            Cerca nei DDT attivi →
          </Link>
        </p>
      )}

      {filtered.length === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border p-10 text-center" data-testid="documents-empty">
          <p className="text-lg font-bold text-ink">{allCounts.all === 0 ? 'Nessun documento' : 'Nessun documento con questi filtri'}</p>
          <p className="text-sm text-ink-muted mt-1 max-w-md mx-auto">
            {allCounts.all === 0
              ? 'Registra DDT e fatture dei fornitori: il sistema li confronta con gli ordini e con ciò che è stato ricevuto, e segnala le differenze di quantità e prezzo.'
              : 'Cambia la ricerca o lo stato per vedere gli altri documenti.'}
          </p>
          <Link href={allCounts.all === 0 ? '/documents/new' : '/documents'} className="inline-flex min-h-[44px] items-center mt-2 text-sm font-semibold text-primary link">
            {allCounts.all === 0 ? 'Registra il primo documento →' : 'Mostra tutti i documenti attivi →'}
          </Link>
        </div>
      ) : (
        <>
        {/* Mobile: card stack */}
        <div className="md:hidden space-y-3">
          {filtered.map((d) => {
            const cause = documentCause(d);
            return (
              <Link
                key={d.id}
                href={`/documents/${d.id}`}
                data-testid="document-card"
                className="block bg-surface-2 rounded-xl border border-border p-4 active:bg-surface-offset"
              >
                <div className="flex justify-between items-start gap-3 mb-1.5">
                  <span className="text-sm font-semibold text-ink">
                    {DOCUMENT_TYPE_LABELS[d.documentType]}
                    {d.documentNumber && <span className="font-mono font-normal text-ink-muted"> {d.documentNumber}</span>}
                  </span>
                  <DocumentFactTag status={d.documentStatus} openAnomalies={d.openAnomalies} size="sm" align="end" className="shrink-0" />
                </div>
                <p className="text-xs text-ink-muted">{supplierLabel(d)}{d.purchaseOrderId ? ' · collegato a un ordine' : ''}</p>
                {cause && <p className="mt-1.5 text-xs text-warning-strong" data-testid="document-cause">Perché: {cause}</p>}
                <div className="mt-2 flex flex-wrap justify-between items-center gap-2 text-xs">
                  <span className="font-mono text-ink-muted">{fmtDate(d.documentDate)}</span>
                  <span className="font-mono font-semibold text-ink">
                    {d.readingAmount ? <DocumentAmount amount={d.readingAmount} />
                      : d.totalAmount !== null ? `€${formatCurrency(d.totalAmount)}` : `${d.linesCount} righe`}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>

        {/* Desktop: tabella */}
        <div className="hidden md:block bg-surface-2 rounded-xl border border-border overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-bg border-b border-border">
              <tr>
                <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Documento</th>
                <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Fornitore</th>
                <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Data</th>
                <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Stato e causa</th>
                <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Totale</th>
                <th className="px-6 py-3"><span className="sr-only">Collegamenti</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {filtered.map((d) => {
                const cause = documentCause(d);
                return (
                  <tr key={d.id} className="hover:bg-surface-offset transition-colors" data-testid="document-row">
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-ink">{DOCUMENT_TYPE_LABELS[d.documentType]}</p>
                      <p className="text-xs text-ink-muted font-mono">{d.documentNumber ?? `${d.linesCount} righe`}</p>
                    </td>
                    <td className="px-6 py-3.5 text-ink">{supplierLabel(d)}</td>
                    <td className="px-6 py-3.5 text-xs font-mono text-ink-muted whitespace-nowrap">{fmtDate(d.documentDate)}</td>
                    <td className="px-6 py-3.5 max-w-xs">
                      <DocumentFactTag status={d.documentStatus} openAnomalies={d.openAnomalies} />
                      {cause && <p className="mt-1 text-xs text-ink-muted" data-testid="document-cause">{cause}</p>}
                    </td>
                    <td className="px-6 py-3.5 text-right font-mono tnum font-medium text-ink">
                      {d.readingAmount ? <DocumentAmount amount={d.readingAmount} />
                        : d.totalAmount !== null ? `€${formatCurrency(d.totalAmount)}` : '—'}
                    </td>
                    <td className="px-6 py-3.5 text-right whitespace-nowrap">
                      {d.purchaseOrderId && (
                        <Link href={`/orders/${d.purchaseOrderId}`} className="mr-3 text-xs font-semibold text-primary link" data-testid="document-order-link">
                          Ordine
                        </Link>
                      )}
                      <Link href={`/documents/${d.id}`} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">
                        Apri →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <nav aria-label="Pagine dei documenti" className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="documents-pages">
          <p className="text-ink-muted">
            {total === filtered.length
              ? `${total} document${total === 1 ? 'o' : 'i'}`
              : `Documenti ${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + filtered.length} di ${total}`}
          </p>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              {page > 1 && <Link href={hrefWith({ pagina: page - 1 })} rel="prev" className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 font-semibold text-ink hover:bg-surface-offset">← Precedenti</Link>}
              <span className="text-ink-muted">Pagina {page} di {pages}</span>
              {page < pages && <Link href={hrefWith({ pagina: page + 1 })} rel="next" className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 font-semibold text-ink hover:bg-surface-offset">Successivi →</Link>}
            </div>
          )}
        </nav>
        </>
      )}
    </div>
  );
}
