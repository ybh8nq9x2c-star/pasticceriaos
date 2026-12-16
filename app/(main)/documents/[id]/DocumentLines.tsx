import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { printedUnit } from '@/components/documents/DocumentAmounts';
import { LinkPending } from '@/components/ui/LinkPending';
import { FACT_LABELS } from '@/lib/fact-state';
import { formatPriceAmount, formatUnitPrice } from '@/lib/price-format';
import { formatQuantityFull } from '@/lib/units';
import { cn, formatCurrency, UNIT_SHORT } from '@/lib/utils';
import { VERIFICATION_LIMIT_LABEL } from '@/modules/documents/compare';
import type { ReadingDetail, RecordedLine } from '@/modules/documents/reading-detail';
import { LINE_SOURCE_LABELS, type CommercialDocument, type DocumentLine } from '@/modules/documents/types';
import { vatKeyLabel } from '@/modules/fiscal/document-vat';
import { vatRateLabel } from '@/modules/fiscal/vat';
import { ConfirmCopiedLines } from './ConfirmCopiedLines';

const panel = 'min-w-0 scroll-mt-24 rounded-xl border border-border bg-surface-2';
const title = 'text-lg font-bold text-ink';

function LineQuantity({ line }: { line: DocumentLine }) {
  if (line.quantity !== null && line.unit !== null) {
    return <>{formatQuantityFull(line.quantity)} <span className="text-xs text-ink-muted">{UNIT_SHORT[line.unit]}</span></>;
  }
  const printed = line.docQuantity ?? line.quantity;
  return <>
    {printed !== null && <span className="tnum">{formatQuantityFull(printed)} {line.docUnit ?? line.unit}</span>}
    <span className="block font-sans text-xs text-warning-strong">{FACT_LABELS.to_verify}</span>
  </>;
}

function ReadProduct({ line, position }: { line: RecordedLine; position: number }) {
  return (
    <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
      <span className="mr-1 font-normal text-ink-muted">Riga {position}</span>{' '}
      {line.code && <><span className="mr-1 tnum text-xs text-ink-muted">{line.code}</span>{' '}</>}
      {line.description}
    </p>
  );
}

