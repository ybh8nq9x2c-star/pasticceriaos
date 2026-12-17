// =============================================================================
// Viste server condivise del goods receipt engine (bakery e supplier montano
// le stesse viste con `mode` e basePath diversi). Dati SOLO dal service.
// =============================================================================

import { businessDayOf, businessToday } from '@/lib/business-calendar';
import Link from 'next/link';
import { PackagePlus, ScanLine, Inbox, FileCheck2, FileWarning, FileQuestion } from 'lucide-react';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScannerPanel } from './ScannerPanel';
import { ReceiptLinesPanel } from './ReceiptLinesPanel';
import { CompleteReceiptBar } from './CompleteReceiptBar';
import { AttachDocumentForm, CaptureEntries, NewReceiptForm } from './NewReceiptForms';
import { ReceiptDraftProvider } from './ReceiptDraftContext';
import { PracticePanel } from './PracticePanel';
import { loadPractice, otherReceiptDocuments } from '@/modules/goods-receipts/practice-state';
import { needsManualDdtCheck, manualDdtAdvice } from '@/modules/goods-receipts/manual-ddt';
import { orderLineResidual, partitionForReview } from '@/modules/goods-receipts/review';
import { getPassageActor } from '@/modules/inventory/service';
import { receiptPassage } from '@/lib/passage-receipt';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import * as service from '@/modules/goods-receipts/service';
import {
  RECEIPT_STATUS_BADGE,
  RECEIPT_STATUS_LABELS,
  type ReceiptMode,
} from '@/modules/goods-receipts/types';
import type { ReceiptStatus } from '@/lib/database.types';
import { cn, formatDateShort } from '@/lib/utils';
import { FACT_LABELS } from '@/lib/fact-state';
import { requireSession } from '@/modules/identity/service';
import { buildResumeItems, receiptOwner, OWNER_LABEL, savedLabel } from '@/lib/resume-queue';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { listSharedReceiptOrders } from '@/modules/marketplace/receiving';
import { SharedOrdersForReceipt } from '@/components/marketplace/SharedOrdersForReceipt';
import { notFound, redirect } from 'next/navigation';
import { NotFoundError } from '@/lib/errors';

function basePath(mode: ReceiptMode): string {
  return mode === 'supplier' ? '/supplier/receipts' : '/receipts';
}

// ── Tabs stato ────────────────────────────────────────────────────────────────

const TABS: { key: string; label: string; statuses: ReceiptStatus[] | null }[] = [
  { key: 'open',        label: 'In corso',    statuses: ['draft', 'partial'] },
  { key: 'expected',    label: 'Attesi',      statuses: ['expected'] },
  { key: 'completed',   label: 'Completati',  statuses: ['completed'] },
  { key: 'discrepancy', label: 'Discrepanze', statuses: ['discrepancy'] },
  { key: 'all',         label: 'Tutti',       statuses: null },
];

