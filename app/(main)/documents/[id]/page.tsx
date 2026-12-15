// =============================================================================
// app/(main)/documents/[id]/page.tsx
// Dettaglio documento: righe con varianze, anomalie con risoluzione,
// matching manuale verso un ordine, archiviazione.
// =============================================================================

import { summaryFromLines, vatCheckHeadline, vatIssueText, vatKeyLabel } from '@/modules/fiscal/document-vat';
import { displayAmount, invoiceEstimate } from '@/modules/documents/amounts';
import { DocumentAmounts, printedUnit } from '@/components/documents/DocumentAmounts';
import { toCents, vatRateLabel } from '@/modules/fiscal/vat';
import type { ReadingDetail, RecordedLine } from '@/modules/documents/reading-detail';
import { formatQuantityFull } from '@/lib/units';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDocument, getDocumentLinks, getInvoicePriceProposal } from '@/modules/documents/service';
import { documentReturnHref } from '@/modules/activity/decision-queue';
import { requireSession } from '@/modules/identity/service';
import { VERIFICATION_LIMIT_LABEL } from '@/modules/documents/compare';
import { RECEIPT_STATUS_LABELS } from '@/modules/goods-receipts/types';
import { practiceOfDocument } from '@/modules/goods-receipts/practice-state';
import type { ReceiptStatus } from '@/lib/database.types';
import { formatPriceAmount, formatUnitPrice } from '@/lib/price-format';
import { ConfirmCopiedLines } from './ConfirmCopiedLines';
import { VatSummaryEditor } from './VatSummaryEditor';
import { listOrders } from '@/modules/ordering/service';
import { getDocumentSignedUrl } from '@/lib/storage';
import { resolveAnomalyAction, archiveDocumentAction } from '@/modules/documents/actions';
import { MatchPanel } from './MatchPanel';
import { InvoicePricesPanel } from './InvoicePricesPanel';
import { isPriceProposalEligible } from '@/modules/documents/invoice-prices';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { matchProgress, matchedCount } from '@/modules/documents/matching';
import { DocumentFactTag } from '@/components/documents/DocumentFactTag';
import {
  DOCUMENT_TYPE_LABELS,
  ANOMALY_TYPE_LABELS,
  LINE_SOURCE_LABELS,
} from '@/modules/documents/types';
import { formatCurrency, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { FACT_LABELS } from '@/lib/fact-state';
import type { CommercialDocument, DocumentLine } from '@/modules/documents/types';

export const metadata: Metadata = { title: 'Documento' };

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
}

function LineQuantity({ line }: { line: DocumentLine }) {
  if (line.quantity !== null && line.unit !== null) {
    return <>{formatQuantityFull(line.quantity)} <span className="text-xs text-ink-muted">{UNIT_SHORT[line.unit]}</span></>;
  }
  const printed = line.docQuantity ?? line.quantity;
  return <>
    {printed !== null && <span className="whitespace-nowrap">{formatQuantityFull(printed)} {line.docUnit ?? line.unit}</span>}
    <span className="block font-sans text-xs text-warning-strong">{FACT_LABELS.to_verify}</span>
  </>;
}

function ReadProduct({ line, position }: { line: RecordedLine; position: number }) {
  return (
    <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
      <span className="mr-1 font-normal text-ink-muted">Riga {position}</span>{' '}
      {line.code && <><span className="mr-1 font-mono text-xs text-ink-muted">{line.code}</span>{' '}</>}
      {line.description}
    </p>
  );
}