/** I numeri di riga appartengono alla lettura. Abbinamenti successivi possono riordinare la tabella del documento. */
export function DocumentReading({ detail }: { detail: ReadingDetail }) {
  const changed = detail.lines.flatMap((line, i) => line.conversion || line.corrected ? [{ line, position: i + 1 }] : []);
  const origin = { description: 'Formato letto nella descrizione', history: 'Formato già usato per questo articolo', operator: 'Formato indicato in chat' };
  return (
    <section className="min-w-0 rounded-xl border border-border bg-surface-2" data-testid="doc-reading">
      {changed.length > 0 && (
        <div className="border-b border-divider">
          <h2 className="px-4 pt-4 text-lg font-bold text-ink sm:px-5">Conversioni e correzioni</h2>
          <ul className="divide-y divide-divider">
            {changed.map(({ line, position }) => {
              const conversion = line.conversion;
              const sourceQuantity = line.cells?.quantity;
              return (
                <li key={position} className="space-y-1 px-4 py-3 sm:px-5" data-testid="doc-reading-change">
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
        <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-primary sm:px-5">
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
              <li key={i} className="space-y-2 px-4 py-4 sm:px-5" data-testid="doc-reading-line">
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


const limitExplanation = {
  order_copy: 'Controlla quantità e prezzi sul documento originale. Conferma solo se tutte le righe coincidono. Se trovi differenze, registra il documento con i dati corretti.',
  unmatched_lines: 'Verifica i prodotti e scegli l’ordine corretto. Chiudere le segnalazioni lascia invariate le righe.',
  received_differs: 'Controlla se manca un carico in magazzino o un altro DDT. Il confronto si aggiorna quando registri l’arrivo o archivi l’altro DDT.',
  partial_reading: 'La lettura si è interrotta o manca parte del foglio. Il confronto riguarda solo le righe leggibili.',
};

export function Comparison({ doc, canWrite }: { doc: CommercialDocument; canWrite: boolean }) {
  const cmp = doc.comparison;
  if (!cmp || (!cmp.limit && !cmp.figures.length && !cmp.notes.length)) return null;
  return (
    <section id="confronto" aria-labelledby="titolo-confronto" className={panel} data-testid="doc-comparison" data-limit={cmp.limit ?? ''}>
      <div className="space-y-1 px-4 py-3 sm:px-5">
        <h2 className={title} id="titolo-confronto">Ordinato, ricevuto, documentato</h2>
        <p className="text-xs text-ink-muted">Il ricevuto viene dai carichi di magazzino. Le quantità sono espresse nell’unità dell’ordine.</p>
      </div>
      {cmp.limit && (
        <div className="space-y-1 border-y border-warning-soft bg-warning-light px-4 py-3 sm:px-5" data-testid="doc-verification-limit">
          <p className="font-semibold text-warning-strong">{VERIFICATION_LIMIT_LABEL[cmp.limit]}</p>
          <p className="text-xs text-ink">{limitExplanation[cmp.limit]}</p>
          {cmp.limit === 'order_copy' && doc.documentStatus !== 'archived' && <ConfirmCopiedLines documentId={doc.id} canWrite={canWrite} />}
        </div>
      )}
      {!!cmp.notes.length && (
        <ul className="space-y-2 border-t border-divider px-4 py-3 text-sm sm:px-5" data-testid="doc-comparison-notes">
          {cmp.notes.map((note, i) => <li key={i}>{note}</li>)}
        </ul>
      )}
      {!!cmp.figures.length && (
        <div className="overflow-x-auto">
          <table aria-label="Quantità nell’unità dell’ordine" className="w-full text-sm max-sm:block sm:table-fixed" data-testid="doc-comparison-table">
            <thead className="border-y border-divider bg-surface-offset text-right text-xs text-ink-muted max-sm:sr-only">
              <tr>
                <th scope="col" className="w-[32%] px-4 py-2 text-left">Prodotto</th>
                {['Ordinato', 'Ricevuto', 'Documentato'].map(label => <th key={label} scope="col" className="px-3 py-2">{label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-divider max-sm:block">
              {cmp.figures.map(f => (
                <tr key={f.orderLineItemId} data-testid="doc-comparison-row"
                  className="max-sm:grid max-sm:grid-cols-3 max-sm:gap-2 max-sm:border-t max-sm:border-divider max-sm:p-4">
                  <th scope="row" className="text-left font-semibold max-sm:col-span-full sm:px-4 sm:py-3">{f.name}</th>
                  {([['Ordinato', f.ordered], ['Ricevuto', f.received], ['Documentato', f.documented]] as const).map(([label, amount]) => (
                    <td key={label} className="tnum min-w-0 align-top sm:px-3 sm:py-3 sm:text-right">
                      <span className="block text-xs text-ink-muted sm:hidden" aria-hidden>{label}</span>
                      {formatQuantityFull(amount)} <span className="text-xs text-ink-muted">{UNIT_SHORT[f.unit]}</span>
                      {label === 'Documentato' && f.documentedElsewhere > 0 && (
                        <span className="block text-xs text-ink-muted">+ {formatQuantityFull(f.documentedElsewhere)} {UNIT_SHORT[f.unit]} su altri documenti</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const variance = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 8 });

function priceDifference(delta: number | null, mismatch: boolean) {
  if (delta === null) return '—';
  if (Math.abs(delta) < 1e-8) return <span className="text-success-strong">0</span>;
  return <span className={mismatch ? 'text-warning-strong' : 'text-ink-muted'}>
    {delta > 0 ? '+' : '−'}€{variance.format(Math.abs(delta))}
  </span>;
}

export function DocumentLines({ doc }: { doc: CommercialDocument }) {
  const priceMismatch = doc.anomalies.some(a => !a.resolved && a.anomalyType === 'price_mismatch');
  const showDiff = !!doc.purchaseOrderId || doc.lines.some(l => l.quantityVariance !== null || l.priceVariance !== null);
  const columns = cn('grid min-w-0 items-baseline gap-2 px-4 sm:px-5',
    showDiff ? 'md:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))]' : 'md:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]');
  const names = ['Quantità', 'Prezzo unitario', 'Diff. quantità', 'Diff. prezzo'];
  return (
    <section className={panel} aria-labelledby="titolo-righe" id="righe">
      <div className="space-y-1 px-4 py-3 sm:px-5">
        <h2 id="titolo-righe" className={title}>Righe documento ({doc.lines.length})</h2>
        {showDiff && <p className="text-xs text-ink-muted">Le differenze si riferiscono all’unità dell’ordine.</p>}
      </div>
      {doc.lines.length === 0 ? <p className="px-4 pb-4 text-sm text-ink-muted sm:px-5">Nessuna riga registrata.</p> : <>
        <div aria-hidden className={cn(columns, 'hidden border-y border-divider bg-surface-offset py-2 text-right text-xs font-semibold text-ink-muted md:grid')}>
          <span className="text-left">Descrizione</span>
          {names.slice(0, showDiff ? 4 : 2).map(name => <span key={name}>{name}</span>)}
        </div>
        <ul className="divide-y divide-divider max-md:border-t max-md:border-divider">
          {doc.lines.map(l => {
            const unmatched = !l.orderLineItemId && !!doc.purchaseOrderId;
            const cells = [
              <LineQuantity key="quantity" line={l} />,
              l.unitPrice !== null && l.unit !== null ? formatUnitPrice(l.unitPrice, l.unit, { derived: false }) : '—',
              l.quantityVariance === null ? '—' :
                <span key="difference" className={l.quantityVariance ? 'text-warning-strong' : 'text-success-strong'}>
                  {l.quantityVariance > 0 ? '+' : ''}{formatQuantityFull(l.quantityVariance)}
                </span>,
              priceDifference(l.priceVariance, priceMismatch),
            ];
            return (
              <li key={l.id} className={cn(columns, 'py-3', unmatched && 'bg-warning-light')}>
                <div className="min-w-0">
                  {l.ingredientProductId ? (
                    <Link href={`/inventory/scheda/materia/${l.ingredientProductId}`} prefetch={false}
                      className="link relative inline-flex min-h-11 items-center gap-1 font-semibold">
                      <span>{l.description}</span><ChevronRight size={16} aria-hidden className="shrink-0" /><LinkPending />
                    </Link>
                  ) : <p className="font-semibold">{l.description}</p>}
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
                    <span data-testid="doc-line-source" data-source={l.source}>{LINE_SOURCE_LABELS[l.source]}</span>
                    {l.vatRate !== null && <span data-testid="doc-line-vat">{vatKeyLabel(l.vatRate, l.vatNature)}</span>}
                  </div>
                  {unmatched && <span className="text-xs font-semibold text-warning-strong">Nessuna riga corrispondente nell’ordine</span>}
                </div>
                <dl className="grid grid-cols-2 gap-2 md:contents">
                  {cells.slice(0, showDiff ? 4 : 2).map((cell, index) => (
                    <div className="min-w-0 md:text-right" key={names[index]}>
                      <dt className="text-xs text-ink-muted md:sr-only">{names[index]}</dt>
                      <dd className="tnum text-sm" data-testid={index === 0 ? 'doc-line-quantity' : undefined}>{cell}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            );
          })}
        </ul>
      </>}
    </section>
  );
}