export async function ReceiptsIndexView({
  mode,
  searchParams,
}: {
  mode: ReceiptMode;
  searchParams: { tab?: string; q?: string; supplier?: string };
}) {
  const tab = TABS.find((t) => t.key === searchParams.tab) ?? TABS[0];

  // P1-B: pulizia best-effort dei draft vuoti >7gg (gusci senza righe, zero
  // ledger). Parte INSIEME alle letture, non prima: la lista non la aspetta più
  // in sequenza. Un errore qui non deve mai impedire di vedere la lista.
  // Un guscio archiviato in questo stesso giro può comparire ancora una volta: è una bozza
  // vuota senza effetti e sparisce alla lettura successiva.
  const cleanup = service.archiveStaleDraftReceipts().catch(() => 0);

  const [session, receipts, suppliers] = await Promise.all([
    requireSession(),
    service.listReceipts({
      status: tab.statuses,
      supplierId: searchParams.supplier || null,
      search: searchParams.q || null,
    }),
    service.listSupplierOptions(),
  ]);
  await cleanup;
  const base = basePath(mode);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      {mode === 'bakery' ? (
        <PageHeader title="Storico consegne" backHref="/orders" backLabel="Torna agli ordini" />
      ) : (
        <>
          <PageHeader
            title="Ricevimenti merce"
            subtitle="Scan, DDT e conferme: l'unico ingresso a magazzino."
            actions={session.role !== 'viewer' &&
              <ButtonLink href={`${base}/new`} variant="secondary" size="sm">
                <PackagePlus size={16} aria-hidden="true" />
                <span className="hidden sm:inline">Da ordine o a mano</span>
              </ButtonLink>
            }
          />
          {session.role !== 'viewer' && <div className="mb-5">
            <CaptureEntries mode={mode} compact />
          </div>}
        </>
      )}

      {/* Tabs + filtri */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <nav aria-label="Filtra per stato" className="flex gap-1.5 overflow-x-auto -mx-1 px-1">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={`${base}?${new URLSearchParams({ tab: t.key, ...(searchParams.supplier ? { supplier: searchParams.supplier } : {}), ...(searchParams.q ? { q: searchParams.q } : {}) })}`}
              aria-current={t.key === tab.key ? 'page' : undefined}
              className={cn(
                'whitespace-nowrap rounded-full px-3 min-h-[36px] coarse:min-h-[44px] inline-flex items-center text-sm border transition-colors',
                t.key === tab.key
                  ? 'bg-primary-light text-primary border-primary-soft font-medium'
                  : 'border-border text-ink-muted hover:bg-surface-offset',
              )}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        <form method="get" className="flex flex-wrap min-w-0 max-w-full items-center gap-2 ml-auto">
          <input type="hidden" name="tab" value={tab.key} />
          <input name="q" type="search" defaultValue={searchParams.q} aria-label={mode === 'bakery' ? 'Numero DDT o fattura' : 'Numero DDT'} placeholder={mode === 'bakery' ? 'N. DDT o fattura' : 'Numero DDT'} maxLength={60}
            className="min-h-[44px] w-44 max-w-full rounded-md border border-border bg-surface-2 px-3 text-sm text-ink" />
          <label htmlFor="receipt-supplier" className="sr-only">Filtra per fornitore</label>
          <select
            id="receipt-supplier"
            name="supplier"
            defaultValue={searchParams.supplier ?? ''}
            className="min-w-0 max-w-full rounded-md border border-border bg-surface-2 px-2.5 min-h-[36px] coarse:min-h-[44px] text-sm text-ink"
          >
            <option value="">Tutti i fornitori</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <button
            type="submit"
            className="rounded-md border border-border px-3 min-h-[36px] coarse:min-h-[44px] text-sm text-ink-muted hover:bg-surface-offset"
          >
            Filtra
          </button>
        </form>
      </div>

      {receipts.length === 0 && mode === 'bakery' ? (
        <EmptyState icon={Inbox} title="Nessuna consegna con questi filtri" />
      ) : receipts.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={
            tab.key === 'expected'
              ? 'Nessun ricevimento atteso'
              : tab.key === 'completed'
                ? 'Nessun ricevimento completato'
                : 'Nessun ricevimento qui'
          }
          description="Crea un ricevimento dal DDT del fornitore oppure parti dallo scanner: la merce entra a magazzino solo da qui."
          ctaHref={`${base}/new`}
          ctaLabel="Nuovo ricevimento"
        />
      ) : (
        <ul className="space-y-2">
          {receipts.map((r) => (
            <li key={r.id}>
              <Link
                href={`${base}/${r.id}`}
                className="flex items-center gap-3 rounded-lg border border-border bg-surface-2 px-4 py-3 shadow-sm hover:border-primary-soft hover:shadow-md transition-all"
              >
                <div className="min-w-0 flex-1">
                  {/* A capo, non troncati: con il testo a 14 px la riga dei dettagli non sta in 375 px. */}
                  <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
                    {r.supplierName ?? 'Fornitore non specificato'}
                  </p>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                    {[
                      r.invoiceNumber ? `Fattura ${r.invoiceNumber}` : r.ddtNumber ? `DDT ${r.ddtNumber}` : null,
                      r.ddtDate ? formatDateShort(r.ddtDate) : formatDateShort(r.createdAt),
                      `${r.linesCount} righe`,
                      r.purchaseOrderId ? 'da ordine' : null,
                      // V7: proprietario, senza nomi inventati
                      ['draft', 'expected', 'partial'].includes(r.status)
                        ? `aperto ${OWNER_LABEL[receiptOwner(r.createdBy, session.userId)]}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {r.linesCount > 0 && (
                  <span className="hidden sm:block text-xs font-mono tnum text-ink-muted shrink-0">
                    {r.receivedCount}/{r.linesCount}
                  </span>
                )}
                <Badge variant={RECEIPT_STATUS_BADGE[r.status]} size="sm">
                  {RECEIPT_STATUS_LABELS[r.status]}
                </Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Nuovo ricevimento ─────────────────────────────────────────────────────────

export async function ReceiptNewView({
  mode,
  preselectedOrderId,
}: {
  mode: ReceiptMode;
  preselectedOrderId?: string;
}) {
  if ((await requireSession()).role === 'viewer') redirect(basePath(mode));
  const deepLink = mode === 'bakery' && preselectedOrderId && /^[a-f0-9-]{36}$/i.test(preselectedOrderId);
  const [suppliers, local, shared, open] = await Promise.all([
    service.listSupplierOptions(),
    service.listReceivableOrders(),
    settleSources({ orders: mode === 'bakery' ? listSharedReceiptOrders() : Promise.resolve([]) },
      { orders: 'ordini condivisi' }),
    deepLink ? service.listReceipts({ purchaseOrderId: preselectedOrderId, status: ['draft', 'expected', 'partial'] }) : [],
  ]);
  if (deepLink) {
    const sharedId = local.find(o => o.id === preselectedOrderId)?.marketplaceOrderId
      ?? shared.values.orders?.find(o => o.id === preselectedOrderId || o.purchaseOrderId === preselectedOrderId)?.id;
    if (sharedId) redirect(`/marketplace/orders/${sharedId}#ricevimento`);
    if (open.length === 1) redirect(`/receipts/${open[0].id}`);
    if (open.length > 1) redirect(`/orders/${preselectedOrderId}`);
  }
  const orders = mode === 'bakery' ? local.filter(o => !o.marketplaceOrderId) : local;
  const base = basePath(mode);

  // Deep-link da un ordine (es. "Ricevi merce" dal dettaglio PO): precompila il
  // form solo se l'ordine è ancora ricevibile (non già ricevuto/annullato/altra org).
  const initialOrder = preselectedOrderId
    ? orders.find((o) => o.id === preselectedOrderId) ?? null
    : null;
  const orderUnavailable = !!preselectedOrderId && !initialOrder;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto">
      <div className="mb-4">
        <Link href={mode === 'bakery' ? '/orders?stato=da-ricevere' : base} className="inline-flex items-center text-sm text-ink-muted transition-colors hover:text-ink coarse:min-h-[44px]">
          ← {mode === 'bakery' ? 'Da ricevere' : 'Ricevimenti'}
        </Link>
      </div>
      <PageHeader
        title="Nuovo ricevimento"
        subtitle="Fotografa o carica il DDT, oppure scansiona i colli: tutto finisce nella stessa bozza."
      />
      {initialOrder && (
        <p role="status" className="mb-4 rounded-md bg-info-light px-3 py-2 text-sm text-info-strong">
          Ricevimento collegato all&apos;ordine di <strong>{initialOrder.supplierName}</strong>:
          le righe e le quantità attese vengono precompilate. Potrai correggere il ricevuto reale prima di confermare.
        </p>
      )}
      {orderUnavailable && (
        <p role="status" className="mb-4 rounded-md bg-warning-light px-3 py-2 text-sm text-warning-strong">
          L’ordine indicato non compare tra quelli da ricevere. <Link className="link" href="/orders">Controlla gli ordini</Link> prima di registrare la merce.
        </p>
      )}
      <div className="space-y-4">
        {mode === 'bakery' && !initialOrder && (
          <SharedOrdersForReceipt orders={shared.values.orders ?? []} source={sectionSource([shared.reads.orders])} />
        )}
        <CaptureEntries
          mode={mode}
          suppliers={suppliers}
          orders={orders}
          initialOrderId={initialOrder?.id}
        />
        <NewReceiptForm
          mode={mode}
          suppliers={suppliers}
          orders={orders}
          initialOrderId={initialOrder?.id}
        />
      </div>
    </div>
  );
}

// ── Dettaglio ─────────────────────────────────────────────────────────────────

export async function ReceiptDetailView({
  mode,
  id,
  fromDocument,
  fromDocumentPage,
  acquired,
  linesRead,
  alreadyAcquired,
}: {
  mode: ReceiptMode;
  id: string;
  fromDocument?: string;
  fromDocumentPage?: boolean;
  /** V2: arrivo dalla cattura (foto/PDF) → ricevuta di acquisizione. */
  acquired?: 'photo' | 'pdf';
  linesRead?: number;
  /** 091: il DDT caricato era già stato acquisito → si è tornati a questo ricevimento. */
  alreadyAcquired?: { reason: 'same_file' | 'same_document'; linesAdded: boolean };
}) {
  const [receipt, catalog, session, queueRes] = await Promise.all([
    // Un ricevimento che non esiste (o di un'altra pasticceria) è «non trovato», non un errore
    // di caricamento: il try/catch della pagina non vede l'errore di un componente asincrono.
    service.getReceipt(id).catch((err: unknown) => { if (err instanceof NotFoundError) notFound(); throw err; }),
    service.listCatalogForPicker(),
    requireSession(),
    // V7 — coda dei ricevimenti aperti accanto al dettaglio (tavola Ricevi desktop).
    service
      .listReceipts({ status: ['draft', 'expected', 'partial'] })
      .then((r) => ({ ok: true as const, rows: r }))
      .catch(() => ({ ok: false as const, rows: [] })),
  ]);
  const nowDate = new Date();
  const readAt = nowDate.toISOString();
  const owner = receiptOwner(receipt.createdBy, session.userId);
  const queue = buildResumeItems(queueRes.rows, nowDate, basePath(mode), session.userId);
  const base = basePath(mode);
  const editable = ['draft', 'expected', 'partial'].includes(receipt.status);
  const review = partitionForReview(receipt.lines, new Map(catalog.map((p) => [p.id, p.unit] as const)));
  const doc = receipt.sourceDocument;
  const invoice = doc?.documentType === 'invoice';
  const archived = !!doc?.storagePath;
  const mainPractice = editable && needsManualDdtCheck(receipt)
    ? await loadPractice(receipt.id).catch(() => null) : undefined;
  const manualAdvice = mainPractice ? manualDdtAdvice(mainPractice, businessToday()) : null;
  // 100 — sessione di un ordine con più DDT: anche gli altri documenti, ognuno con la sua pratica e la sua foto.
  const otherDocs = mode === 'bakery' && doc && !invoice ? await otherReceiptDocuments(receipt.id).catch(() => []) : [];
  // La query sceglie fra i documenti del ricevimento già letti con la sessione.
  // Non si passa mai un id preso dall'indirizzo a loadPractice o al comando di carico.
  const practiceDocs = mode === 'bakery' && doc && !invoice
    ? [{ id: doc.id, number: doc.documentNumber ?? receipt.ddtNumber, stored: archived }, ...otherDocs] : [];
  if (fromDocument !== undefined) {
    const position = practiceDocs.findIndex(d => d.id === fromDocument);
    if (position === -1) return (
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <p role="alert">Non riesco ad aprire il DDT richiesto. Controlla il numero del documento prima di registrare il carico.</p>
        <Link href={`${base}/${receipt.id}`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Controlla il ricevimento</Link>
      </div>
    );
    practiceDocs.unshift(...practiceDocs.splice(position, 1));
  }
  // V5 — ricevuta di passaggio: cosa è entrato, cosa resta (residuo per riga
  // d'ordine con review.orderLineResidual), ordine avanzato, chi ha confermato.
  const hasPosted = receipt.lines.some((l) => l.qtyPosted > 0);
  const posting = hasPosted ? await getPassageActor('purchase_receipt', receipt.id).catch(() => null) : null;
  const passage = receiptPassage(
    {
      receiptId: receipt.id,
      status: receipt.status,
      completedAt: receipt.completedAt,
      purchaseOrderId: receipt.purchaseOrderId,
      lines: receipt.lines.map((l) => ({
        name: l.productName ?? l.rawProductName,
        openReason: l.openReason,
        qtyExpected: l.qtyExpected,
        qtyReceived: l.qtyReceived,
        qtyPosted: l.qtyPosted,
        unit: l.unit,
        orderLineItemId: l.orderLineItemId,
      })),
      orderResiduals: Object.values(receipt.orderLines).map((ol) => {
        const group = receipt.lines.filter((l) => l.orderLineItemId === ol.id);
        const res = orderLineResidual(ol, group);
        const first = group[0];
        return {
          name: first ? (first.productName ?? first.rawProductName) : 'Riga d\u2019ordine',
          stillToReceive: res ? res.stillToReceive : null,
          unit: ol.unit,
        };
      }),
      actor: posting?.actor ?? null,
      postedAt: posting?.at ?? null,
      ordersHref: mode === 'bakery' ? (id) => `/orders/${id}` : undefined,
      homeHref: mode === 'bakery' ? '/dashboard' : undefined,
      receiptHref: `${base}/${receipt.id}`,
    },
    new Date(),
  );
  const lastSaved = new Date(receipt.updatedAt).toLocaleString('it-IT', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="f0b-page p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto lg:max-w-[1440px] lg:grid lg:grid-cols-[minmax(0,1fr)_300px] min-[1400px]:grid-cols-[240px_minmax(0,1fr)_320px] lg:items-start lg:gap-6">
      {/* V7 — coda ricevimenti (desktop largo): gli altri aperti, il corrente evidenziato. Sotto 1400 px
          la colonna centrale resterebbe ~280 px accanto a sidebar, coda e documento: la coda si nasconde. */}
      <aside aria-label="Coda ricevimenti" className="hidden min-[1400px]:block space-y-2" data-testid="receipt-queue">
        <Link href={mode === 'bakery' ? '/dashboard' : base} className="text-sm text-ink-muted hover:text-ink">← {mode === 'bakery' ? 'Oggi' : 'Ricevimenti'}</Link>
        <p className="pt-2 text-xs font-semibold text-ink-muted">Ricevimenti aperti</p>
        <ul className="space-y-1.5">
          {queue.map((q) => (
            <li key={q.id}>
              <Link
                href={q.href}
                aria-current={q.id === receipt.id ? 'page' : undefined}
                className={cn(
                  'block rounded-xl border px-3 py-2.5 text-sm transition-colors',
                  q.id === receipt.id ? 'border-primary-soft bg-primary-light' : 'border-border bg-surface-2 hover:bg-surface-offset',
                )}
              >
                <span className="block font-semibold text-ink [overflow-wrap:anywhere]">{q.title.replace(/^Ricevimento · /, '')}</span>
                <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">{q.ownerLabel} · salvato {q.savedLabel}</span>
              </Link>
            </li>
          ))}
          {queueRes.ok && queue.length === 0 && <li className="text-xs text-ink-muted">Nessun altro ricevimento aperto.</li>}
        </ul>
        <SourceStamp source={sectionSource([{ label: 'ricevimenti aperti', ok: queueRes.ok, at: readAt }])} retryHref={`${base}/${receipt.id}`} />
      </aside>

      <div className="space-y-4 min-w-0">
      <div>
        <Link href={mode === 'bakery' ? '/receipts?tab=all' : base} className="inline-flex items-center text-sm text-ink-muted transition-colors hover:text-ink coarse:min-h-[44px]">
          ← {mode === 'bakery' ? 'Storico consegne' : 'Ricevimenti'}
        </Link>
      </div>

      <PageHeader
        title={receipt.supplier?.name ?? 'Ricevimento merce'}
        subtitle={[
          invoice ? `Fattura ${doc.documentNumber ?? ''}` :
            practiceDocs.length > 1 ? `${practiceDocs.length} DDT` : receipt.ddtNumber ? `DDT ${receipt.ddtNumber}` : null,
          practiceDocs.length <= 1 && receipt.ddtDate ? formatDateShort(receipt.ddtDate) : null,
          receipt.supplier?.type === 'bakeryos_connected' ? 'Fornitore connesso BakeryOs' : null,
          editable ? `Bozza salvata · ${lastSaved}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || undefined}
        actions={
          <span className="flex flex-wrap items-center gap-2 self-start">
            <Badge variant={RECEIPT_STATUS_BADGE[receipt.status]}>
              {RECEIPT_STATUS_LABELS[receipt.status]}
            </Badge>
            {mode === 'bakery' && receipt.purchaseOrderId && (
              <AgentEntry
                day={receipt.ddtDate ? `${invoice ? 'Fattura' : 'DDT'} del ${formatDateShort(receipt.ddtDate)}` : `aperto il ${formatDateShort(businessDayOf(receipt.createdAt))}`}
                subject={`Ricevimento di ${receipt.supplier?.name ?? 'fornitore'}`}
                questions={[{ label: 'Confronta con l’ordine', ask: { question: 'ricevimento.ordine', receiptId: receipt.id } }]}
              />
            )}
          </span>
        }
      />

      {/* V7 — chi l'ha aperta, quando è stata salvata, stato del documento (tavola Ricevi telefono). */}
      <div className="-mt-2 space-y-0.5 text-sm" data-testid="receipt-owner">
        <p className="text-ink-muted">
          Aperta {OWNER_LABEL[owner]} {savedLabel(receipt.createdAt, nowDate).replace(/^(\d{2}\/\d{2})/, 'il $1')}
          {editable && (
            <>
              {' · '}
              <span className="font-semibold text-success-strong">Salvato {savedLabel(receipt.updatedAt, nowDate)}</span>
            </>
          )}
        </p>
        <p className="text-ink-muted">
          {invoice ? (
            <span data-testid="receipt-document" className="inline-flex min-h-11 flex-wrap items-center gap-x-2">
              <Link href={`/documents/${doc.id}`} className="inline-flex min-h-11 items-center font-semibold text-primary link [overflow-wrap:anywhere]">
                Apri fattura {doc.documentNumber} →
              </Link>
              {archived ? 'File salvato' : 'File mancante'}
            </span>
          ) : practiceDocs.length > 1 ? 'Ogni DDT ha la propria pratica' : doc
            ? `DDT${doc.documentNumber ? ` n. ${doc.documentNumber}` : receipt.ddtNumber ? ` n. ${receipt.ddtNumber}` : ''} · ${archived ? 'file salvato' : 'file mancante'}`
            : 'Nessun DDT allegato'}
          {editable && ' · il magazzino non cambia finché non registri il carico'}
        </p>
      </div>

      {passage && <PassageReceipt model={passage} />}

      {/* 100 — pratica del DDT da una foto: le stesse righe e correzioni della chat. */}
      {practiceDocs.map(({ id: docId, number, stored }) => {
        const origin = docId !== fromDocument ? undefined : fromDocumentPage ? 'document' : 'chat';
        const main = docId === doc?.id;
        return (
          <PracticePanel key={docId} receiptId={receipt.id} documentId={main ? undefined : docId}
            loaded={main ? mainPractice : undefined}
            origin={origin} canWrite={session.role !== 'viewer'}>
            <p data-testid={main ? 'receipt-document' : 'receipt-other-document'} className="flex flex-wrap items-center gap-x-2 text-sm text-ink">
              {stored
                ? <FileCheck2 size={16} aria-hidden="true" className="text-success-strong" />
                : <FileWarning size={16} aria-hidden="true" className="text-danger" />}
              <span className="text-ink-muted [overflow-wrap:anywhere]">DDT{number ? ` n. ${number}` : ''} · {stored ? 'file salvato' : 'file mancante'}</span>
              {main && stored && <span className="text-xs text-ink-muted">{savedLabel(doc.createdAt, nowDate)}</span>}
              <Link href={`/documents/${docId}`} className="inline-flex min-h-11 items-center font-semibold text-primary link">
                Apri documento →
              </Link>
            </p>
          </PracticePanel>
        );
      })}

      {/* V2 — ricevuta di acquisizione: cosa è salvato, cosa c'è da verificare,
          e l'esito di archiviazione SEPARATO (il ricevimento esiste comunque). */}
      {acquired && (
        <div role="status" className="rounded-md border border-border bg-info-light px-3 py-2.5 text-sm text-info-strong animate-state-fade space-y-1">
          <p className="font-semibold">
            Documento acquisito · {review.exceptions.length} rig{review.exceptions.length === 1 ? 'a' : 'he'} {FACT_LABELS.to_verify.toLowerCase()}
          </p>
          <p>
            {acquired === 'photo'
              ? 'Foto del DDT salvata sulla bozza. Le righe non si leggono dalla foto: arrivano dall\'ordine, dallo scanner o le aggiungi a mano.'
              : linesRead && linesRead > 0
                ? `${linesRead} righe lette dal PDF. Le quantità sono una proposta: controlla le righe da verificare.`
                : 'PDF salvato, ma senza righe leggibili (forse è una scansione): completa dalle righe dell\'ordine, con lo scanner o a mano.'}{' '}
            Il magazzino non è ancora cambiato.
          </p>
          <p className={archived ? 'text-success-strong' : 'text-danger'}>
            {archived ? 'Archiviazione: file conservato nei documenti.' : 'Archiviazione: non riuscita. Il ricevimento è salvato, il file no: riallegalo qui sotto.'}
          </p>
        </div>
      )}
      {alreadyAcquired && (
        <div role="status" data-testid="receipt-already-acquired" data-reason={alreadyAcquired.reason}
          className="rounded-md border border-border bg-warning-light px-3 py-2.5 text-sm text-ink space-y-1">
          <p className="font-semibold">Questo DDT era già stato acquisito</p>
          <p>
            {alreadyAcquired.reason === 'same_file'
              ? 'È lo stesso file caricato in precedenza.'
              : 'Ha lo stesso fornitore, numero e data di un DDT già in archivio.'}{' '}
            Sei sul ricevimento di allora: non ne ho aperto un secondo e non ho proposto di nuovo le quantità.
            {alreadyAcquired.linesAdded && ' Il documento di prima non aveva righe: ho aggiunto quelle lette adesso.'}
            {!editable && ' Il carico di questo ricevimento è già a magazzino.'}
          </p>
          <p className="text-ink-muted">Se è un documento diverso con lo stesso numero, registralo da Documenti indicando che è distinto.</p>
        </div>
      )}
      {receipt.notes && (
        <p className="rounded-md bg-surface-offset px-3 py-2 text-sm text-ink-muted whitespace-pre-line">{receipt.notes}</p>
      )}


      {/* Collegamenti di tracciabilità */}
      <div className="flex flex-wrap gap-2 text-sm">
        {receipt.purchaseOrderId && mode === 'bakery' && (
          <Link
            href={`/orders/${receipt.purchaseOrderId}`}
            className="inline-flex items-center min-h-[36px] coarse:min-h-[44px] px-3 rounded-md border border-border text-ink-muted hover:bg-surface-offset"
          >
            Ordine collegato →
          </Link>
        )}
        {editable && (
          <a
            href="#scanner"
            className="inline-flex items-center gap-1.5 min-h-[36px] coarse:min-h-[44px] px-3 rounded-md bg-primary-light text-primary text-sm"
          >
            <ScanLine size={14} aria-hidden="true" /> Scansiona lotto qui sotto
          </a>
        )}
      </div>

      <ScannerPanel receiptId={receipt.id} mode={mode} disabled={!editable} />

      <ReceiptDraftProvider>
        <ReceiptLinesPanel
          receiptId={receipt.id}
          invoice={invoice}
          mode={mode}
          lines={receipt.lines}
          catalog={catalog}
          editable={editable}
          orderLines={receipt.orderLines}
          originalHref={mode === 'bakery' && doc && archived && practiceDocs.length === 1 ? `/documents/${doc.id}` : null}
        />

        <CompleteReceiptBar receipt={receipt} mode={mode} catalog={catalog} advice={manualAdvice} />
      </ReceiptDraftProvider>

      </div>

      {/* V7 — documento e provenienza (a destra sul desktop, in fondo sul telefono). */}
      <aside aria-label="Documento e provenienza" className="mt-4 space-y-4 lg:mt-0 lg:sticky lg:top-4">
      {/* V2 — documento del ricevimento con esito di archiviazione visibile. */}
      {!invoice && (!archived || mode === 'supplier') && (
        <section aria-label="Documento di consegna" className="rounded-lg border border-border bg-surface-2 px-4 py-3 shadow-sm space-y-2">
          {doc && archived ? (
            <p data-testid="receipt-document" className="flex flex-wrap items-center gap-2 text-sm text-ink">
              <FileCheck2 size={16} aria-hidden="true" className="text-success-strong" />
              <span className="font-medium">DDT archiviato</span>
              <span className="text-xs text-ink-muted">{savedLabel(doc.createdAt, nowDate)}</span>
            </p>
          ) : doc ? (
            <>
              <p className="flex items-start gap-2 text-sm text-danger">
                <FileWarning size={16} aria-hidden="true" className="shrink-0 mt-0.5" />
                <span>
                  <strong>Archiviazione non riuscita.</strong> Il ricevimento e le righe sono salvati; il file del DDT no.
                </span>
              </p>
              <AttachDocumentForm receiptId={receipt.id} mode={mode} retry />
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 text-sm text-ink-muted">
                <FileQuestion size={16} aria-hidden="true" />
                Nessun DDT allegato a questo ricevimento.
              </p>
              {receipt.status !== 'cancelled' && <AttachDocumentForm receiptId={receipt.id} mode={mode} />}
            </>
          )}
        </section>
      )}
      {/* Cronologia essenziale */}
      <section aria-label="Cronologia" className="text-xs text-ink-muted space-y-0.5">
        <p>Creato il {new Date(receipt.createdAt).toLocaleString('it-IT')}</p>
        {receipt.completedAt && (
          <p>Contabilizzato il {new Date(receipt.completedAt).toLocaleString('it-IT')}</p>
        )}
      </section>
      </aside>
    </div>
  );
}
