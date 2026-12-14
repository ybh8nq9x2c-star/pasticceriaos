// =============================================================================
// app/(main)/documents/[id]/page.tsx
// Dettaglio documento: righe con varianze, anomalie con risoluzione,
// matching manuale verso un ordine, archiviazione.
// =============================================================================

import { summaryFromLines, vatCheckHeadline, vatIssueText, vatKeyLabel } from '@/modules/fiscal/document-vat';
import { toCents } from '@/modules/fiscal/vat';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDocument, getDocumentLinks, getInvoicePriceProposal } from '@/modules/documents/service';
import { documentReturnHref } from '@/modules/activity/decision-queue';
import { requireSession } from '@/modules/identity/service';
import { VERIFICATION_LIMIT_LABEL } from '@/modules/documents/compare';
import { RECEIPT_STATUS_LABELS } from '@/modules/goods-receipts/types';
import type { ReceiptStatus } from '@/lib/database.types';
import { formatUnitPrice } from '@/lib/price-format';
import { ConfirmCopiedLines } from './ConfirmCopiedLines';
import { VatSummaryEditor } from './VatSummaryEditor';
import { listOrders } from '@/modules/ordering/service';
import { getDocumentSignedUrl } from '@/lib/storage';
import { resolveAnomalyAction, archiveDocumentAction } from '@/modules/documents/actions';
import { MatchPanel } from './MatchPanel';
import { InvoicePricesPanel } from './InvoicePricesPanel';
import { isPriceProposalEligible } from '@/modules/documents/invoice-prices';
import { DocumentFactTag } from '@/components/documents/DocumentFactTag';
import {
  DOCUMENT_TYPE_LABELS,
  ANOMALY_TYPE_LABELS,
  LINE_SOURCE_LABELS,
} from '@/modules/documents/types';
import { formatCurrency, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import type { CommercialDocument } from '@/modules/documents/types';

export const metadata: Metadata = { title: 'Documento' };

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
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
  const orders = canWrite && doc.documentStatus !== 'archived'
    ? (await listOrders())
        .filter((o) => o.status !== 'draft' && o.status !== 'cancelled' && (!doc.supplierId || o.supplierId === doc.supplierId))
        .slice(0, 30)
        .map((o) => ({ id: o.id, label: `${o.supplierName} · ${o.orderDate} · ${o.lineItemsCount} righe` }))
    : [];

  const openAnomalies = doc.anomalies.filter((a) => !a.resolved);
  // Collegamenti (best-effort): la pagina resta leggibile se non si caricano.
  const links = await getDocumentLinks(doc.id).catch(() => null);
  const cmp = doc.comparison;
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
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-6">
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
                  <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">€/u</th>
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
                    <td className="px-6 py-3 text-right font-mono">{l.quantity} <span className="text-xs text-ink-muted">{UNIT_SHORT[l.unit]}</span></td>
                    <td className="px-6 py-3 text-right font-mono text-ink-muted">
                      {l.unitPrice !== null ? formatUnitPrice(l.unitPrice, l.unit, { derived: false }) : '—'}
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
                const rows = doc.vatSummary.length > 0
                  ? doc.vatSummary.map((r) => ({ vatRate: r.vatRate, vatNature: r.vatNature, taxable: r.taxable, tax: r.tax }))
                  : summaryFromLines(doc.lines.map((l) => ({ totalCents: l.lineTotal === null ? null : toCents(l.lineTotal), vatRate: l.vatRate, vatNature: l.vatNature })))
                      .map((r) => ({ vatRate: r.vatRate, vatNature: r.vatNature, taxable: r.taxableCents / 100, tax: r.taxCents / 100 }));
                return rows.length === 0 ? (
                  <p className="text-sm text-ink-muted">Nessuna riga ha l’aliquota IVA: questo documento non entra nel riepilogo IVA.</p>
                ) : (
                  <>
                    <table className="w-full text-sm" data-testid="doc-vat-summary">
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
                    </table>
                    <p className="text-xs text-ink-muted">
                      {doc.vatSummary.length > 0 ? 'Riepilogo com’è scritto sul documento.' : 'Riepilogo ricavato dalle righe: il documento non lo riporta.'}
                      {doc.fromEInvoice ? ' Importato dalla fattura elettronica.' : ''}
                    </p>
                  </>
                );
              })()}
              {doc.vatCheck && (
                <div className={doc.vatCheck.status === 'ok' ? 'text-sm text-success-strong' : 'text-sm text-warning-strong'} data-testid="doc-vat-check">
                  <p className="font-semibold">{vatCheckHeadline(doc.vatCheck)}</p>
                  {doc.vatCheck.issues.length > 0 && (
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">{doc.vatCheck.issues.map((i, k) => <li key={k}>{vatIssueText(i)}</li>)}</ul>
                  )}
                </div>
              )}
              {canWrite && !doc.fromEInvoice && (
                <VatSummaryEditor documentId={doc.id} hasSummary={doc.vatSummary.length > 0}
                  initial={doc.vatSummary.filter((r) => r.vatNature === null && [4, 5, 10, 22].includes(r.vatRate)).map((r) => ({ vatRate: r.vatRate, taxable: r.taxable, tax: r.tax }))} />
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
              {(links?.receipts ?? []).map((r) => (
                <div key={r.id} className="flex justify-between items-center" data-testid="doc-link-receipt">
                  <dt className="text-ink-muted">Ricevimento</dt>
                  <dd>
                    <Link href={`/receipts/${r.id}`} className="inline-flex min-h-[44px] items-center text-xs font-semibold text-primary link">
                      {RECEIPT_STATUS_LABELS[r.status as ReceiptStatus] ?? r.status} →
                    </Link>
                  </dd>
                </div>
              ))}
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

          {canWrite && doc.documentStatus !== 'archived' && (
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