/** I numeri di riga appartengono alla lettura. Abbinamenti successivi possono riordinare la tabella del documento. */
function DocumentReading({ detail }: { detail: ReadingDetail }) {
  const changed = detail.lines.flatMap((line, i) => line.conversion || line.corrected ? [{ line, position: i + 1 }] : []);
  const origin = { description: 'Formato letto nella descrizione', history: 'Formato già usato per questo articolo', operator: 'Formato indicato in chat' };
  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface-2" data-testid="doc-reading">
      {changed.length > 0 && (
        <div className="border-b border-divider">
          <h2 className="px-4 pt-4 text-sm font-semibold text-ink sm:px-6">Conversioni e correzioni</h2>
          <ul className="divide-y divide-divider">
            {changed.map(({ line, position }) => {
              const conversion = line.conversion;
              const sourceQuantity = line.cells?.quantity;
              return (
                <li key={position} className="space-y-1 px-4 py-3 sm:px-6" data-testid="doc-reading-change">
                  <ReadProduct line={line} position={position} />
                  <p className="text-sm tabular-nums text-ink [overflow-wrap:anywhere]">
                    {!conversion && sourceQuantity ? (
                      <>{sourceQuantity} {line.cells?.unit} →{' '}</>
                    ) : !conversion && line.printed && line.printed.quantity !== line.quantity && (
                      <>{formatQuantityFull(line.printed.quantity)} {line.unitSaid || line.unit} →{' '}</>
                    )}
                    {conversion && <>
                      {formatQuantityFull(conversion.count)} {printedUnit(line)}
                      {conversion.perPack !== null && <> × {formatQuantityFull(conversion.perPack)} {line.unit}</>} →{' '}
                    </>}
                    <strong>{formatQuantityFull(line.quantity)} {line.unit}</strong>
                  </p>
                  <p className="text-xs text-ink-muted">
                    {line.corrected && 'Quantità corretta in chat. '}
                    {conversion && origin[conversion.via]}
                    {conversion?.remember && ' · Formato da riutilizzare'}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <details>
        <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-primary sm:px-6">
          Dati letti sul documento · {detail.lines.length === 1 ? '1 riga' : `${detail.lines.length} righe`}
        </summary>
        <ol className="divide-y divide-divider border-t border-divider">
          {detail.lines.map((line, i) => {
            const cells = line.cells;
            const printedQty = line.printed?.quantity ?? line.conversion?.count ?? (line.corrected ? null : line.quantity);
            const vat = line.vatRate != null ? vatRateLabel(line.vatRate) : null;
            const fields: [string, string | undefined | null][] = [
              ['Colli', cells?.packages],
              ['Quantità', cells?.quantity ? [cells.quantity, cells.unit].filter(Boolean).join(' ')
                : printedQty !== null ? `${formatQuantityFull(printedQty)} ${printedUnit(line)}` : null],
              ['Scadenza', cells?.expiry],
              ['Prezzo unitario', cells?.price],
              ['Sconto', cells?.discount],
              ['Prezzo unitario netto', line.printed && (!cells?.price || cells.discount) ? `€${formatPriceAmount(line.printed.net)}` : null],
              ['Importo', cells?.amount || (line.printed ? `€${formatCurrency(line.printed.amount)}` : null)],
              [line.vatSource === 'explicit' ? 'IVA' : 'C.I.', cells?.vat || (line.vatSource === 'explicit' ? vat : null)],
              ['Aliquota stimata dal C.I.', line.vatSource === 'code' ? vat : null],
            ];
            return (
              <li key={i} className="space-y-2 px-4 py-4 sm:px-6" data-testid="doc-reading-line">
                <ReadProduct line={line} position={i + 1} />
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                  {fields.map(([name, value]) => value && (
                    <div key={name} className="min-w-0">
                      <dt className="text-xs text-ink-muted">{name}</dt>
                      <dd className="text-sm tabular-nums text-ink [overflow-wrap:anywhere]">{value}</dd>
                    </div>
                  ))}
                </dl>
                {(line.uncertain || line.vatSource === 'ambiguous') && (
                  <p className="text-xs text-warning-strong">{line.uncertain ? 'Verifica questa riga sul documento.' : 'Controlla l’aliquota IVA sul documento.'}</p>
                )}
              </li>
            );
          })}
        </ol>
      </details>
    </section>
  );
}

export default async function DocumentDetailPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ da?: string; causa?: string; indice?: string }>;
}) {
  const [params, query] = await Promise.all([props.params, props.searchParams]);
  let doc: CommercialDocument;
  try {
    doc = await getDocument(params.id);
  } catch {
    notFound();
  }

  const queueHref = documentReturnHref(query, doc.id);
  const canWrite = (await requireSession()).role !== 'viewer';
  const canCompare = canWrite && (doc.documentStatus !== 'archived' || doc.documentType === 'invoice');
  const orders = canCompare
    ? (await listOrders())
        .filter((o) => o.status !== 'draft' && o.status !== 'cancelled' && (!doc.supplierId || o.supplierId === doc.supplierId))
        .slice(0, 30)
        .map((o) => ({ id: o.id, label: `${o.supplierName} · ${o.orderDate} · ${o.lineItemsCount} righe` }))
    : [];

  const openAnomalies = doc.anomalies.filter((a) => !a.resolved);
  // Collegamenti (best-effort): la pagina resta leggibile se non si caricano.
  const links = await getDocumentLinks(doc.id).catch(() => null);
  // La testata del ricevimento indica solo il primo DDT. Per i successivi fanno fede
  // le righe della pratica, mai il solo ordine in comune. Conserviamo anche gli annullati.
  const direct = links?.receipts ?? [];
  const shared = doc.documentType === 'delivery_note' && !direct.some(r => r.status !== 'cancelled')
    ? await practiceOfDocument(doc.id).catch(() => null) : null;
  const receipts = shared ? [...direct, shared] : direct;
  const cmp = doc.comparison;
  const estimate = invoiceEstimate(doc);
  const invoiceReading = doc.documentType === 'invoice' && !doc.fromEInvoice && doc.readingDetail;
  const qty = (n: number) => String(Math.round(n * 10000) / 10000).replace('.', ',');
  // ADR 007: fattura verificata → prezzi PROPOSTI (best-effort: null = non leggibile).
  const priceProposal = isPriceProposalEligible(doc.documentType, doc.documentStatus)
    ? await getInvoicePriceProposal(doc.id).catch(() => null)
    : undefined;
  const documentId = doc.id;

  // Signed URL generata server-side (1h): lo storage_path non arriva al client.
  let fileUrl: string | null = null;
  if (doc.storagePath) {
    try {
      fileUrl = await getDocumentSignedUrl(doc.storagePath);
    } catch {
      fileUrl = null; // file mancante/storage non disponibile: la pagina resta usabile
    }
  }
  const isPdf = doc.storagePath?.toLowerCase().endsWith('.pdf') ?? false;

  async function handleArchive(): Promise<void> {
    'use server';
    await archiveDocumentAction(documentId);
  }


  return (
    <div className="f0b-page p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <div>
        <Link href={queueHref ?? '/documents'} prefetch={false} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary link">
          {queueHref ? '← Torna a Da confermare' : '← Documenti'}
        </Link>
        {!canWrite && <p className="text-sm text-ink-muted">Sola lettura. Per intervenire chiedi al titolare.</p>}
        <div className="flex items-start justify-between gap-4 mt-3">
          <div>
            <h1 className="text-3xl font-bold text-ink">
              {DOCUMENT_TYPE_LABELS[doc.documentType]}
              {doc.documentNumber && <span className="text-primary"> {doc.documentNumber}</span>}
            </h1>
            <p className="text-sm text-ink-muted mt-1">
              {doc.supplierName ?? 'Fornitore non collegato'} · {fmtDate(doc.documentDate)}
              {doc.uploadedByOrgId && doc.uploadedByOrgId !== doc.organizationId && ' · caricato dal fornitore'}
            </p>
          </div>
          <DocumentFactTag status={doc.documentStatus} openAnomalies={openAnomalies.length} align="end" className="shrink-0" />
        </div>
        {doc.purchaseOrderId && (
          <p data-testid="doc-order-coverage" className={matchedCount(doc.lines) < doc.lines.length ? 'text-sm font-semibold text-warning-strong' : 'text-sm text-ink-muted'}>
            {matchProgress(doc.lines)}
            {matchedCount(doc.lines) < doc.lines.length && !openAnomalies.length && doc.anomalies.length > 0
              ? ' · Segnalazioni chiuse. Controlla l’ordine e i prodotti.' : ''}
          </p>
        )}
        {invoiceReading && canWrite && doc.supplierId && doc.storagePath && (
          <AgentEntry day={fmtDate(doc.documentDate)} subject={`Fattura ${doc.documentNumber ?? ''} · ${doc.supplierName ?? ''}`}
            label="IVA, ingredienti e ricevimento" refreshToken={doc.id}
            questions={[{ label: 'Apri le operazioni sulla fattura', say: `Apri fattura #${doc.id}` }]} />
        )}
        {receipts.map(r => (
          <div key={r.id} className="flex flex-wrap items-center gap-x-3 text-sm text-ink-muted" data-testid="doc-link-receipt">
            <Link
              href={doc.documentType === 'delivery_note' && r.status !== 'cancelled'
                ? `/receipts/${r.id}?ddt=${doc.id}&da=documenti#pratica-documento`
                : `/receipts/${r.id}`}
              className="inline-flex min-h-11 items-center font-semibold text-primary link"
            >
              Apri ricevimento →
            </Link>
            <span>{RECEIPT_STATUS_LABELS[r.status as ReceiptStatus] ?? r.status}</span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2 space-y-6">
          {doc.readingDetail && <DocumentAmounts detail={doc.readingDetail} amount={displayAmount(doc)} />}

          {/* File allegato (signed URL, 1h) */}
          {fileUrl && (
            <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
              <div className="px-6 py-3 border-b border-divider flex items-center justify-between">
                <h2 className="font-semibold text-sm text-ink">File allegato</h2>
                <a
                  href={fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
                >
                  Apri in nuova scheda ↗
                </a>
              </div>
              {isPdf ? (
                <iframe src={fileUrl} title="Documento" className="w-full h-96 bg-bg" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={fileUrl} alt="Documento allegato" className="w-full max-h-96 object-contain bg-bg" />
              )}
            </div>
          )}

          {/* 091 — Ordinato · ricevuto · documentato: tre dati, tre fonti */}
          {cmp && (cmp.figures.length > 0 || cmp.notes.length > 0 || cmp.limit) && (
            <section className="bg-surface-2 rounded-xl border border-border overflow-hidden" data-testid="doc-comparison" data-limit={cmp.limit ?? ''}>
              <div className="px-6 py-4 border-b border-divider">
                <h2 className="font-semibold text-sm text-ink">Ordinato, ricevuto, documentato</h2>
                <p className="mt-1 text-xs text-ink-muted">
                  L&apos;ordinato viene dall&apos;ordine, il ricevuto dai carichi registrati a magazzino, il documentato da questo documento
                  e dagli altri dello stesso ordine. Quantità nell&apos;unità dell&apos;ordine.
                </p>
              </div>
              {cmp.limit && (
                <div className="px-6 py-4 border-b border-divider bg-warning-light" data-testid="doc-verification-limit">
                  <p className="text-sm font-semibold text-ink">{VERIFICATION_LIMIT_LABEL[cmp.limit]}</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    {cmp.limit === 'order_copy'
                      ? 'Confrontare con l\'ordine righe copiate dall\'ordine non verifica nulla. Guarda quantità e prezzi sul documento: se corrispondono confermale, altrimenti correggile registrando il documento con i dati giusti.'
                      : cmp.limit === 'unmatched_lines'
                        ? 'Verifica i prodotti e scegli l’ordine corretto. Chiudere le segnalazioni lascia invariate le righe.'
                      : cmp.limit === 'received_differs'
                        ? 'Il documento non ha differenze sue, ma il totale dei DDT dell\'ordine non è quello che risulta ricevuto a magazzino: la merce non è ancora stata registrata, oppure manca un DDT. Quando registri l\'arrivo o archivi l\'altro DDT il confronto si aggiorna da solo.'
                        : 'La fonte è tagliata o la lettura si è interrotta: confronto solo ciò che si legge, e non segno come mancanti le righe che non vedo.'}
                  </p>
                  {cmp.limit === 'order_copy' && doc.documentStatus !== 'archived' && <ConfirmCopiedLines documentId={doc.id} canWrite={canWrite} />}
                </div>
              )}
              {cmp.figures.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm" data-testid="doc-comparison-table">
                    <thead className="bg-bg border-b border-border">
                      <tr>
                        <th scope="col" className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Prodotto</th>
                        <th scope="col" className="text-right px-4 py-3 font-semibold text-ink-muted text-xs">Ordinato</th>
                        <th scope="col" className="text-right px-4 py-3 font-semibold text-ink-muted text-xs">Ricevuto</th>
                        <th scope="col" className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Documentato</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-divider">
                      {cmp.figures.map((f) => (
                        <tr key={f.orderLineItemId} data-testid="doc-comparison-row">
                          <th scope="row" className="px-6 py-3 text-left font-medium text-ink">{f.name}</th>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{qty(f.ordered)} <span className="text-xs text-ink-muted">{UNIT_SHORT[f.unit]}</span></td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{qty(f.received)} <span className="text-xs text-ink-muted">{UNIT_SHORT[f.unit]}</span></td>
                          <td className="px-6 py-3 text-right font-mono tabular-nums">
                            {qty(f.documented)} <span className="text-xs text-ink-muted">{UNIT_SHORT[f.unit]}</span>
                            {f.documentedElsewhere > 0 && (
                              <span className="block text-xs text-ink-muted">+ {qty(f.documentedElsewhere)} {UNIT_SHORT[f.unit]} su altri documenti</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {cmp.notes.length > 0 && (
                <ul className="px-6 py-4 border-t border-divider space-y-1.5 text-sm text-ink" data-testid="doc-comparison-notes">
                  {cmp.notes.map((n) => <li key={n}>{n}</li>)}
                </ul>
              )}
            </section>
          )}

          {doc.readingDetail && <DocumentReading detail={doc.readingDetail} />}

          {/* Righe con varianze */}
          <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
            <div className="px-6 py-4 border-b border-divider">
              <h2 className="font-semibold text-sm text-ink">Righe documento</h2>
            </div>
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg border-b border-border">
                <tr>
                  <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Descrizione</th>
                  <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Qtà</th>
                  <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">€/u registrato</th>
                  <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Δ Qtà</th>
                  <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Δ Prezzo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {doc.lines.map((l) => (
                  <tr key={l.id} className={l.orderLineItemId === null && doc.matchedAt ? 'bg-danger-light' : ''}>
                    <td className="px-6 py-3 text-ink">
                      {l.description}
                      <span className="block text-xs text-ink-muted" data-testid="doc-line-source" data-source={l.source}>{LINE_SOURCE_LABELS[l.source]}</span>
                      {l.vatRate !== null && <span className="block text-xs text-ink-muted" data-testid="doc-line-vat">{vatKeyLabel(l.vatRate, l.vatNature)}</span>}
                      {l.orderLineItemId === null && doc.purchaseOrderId && (
                        <span className="block text-xs text-danger">non corrisponde a righe ordine</span>
                      )}
                    </td>
                    <td className="px-6 py-3 text-right font-mono" data-testid="doc-line-quantity">
                      <LineQuantity line={l} />
                    </td>
                    <td className="px-6 py-3 text-right font-mono text-ink-muted">
                      {l.unitPrice !== null && l.unit !== null ? formatUnitPrice(l.unitPrice, l.unit, { derived: false }) : '—'}
                    </td>
                    <td className="px-6 py-3 text-right font-mono text-xs">
                      {l.quantityVariance === null ? '—' : l.quantityVariance === 0 ? <span className="text-success-strong">0</span> : (
                        <span className="text-danger">{l.quantityVariance > 0 ? '+' : ''}{l.quantityVariance}</span>
                      )}
                    </td>
                    <td className="px-6 py-3 text-right font-mono text-xs">
                      {l.priceVariance === null ? '—' : Math.abs(l.priceVariance) < 1e-8 ? <span className="text-success-strong">0</span> : (
                        // La differenza è per unità dell'ordine e può essere molto piccola (€/g): non si arrotonda a zero.
                        <span className={openAnomalies.some((a) => a.anomalyType === 'price_mismatch') ? 'text-danger' : 'text-ink-muted'}>
                          {l.priceVariance > 0 ? '+' : '−'}€{Math.abs(l.priceVariance).toFixed(Math.abs(l.priceVariance) < 0.01 ? 6 : 4).replace('.', ',')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              {doc.totalAmount !== null && (
                <tfoot className="border-t border-border bg-bg">
                  <tr>
                    <td className="px-6 py-3 text-right text-sm font-medium text-ink-muted" colSpan={2}>Totale dichiarato</td>
                    <td className="px-6 py-3 text-right font-mono font-bold text-ink" colSpan={3}>€{formatCurrency(doc.totalAmount)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
            </div>
          </div>

          {/* ADR 007 — Prezzi della fattura verificata: proposti, l'utente applica */}
          {priceProposal === null && (
            <div className="bg-surface-2 rounded-xl border border-border p-5" data-testid="invoice-prices">
              <h2 className="font-semibold text-sm text-ink">Prezzi della fattura</h2>
              <p className="mt-1 text-sm text-warning-strong">Proposta non disponibile · i prezzi degli ingredienti non si leggono in questo momento</p>
            </div>
          )}
          {priceProposal && <InvoicePricesPanel documentId={doc.id} proposal={priceProposal} canWrite={canWrite} />}

          {/* Anomalie */}
          {(doc.documentType === 'invoice' || doc.documentType === 'credit_note') && (
            <section className="bg-surface-2 rounded-xl border border-border p-5 space-y-3" data-testid="doc-vat" data-vat-status={doc.vatCheck?.status ?? 'none'}>
              <h2 className="font-semibold text-ink">IVA del documento</h2>
              {(() => {
                // Una lettura incompleta o incoerente non deve produrre una seconda stima dalle sole righe leggibili.
                const rows = doc.vatSummary.length > 0 ? doc.vatSummary
                  : invoiceReading ? (estimate?.rows ?? []).map(r => ({ ...r, vatNature: null }))
                  : summaryFromLines(doc.lines.map((l) => ({ totalCents: l.lineTotal === null ? null : toCents(l.lineTotal), vatRate: l.vatRate, vatNature: l.vatNature })))
                      .map((r) => ({ vatRate: r.vatRate, vatNature: r.vatNature, taxable: r.taxableCents / 100, tax: r.taxCents / 100 }));
                return rows.length === 0 ? (
                  <p className="text-sm text-ink-muted">
                    {invoiceReading ? 'Riepilogo IVA da verificare. Controlla imponibile e imposta sul documento originale.'
                      : 'Nessuna riga ha l’aliquota IVA: questo documento non entra nel riepilogo IVA.'}
                  </p>
                ) : (
                  <>
                    {estimate && (
                      <div className="rounded-lg bg-warning-light p-3 text-sm text-ink" data-testid="doc-vat-estimate">
                        <p className="font-semibold">Stima IVA da verificare</p>
                        <p className="mt-1">Calcolata sugli importi delle righe lette.
                          {doc.readingDetail?.lines.some(line => line.vatSource === 'code') && ' Le aliquote ricavate dal codice C.I. sono indicative.'}
                          {' '}Queste cifre restano fuori dal riepilogo mensile finché non verifichi e salvi gli importi.</p>
                      </div>
                    )}
                    <div className="overflow-x-auto">
                    <table className="w-full text-sm" data-testid={estimate ? 'doc-vat-estimate-table' : 'doc-vat-summary'}>
                      {estimate && <caption className="sr-only">Stima dell’IVA per aliquota</caption>}
                      <thead><tr className="text-left text-xs text-ink-muted"><th className="py-1 font-medium">IVA</th><th className="py-1 text-right font-medium">Imponibile</th><th className="py-1 text-right font-medium">Imposta</th></tr></thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr key={`${r.vatRate}-${r.vatNature ?? ''}`} className="border-t border-divider">
                            <td className="py-1.5">{vatKeyLabel(r.vatRate, r.vatNature)}</td>
                            <td className="py-1.5 text-right font-mono tnum">€{formatCurrency(r.taxable)}</td>
                            <td className="py-1.5 text-right font-mono tnum">€{formatCurrency(r.tax)}</td>
                          </tr>
                        ))}
                      </tbody>
                      {estimate && (
                        <tfoot className="border-t border-divider font-semibold">
                          <tr>
                            <th scope="row" className="py-2 text-left">Totali</th>
                            <td className="py-2 text-right font-mono tnum">€{formatCurrency(estimate.taxable)}</td>
                            <td className="py-2 text-right font-mono tnum">€{formatCurrency(estimate.tax)}</td>
                          </tr>
                          <tr>
                            <th scope="row" colSpan={2} className="text-left">Totale stimato con IVA</th>
                            <td className="text-right font-mono tnum">€{formatCurrency(estimate.total)}</td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                    </div>
                    {!estimate && (
                      <p className="text-xs text-ink-muted">
                        {doc.vatSummary.some(row => row.source === 'operator') ? 'Riepilogo salvato manualmente.'
                          : doc.vatSummary.length > 0 ? 'Riepilogo com’è scritto sul documento.' : 'Riepilogo ricavato dalle righe del documento.'}
                        {doc.fromEInvoice ? ' Importato dalla fattura elettronica.' : ''}
                      </p>
                    )}
                  </>
                );
              })()}
              {doc.vatCheck && (!estimate || doc.vatCheck.status === 'mismatch') && (
                <div className={doc.vatCheck.status === 'ok' ? 'text-sm text-success-strong' : 'text-sm text-warning-strong'} data-testid="doc-vat-check">
                  <p className="font-semibold">{vatCheckHeadline(doc.vatCheck)}</p>
                  {doc.vatCheck.issues.length > 0 && (
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">{doc.vatCheck.issues.map((i, k) => <li key={k}>{vatIssueText(i)}</li>)}</ul>
                  )}
                </div>
              )}
              {canWrite && !doc.fromEInvoice && (
                <VatSummaryEditor documentId={doc.id} hasSummary={doc.vatSummary.length > 0} estimated={!!estimate}
                  initial={estimate?.rows ?? doc.vatSummary.filter((r) => r.vatNature === null && [4, 5, 10, 22].includes(r.vatRate)).map((r) => ({ vatRate: r.vatRate, taxable: r.taxable, tax: r.tax }))} />
              )}
            </section>
          )}

          {doc.anomalies.length > 0 && (
            <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
              <div className="px-6 py-4 border-b border-divider flex items-center justify-between">
                <h2 className="font-semibold text-sm text-ink">Anomalie</h2>
                {openAnomalies.length > 0 && (
                  <span className="text-xs font-semibold text-danger">{openAnomalies.length} aperte</span>
                )}
              </div>
              <div className="divide-y divide-divider">
                {doc.anomalies.map((a) => (
                  <div key={a.id} className={`px-6 py-3.5 flex items-start gap-3 ${a.resolved ? 'opacity-50' : ''}`}>
                    <span className={`mt-1 w-2 h-2 rounded-full shrink-0 ${a.resolved ? 'bg-success' : 'bg-danger'}`} />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-ink">{ANOMALY_TYPE_LABELS[a.anomalyType]}</p>
                      <p className="text-xs text-ink-muted mt-0.5">{a.description}</p>
                      {(a.expectedValue || a.actualValue) && (
                        <p className="text-xs font-mono text-ink-muted mt-0.5">
                          atteso: {a.expectedValue ?? '—'} · documento: {a.actualValue ?? '—'}
                        </p>
                      )}
                    </div>
                    {canWrite && !a.resolved && <ResolveButton anomalyId={a.id} />}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Colonna azioni */}
        <div className="space-y-4">
          <div className="bg-surface-2 rounded-xl border border-border p-5">
            <h2 className="text-xs font-semibold text-ink-muted mb-3">Dettagli</h2>
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between"><dt className="text-ink-muted">Righe</dt><dd className="font-mono">{doc.lines.length}</dd></div>
              {doc.dueDate && (
                <div className="flex justify-between"><dt className="text-ink-muted">Scadenza pag.</dt><dd className="font-mono">{fmtDate(doc.dueDate)}</dd></div>
              )}
              {doc.purchaseOrderId && (
                <div className="flex justify-between items-center">
                  <dt className="text-ink-muted">Ordine</dt>
                  <dd><Link href={`/orders/${doc.purchaseOrderId}`} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Apri ordine →</Link></dd>
                </div>
              )}
              {doc.twinDocumentId && (
                <div className="flex justify-between items-center" data-testid="doc-link-twin">
                  <dt className="text-ink-muted">{doc.twinRelation === 'correction' ? 'Corregge' : 'Stesso numero di'}</dt>
                  <dd><Link href={`/documents/${doc.twinDocumentId}`} className="inline-flex min-h-[44px] items-center text-xs font-semibold text-primary link">Apri l&apos;altro documento →</Link></dd>
                </div>
              )}
              {doc.readingCoverage === 'partial' && (
                <div className="flex justify-between"><dt className="text-ink-muted">Lettura</dt><dd className="text-warning-strong text-xs font-semibold">parziale</dd></div>
              )}
              {doc.notes && <div><dt className="text-ink-muted text-xs">Note</dt><dd className="text-ink mt-0.5">{doc.notes}</dd></div>}
            </dl>
          </div>

          {canCompare && (
            <MatchPanel
              documentId={doc.id}
              currentOrderId={doc.purchaseOrderId}
              orders={orders}
            />
          )}

          {canWrite && doc.documentStatus !== 'archived' && (
            <form action={handleArchive}>
              <button
                type="submit"
                className="w-full min-h-[44px] py-3 border border-border bg-surface-2 text-ink rounded-lg text-sm font-semibold hover:border-[color:var(--color-primary-soft)] hover:bg-surface-offset transition-colors"
              >
                Archivia documento
              </button>
            </form>
          )}
        </div>
      </div>
      {queueHref && (
        <Link href={queueHref} prefetch={false} className="inline-flex min-h-11 items-center font-semibold text-primary link">
          Riprendi le verifiche
        </Link>
      )}
    </div>
  );
}

// Bottone risoluzione anomalia: server-rendered form, action thin.
function ResolveButton({ anomalyId }: { anomalyId: string }) {
  async function handleResolve(formData: FormData): Promise<void> {
    'use server';
    await resolveAnomalyAction(IDLE_STATE, formData);
  }
  return (
    <form action={handleResolve} className="shrink-0">
      <input type="hidden" name="anomalyId" value={anomalyId} />
      <button
        type="submit"
        className="text-xs font-semibold text-success-strong hover:underline"
      >
        Risolvi ✓
      </button>
    </form>
  );
}
