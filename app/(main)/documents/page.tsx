import type { Metadata } from 'next';
import Link from 'next/link';
import { FilePlus2, FileUp, Files, X } from 'lucide-react';
import { DocumentList } from '@/components/documents/DocumentList';
import { DocumentSearch } from '@/components/documents/DocumentSearch';
import { DocumentsOnReturn } from '@/components/documents/DocumentsOnReturn';
import { ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LinkPending } from '@/components/ui/LinkPending';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { documentDetailHref, documentFilters, documentsHref } from '@/lib/documents-links';
import { settleSources, sectionSource } from '@/lib/source-status';
import { filtersQuery } from '@/lib/warehouse-views';
import { listDocumentsPage } from '@/modules/documents/service';
import { requireSession } from '@/modules/identity/service';

export const metadata: Metadata = { title: 'Documenti · Magazzino' };

const views = [
  { key: null, label: 'Attivi' },
  { key: 'received', label: 'Da confrontare' },
  { key: 'anomaly', label: 'Differenze' },
  { key: 'matched', label: 'Registrati' },
  { key: 'archived', label: 'Archiviati' },
] as const;

export default async function DocumentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = documentFilters(params);
  const { status, type, q } = filters;
  const [{ role }, { values, reads }] = await Promise.all([
    requireSession(),
    settleSources({ docs: listDocumentsPage(filters) }, { docs: 'documenti' }),
  ]);
  const result = values.docs;
  const canWrite = role !== 'viewer';
  const page = result?.page ?? filters.page;
  const back = documentsHref({ ...filters, page });
  const href = (next: Partial<typeof filters>) => documentsHref({ ...filters, page: 1, ...next });
  const source = sectionSource([reads.docs]);

  return (
    <div className="mx-auto w-full max-w-6xl px-3 py-4 sm:p-6 lg:p-8">
      <DocumentsOnReturn />
      <PageHeader title="Documenti" className="!mb-1" actions={canWrite && (
        <div className="flex flex-wrap gap-2">
          <ButtonLink className="relative min-h-11 grow px-3" prefetch={false}
            href={documentDetailHref('importa', back)} data-testid="documents-import-einvoice">
            <FileUp size={17} className="max-[359px]:hidden" aria-hidden />
            <span>Importa <span className="max-sm:sr-only">fattura </span>XML</span>
            <LinkPending />
          </ButtonLink>
          <ButtonLink className="relative min-h-11 grow px-3" href={documentDetailHref('new', back)} variant="primary">
            <FilePlus2 size={17} className="max-[359px]:hidden" aria-hidden />Registra documento<LinkPending />
          </ButtonLink>
        </div>
      )} />
      <WarehouseTabs active="documenti" query={filtersQuery('documenti', params)}
        attention={{ documenti: result?.attention }} />
      <DocumentSearch key={back} {...filters} />
      {!result ? (
        <SourceStamp className="mt-4 rounded-xl border border-border bg-surface-2 p-4" section="documenti" source={source} retryHref={back} />
      ) : (
        <>
          <nav aria-label="Filtra per stato" data-testid="documents-status-filter"
            className="mt-3 grid grid-cols-12 rounded-xl border border-border bg-surface-2 p-1 sm:grid-cols-5 sm:gap-1">
            {views.map(({ key, label }) => (
              <Link key={key ?? 'active'} prefetch={false} href={href({ status: key })}
                aria-current={status === key ? 'page' : undefined}
                className={`relative col-span-6 flex min-h-11 flex-row-reverse flex-wrap items-center justify-center gap-x-1.5 rounded-lg px-0.5 py-1 text-center text-xs font-semibold [overflow-wrap:anywhere] first:col-span-3 [&:nth-child(2)]:col-span-5 [&:nth-child(3)]:col-span-4 sm:!col-span-1 sm:text-sm ${status === key
                  ? 'bg-primary-light text-ink ring-1 ring-inset ring-border' : 'text-ink-muted hover:bg-surface-offset'}`}>
                {!result.supplierSearchTooBroad && <span className="tnum text-sm font-bold text-ink sm:text-base">{result.counts[key ?? 'active']}</span>}
                <span> {label}</span>
                <LinkPending />
              </Link>
            ))}
          </nav>
          {status === 'archived' && (!type || type === 'delivery_note') && (
            <p className="mt-2 text-sm text-ink-muted">
              I DDT delle consegne avviate da Telegram sono tra gli attivi.{' '}
              <Link prefetch={false} className="link relative inline-flex min-h-11 items-center font-semibold text-ink"
                href={href({ status: null, type: 'delivery_note' })}>Cerca nei DDT attivi →<LinkPending /></Link>
            </p>
          )}
          {result.supplierSearchTooBroad && (
            <p role="status" className="mt-3 rounded-lg bg-warning-light p-3 text-sm text-warning-strong" data-testid="documents-search-broad">
              La ricerca comprende troppi fornitori. I risultati possono essere parziali. Aggiungi lettere al nome o cerca il numero del documento.
            </p>
          )}
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 py-1 text-xs text-ink-muted">
            <span role="status" className="tnum [overflow-wrap:anywhere]">
              {!result.supplierSearchTooBroad && <>
                {result.total} {result.total === 1 ? 'documento' : 'documenti'}{q && ` per «${q}»`}
                {result.total > result.pageSize && ` · Pagina ${page} di ${Math.ceil(result.total / result.pageSize)}`}
              </>}
            </span>
            {(q || type) && (
              <Link prefetch={false} href={documentsHref({ status })} className="relative inline-flex min-h-11 items-center gap-1 font-semibold text-ink">
                <X size={15} aria-hidden />Azzera filtri<LinkPending />
              </Link>
            )}
            <SourceStamp compact section="documenti" source={source} />
          </div>
          {result.items.length ? (
            <>
              <DocumentList items={result.items} returnHref={back} />
              <Pages page={page} total={result.total} size={result.pageSize} length={result.items.length} href={href} />
            </>
          ) : !result.supplierSearchTooBroad && (
            <div data-testid="documents-empty">
              {!q && !type && !result.counts.all ? (
                <EmptyState icon={Files} title="Nessun documento"
                  description={canWrite ? 'Registra il primo DDT o importa una fattura elettronica.' : undefined}
                  ctaHref={canWrite ? '/documents/new' : undefined} ctaLabel="Registra il primo documento" />
              ) : (
                <EmptyState icon={Files} title="Nessun documento con questi filtri"
                  description={!status && result.counts.archived > 0 ? 'Ci sono documenti corrispondenti tra gli archiviati.' : 'Prova un altro numero, fornitore o stato.'}
                  ctaHref={!status && result.counts.archived > 0 ? href({ status: 'archived' }) : '/documents'}
                  ctaLabel={!status && result.counts.archived > 0 ? 'Vedi archiviati' : 'Mostra tutti i documenti attivi'} />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Pages({ page, total, size, length, href }: {
  page: number; total: number; size: number; length: number; href: (next: { page: number }) => string;
}) {
  const pages = Math.ceil(total / size);
  const first = (page - 1) * size + 1;
  return (
    <nav aria-label="Pagine dei documenti" data-testid="documents-pages"
      className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted">
      <p className="tnum">{total === 1 ? '1 documento' : `Documenti ${first}–${first + length - 1} di ${total}`}</p>
      {pages > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          {page > 1 && <ButtonLink className="relative min-h-11 px-3" href={href({ page: page - 1 })} rel="prev" prefetch={false}>Precedenti<LinkPending /></ButtonLink>}
          <span>Pagina {page} di {pages}</span>
          {page < pages && <ButtonLink className="relative min-h-11 px-3" href={href({ page: page + 1 })} rel="next" prefetch={false}>Successivi<LinkPending /></ButtonLink>}
        </div>
      )}
    </nav>
  );
}
