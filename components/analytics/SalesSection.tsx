// =============================================================================
// components/analytics/SalesSection.tsx — le vendite in Analytics (ADR 015).
//
// Una barra per GIORNO del periodo scelto (aggregati dell'intero periodo
// calcolati nel database: sales_daily), la tabella equivalente, i prodotti più
// venduti e, aprendo un giorno, gli scontrini che lo compongono (paginati a
// parte: la lista non entra mai nei totali).
//
// Regole di lettura (modules/sales/coverage):
//   • il valore è quello degli scontrini, al netto degli annulli: NON è un
//     incasso, perché i pagamenti non sono fra i dati ricevuti;
//   • un giorno senza dati dalla cassa non è zero: non ha barra, ha un segno;
//   • quantità e importi stanno in colonne separate, mai sullo stesso asse.
// =============================================================================
import Link from 'next/link';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { SalesTabs } from '@/components/sales/SalesTabs';
import { formatCurrency } from '@/lib/utils';
import type { ReactNode } from 'react';
import type { DemandAnalytics } from '@/modules/sales/demand';
import type { DaySale, TopProduct } from '@/modules/sales/analytics';
import {
  COVERAGE_LABEL, coverageDetail, isUnknown,
  type DayCoverage, type PeriodComparison, type SalesDay, type SalesPeriodSummary, type SalesRegime,
} from '@/modules/sales/coverage';
import { periodQuery, type AnalyticsPeriod } from '@/modules/sales/period';

export const RECEIPTS_PER_PAGE = 50;

const linkClass = 'inline-flex min-h-[44px] max-w-full items-center break-words text-sm font-semibold text-primary link';
const euro = (n: number) => `€${formatCurrency(n)}`;
const receiptsLabel = (n: number) => `${formatQuantity(n)} ${n === 1 ? 'scontrino' : 'scontrini'}`;
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const longFormat = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortFormat = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
const weekdayFormat = new Intl.DateTimeFormat('it-IT', { weekday: 'narrow', timeZone: 'UTC' });
const clockFormat = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
const longDay = (day: string) => longFormat.format(at(day));
const shortDay = (day: string) => shortFormat.format(at(day));
const weekdayInitial = (day: string) => weekdayFormat.format(at(day)).toUpperCase();
const clock = (iso: string) => clockFormat.format(new Date(iso));

/** Segno e stile di ogni copertura: mai il solo colore. */
const COVERAGE_MARK: Record<DayCoverage, { mark: string; bar: string; badge: BadgeVariant }> = {
  complete: { mark: '=', bar: 'bg-primary', badge: 'success' },
  manual: { mark: 'M', bar: 'bg-primary', badge: 'neutral' },
  unverified: { mark: '≈', bar: 'bg-primary/60', badge: 'info' },
  open: { mark: '…', bar: 'bg-primary/40', badge: 'info' },
  incomplete: { mark: '!', bar: 'bg-warning', badge: 'warning' },
  no_data: { mark: '?', bar: '', badge: 'danger' },
};

/** Il valore di un giorno, detto a parole: è anche l'etichetta della barra. */
function dayValueText(d: SalesDay): string {
  if (isUnknown(d)) return 'valore non noto';
  return `${euro(d.netAmount)} al netto degli annulli, ${receiptsLabel(d.receipts)}`;
}

function Metric({ label, value, note, testId }: { label: string; value: string; note?: string; testId: string }) {
  return (
    <div className="min-w-0 space-y-1" data-testid={testId}>
      <dt className="break-words text-xs font-semibold text-ink-muted">{label}</dt>
      <dd className={'break-words font-mono font-semibold text-ink tnum '+(testId==='sales-total-units'?'text-lg':'text-3xl')}>{value}</dd>
      {note && <dd className="break-words text-xs text-ink-muted">{note}</dd>}
    </div>
  );
}

export interface SalesSectionProps {
  period: AnalyticsPeriod;
  days: SalesDay[];
  summary: SalesPeriodSummary;
  comparison: PeriodComparison | null;
  ranking: ReactNode;
  pos: ReactNode;
  units: {unit:string;quantity:number}[]|null;
  regime: { regime: SalesRegime; since: string | null; posVerified: boolean } | null;
  canWrite: boolean;
  /** Il giorno aperto e i suoi scontrini (una pagina). */
  detail: { day: SalesDay; sales: DaySale[] | null; page: number } | null;
}

export function SalesSection({ period, days, summary, comparison, ranking, units, pos, regime, canWrite, detail }: SalesSectionProps) {
  const max = Math.max(0, ...days.filter((d) => !isUnknown(d)).map((d) => d.netAmount));
  const present = [...new Set(days.map((d) => d.coverage))];
  const isPos = regime?.regime === 'pos';
  const unknownDays = days.filter(isUnknown).length;
  // Con tutti i giorni senza dati un totale «€0,00» sarebbe una bugia: non si mostra.
  const allUnknown = days.length > 0 && unknownDays === days.length;
  const pending = days.reduce((n, d) => n + d.pendingEvents + (d.pendingReturns ?? 0), 0);
  const dense = days.length > 14;
  return (
    <section id="vendite" data-testid="analytics-block-vendite" aria-labelledby="analytics-sales" className="scroll-mt-20 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="analytics-sales" className="text-xl font-semibold text-ink">Vendite</h2>
        <p className="text-xs text-ink-muted" data-testid="sales-regime">
          {regime === null ? 'Regime delle vendite non leggibile'
            : isPos ? 'Fonte: scontrini della cassa (regime POS). Nessuna vendita si inserisce a mano.'
              : 'Fonte: vendite inserite a mano (regime manuale).'}
        </p>
      </div>

      <SalesTabs active="overview" />

      {/* Totali del periodo, sempre insieme alle loro avvertenze. */}
      <dl className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-surface-2 p-4 sm:grid-cols-3">
        <Metric testId="sales-total-amount" label="Valore degli scontrini, al netto degli annulli"
          value={allUnknown ? '—' : euro(summary.netAmount)}
          note={allUnknown ? 'Nessun giorno del periodo ha dati: il valore non è noto'
            : summary.reversedReceipts > 0 ? `${euro(summary.grossAmount)} lordi − ${euro(summary.reversedAmount)} annullati` : 'Nessun annullo nel periodo'} />
        <Metric testId="sales-total-receipts" label="Scontrini" value={allUnknown ? '—' : formatQuantity(summary.receipts)}
          note={summary.reversedReceipts > 0 ? `di cui ${formatQuantity(summary.reversedReceipts)} annullati` : undefined} />
        <Metric testId="sales-total-units" label="Quantità vendute" value={allUnknown || !units?.length ? '—' : units.map(u=>formatQuantity(u.quantity)+' '+u.unit).join(' · ')}
          note="Annulli esclusi. Le unità diverse restano separate."  />
      </dl>
      <p className="text-xs text-ink-muted">
        È il valore degli scontrini, non l’incasso: i pagamenti non sono fra i dati ricevuti dalla cassa.
      </p>
      {summary.caveats.length > 0 ? (
        <p role="note" data-testid="sales-caveats" className="rounded-xl border border-warning-soft bg-warning-light/40 px-4 py-3 text-sm text-ink">
          <strong className="font-semibold">Dato non definitivo.</strong> {summary.caveats.join('; ')}.
        </p>
      ) : days.length > 0 && (
        <p data-testid="sales-caveats-none" className="text-sm text-ink-muted">Tutti i giorni del periodo sono verificati.</p>
      )}
      {comparison && (
        <p data-testid="sales-comparison" className="text-sm text-ink">
          {comparison.deltaAmount !== null && (
            <strong className="font-mono font-semibold tnum">
              {comparison.deltaAmount >= 0 ? '+' : '−'}{euro(Math.abs(comparison.deltaAmount))}
              {comparison.deltaPercent !== null && ` (${comparison.deltaPercent >= 0 ? '+' : '−'}${formatQuantity(Math.abs(comparison.deltaPercent))}%)`}{' '}
            </strong>
          )}
          <span className="text-ink-muted">{comparison.note}</span>
        </p>
      )}

      {/* Grafico: una barra per giorno. Ogni barra apre il giorno. */}
      <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h3 id="sales-chart-title" className="text-base font-semibold text-ink">Valore degli scontrini per giorno</h3>
          <p className="text-xs text-ink-muted">Al netto degli annulli · scala da €0 a {euro(max)}</p>
        </div>
        {/* direction rtl sul contenitore: su telefono lo scorrimento parte dai giorni più recenti. */}
        <div className="overflow-x-auto [direction:rtl]" tabIndex={0} role="group" aria-labelledby="sales-chart-title">
          <ol data-testid="sales-chart" className={`flex h-56 items-stretch gap-1 [direction:ltr] ${dense ? 'min-w-max md:fine:min-w-0' : ''}`}>
            {days.map((d) => {
              const style = COVERAGE_MARK[d.coverage];
              const unknown = isUnknown(d);
              const height = unknown || max <= 0 ? 0 : Math.max(d.netAmount > 0 ? 2 : 0, Math.round((100 * d.netAmount) / max));
              const selected = detail?.day.day === d.day;
              return (
                <li key={d.day} className={`flex min-w-[44px] flex-1 ${dense ? 'md:fine:min-w-0' : ''}`}>
                  <Link href={`/analytics${periodQuery(period, { giorno: d.day })}#giorno`} scroll={false}
                    data-testid="sales-bar" data-day={d.day} data-coverage={d.coverage} data-amount={unknown ? '' : d.netAmount.toFixed(2)}
                    aria-current={selected ? 'true' : undefined}
                    aria-label={`${longDay(d.day)}: ${dayValueText(d)}. ${COVERAGE_LABEL[d.coverage]}.`}
                    title={`${shortDay(d.day)} · ${dayValueText(d)} · ${COVERAGE_LABEL[d.coverage]}`}
                    className={`group flex w-full flex-col rounded-md px-0.5 pb-1 hover:bg-surface-offset focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${selected ? 'bg-surface-offset' : ''}`}>
                    <span aria-hidden="true" className="relative flex-1">
                      {unknown
                        ? <span className="absolute inset-x-0 bottom-0 top-1 rounded-t border border-dashed border-border" />
                        : <span className={`absolute inset-x-0 bottom-0 rounded-t ${style.bar}`} style={{ height: `${height}%` }} />}
                    </span>
                    <span aria-hidden="true" className="mt-1 block text-center font-mono text-micro leading-tight text-ink-muted tnum">
                      <span className={`block font-semibold ${d.coverage === 'incomplete' || d.coverage === 'no_data' ? 'text-warning-strong' : 'text-ink-muted'}`}>{style.mark}</span>
                      {d.day.slice(8)}
                      <span className="block">{weekdayInitial(d.day)}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </div>
        <ul data-testid="sales-chart-legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
          {present.map((c) => (
            <li key={c}><span aria-hidden="true" className="font-mono font-semibold text-ink">{COVERAGE_MARK[c].mark}</span> {COVERAGE_LABEL[c]}</li>
          ))}
        </ul>
        {unknownDays > 0 && (
          <p className="text-xs text-ink-muted">
            I giorni con «?» non hanno barra: dalla cassa non è arrivato nulla, e questo non significa che non si sia venduto.
          </p>
        )}

        {/* Tabella equivalente: gli stessi giorni, gli stessi numeri, leggibili senza il grafico. */}
        <details data-testid="sales-days-disclosure" open={!dense} className="rounded-xl border border-border">
          <summary className="min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-semibold text-primary hover:bg-surface-offset">
            Tabella dei giorni ({days.length})
          </summary>
          <div className="overflow-x-auto border-t border-divider">
            <table data-testid="sales-days-table" className="w-full min-w-[36rem] text-sm">
              <caption className="sr-only">Vendite per giorno, {period.label.toLowerCase()}: scontrini, annulli, valore al netto degli annulli, unità e copertura</caption>
              <thead className="bg-surface-offset text-left text-xs text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Giorno</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Scontrini</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Annullati</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Valore netto</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Unità collegate / di cassa</th>
                  <th scope="col" className="px-3 py-2 font-medium">Copertura</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {days.map((d) => {
                  const unknown = isUnknown(d);
                  return (
                    <tr key={d.day} data-testid="sales-day-row" data-day={d.day} data-coverage={d.coverage}>
                      <th scope="row" className="px-3 text-left font-normal">
                        <Link href={`/analytics${periodQuery(period, { giorno: d.day })}#giorno`} scroll={false}
                          className="inline-flex min-h-[44px] items-center font-semibold capitalize text-primary link">
                          {shortDay(d.day)}
                        </Link>
                      </th>
                      <td className="px-3 text-right font-mono tnum">{unknown ? '—' : formatQuantity(d.receipts)}</td>
                      <td className="px-3 text-right font-mono tnum">{unknown ? '—' : formatQuantity(d.reversedReceipts)}</td>
                      <td className="px-3 text-right font-mono tnum" data-testid="sales-day-amount">{unknown ? 'non noto' : euro(d.netAmount)}</td>
                      <td className="px-3 text-right font-mono tnum">{unknown ? '—' : formatQuantity(d.unitsLinked) + ' / ' + formatQuantity(d.unitsUnlinked)}</td>
                      <td className="px-3"><Badge variant={COVERAGE_MARK[d.coverage].badge} size="sm">{COVERAGE_LABEL[d.coverage]}</Badge></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      {detail && <DayDetail period={period} detail={detail} />}

      {ranking}
      {pos}

      <div className="flex flex-wrap gap-x-5">
        <Link href="/sales/inbox" className={linkClass} data-testid="sales-inbox-link">
          Scontrini della cassa{pending > 0 ? ` · ${formatQuantity(pending)} da sistemare nel periodo` : ''}
        </Link>
        <Link href="/customers" className={linkClass}>Prenotazioni e ritiri</Link>
        {regime && !isPos && canWrite && <Link href="/sales/new" className={linkClass} data-testid="sales-manual-link">Registra una vendita a mano</Link>}
      </div>
    </section>
  );
}

function DayDetail({ period, detail }: { period: AnalyticsPeriod; detail: NonNullable<SalesSectionProps['detail']> }) {
  const { day: d, sales, page } = detail;
  const unknown = isUnknown(d);
  const pages = Math.max(1, Math.ceil(d.receipts / RECEIPTS_PER_PAGE));
  return (
    <section id="giorno" data-testid="sales-day-detail" data-day={d.day} aria-labelledby="sales-day-title"
      className="scroll-mt-20 space-y-3 rounded-xl border border-primary-soft bg-surface-2 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="sales-day-title" className="text-base font-semibold capitalize text-ink">{longDay(d.day)}</h3>
        <Link href={`/analytics${periodQuery(period)}${period.key === '30g' ? '?' : '&'}vista=conti#vendite`} scroll={false} className={linkClass}>Chiudi il giorno</Link>
      </div>
      <p data-testid="sales-day-coverage" className="text-sm text-ink">
        <Badge variant={COVERAGE_MARK[d.coverage].badge} size="sm">{COVERAGE_LABEL[d.coverage]}</Badge>{' '}
        <span className="text-ink-muted">{coverageDetail(d)}</span>
      </p>
      {!unknown && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-ink-muted">Scontrini</dt><dd className="font-mono font-semibold tnum">{formatQuantity(d.receipts)}</dd></div>
          <div><dt className="text-xs text-ink-muted">Valore lordo</dt><dd className="font-mono font-semibold tnum">{euro(d.grossAmount)}</dd></div>
          <div><dt className="text-xs text-ink-muted">Annullati</dt><dd className="font-mono font-semibold tnum">{formatQuantity(d.reversedReceipts)} · {euro(d.reversedAmount)}</dd></div>
          <div><dt className="text-xs text-ink-muted">Valore netto</dt><dd className="font-mono font-semibold tnum" data-testid="sales-day-net">{euro(d.netAmount)}</dd></div>
        </dl>
      )}
      {d.closureReceipts !== null && (
        <p data-testid="sales-day-closure" className="text-xs text-ink-muted">
          Chiusura della cassa: {receiptsLabel(d.closureReceipts)}{d.closureAmount !== null ? `, ${euro(d.closureAmount)}` : ''}.
          {d.missingReceipts !== null && d.missingReceipts > 0 && (
            <strong className="text-warning-strong"> Ne mancano {formatQuantity(d.missingReceipts)}: vanno recuperati dalla cassa, non riscritti a mano.</strong>
          )}
        </p>
      )}
      {d.amountMissing > 0 && (
        <p className="text-xs text-warning-strong">{receiptsLabel(d.amountMissing)} senza importo: {d.amountMissing === 1 ? 'non è compreso' : 'non sono compresi'} nel valore.</p>
      )}
      {d.pendingEvents > 0 && (
        <p className="text-sm text-ink">
          {receiptsLabel(d.pendingEvents)} {d.pendingEvents === 1 ? 'è arrivato dalla cassa ma non è registrato' : 'sono arrivati dalla cassa ma non sono registrati'}.{' '}
          <Link href="/sales/inbox?tab=failed" className={linkClass}>Sistemali dagli scontrini della cassa</Link>
        </p>
      )}

      {sales === null ? <p className="text-sm text-warning-strong">Non posso elencare gli scontrini di questo giorno.</p>
        : d.receipts === 0 ? <p className="text-sm text-ink-muted">Nessuno scontrino ricevuto per questo giorno.</p>
          : (
            <>
              <h4 className="text-sm font-semibold text-ink">
                Scontrini del giorno{pages > 1 ? ` · pagina ${page} di ${pages}` : ''}
              </h4>
              <ul data-testid="sales-day-receipts" className="divide-y divide-divider">
                {sales.map((s) => {
                  const cancelled = s.status === 'reversed' || s.status === 'void';
                  return (
                    <li key={s.id}>
                      <Link href={`/sales/${s.id}`} data-testid="sales-day-receipt"
                        className="grid min-h-[44px] grid-cols-[4rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-md py-2 hover:bg-surface-offset">
                        <span className="font-mono text-sm text-ink-muted tnum">{clock(s.soldAt)}</span>
                        <span className="min-w-0 break-all font-mono text-sm text-primary">
                          {s.externalSaleId}
                          <span className="block break-words font-sans text-xs text-ink-muted">
                            {s.source === 'manual' ? 'Inserita a mano' : s.externalStoreId ? `Cassa ${s.externalStoreId}` : 'Cassa'}
                            {cancelled && ' · annullato'}{s.status === 'unlinked' && ' · da collegare'}{s.status === 'partially_linked' && ' · collegato in parte'}
                          </span>
                        </span>
                        <span className={`text-right font-mono text-sm tnum ${cancelled ? 'text-ink-muted line-through' : 'text-ink'}`}>
                          {s.totalAmount === null ? 'importo non comunicato' : euro(s.totalAmount)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {pages > 1 && (
                <nav aria-label="Pagine degli scontrini" className="flex flex-wrap items-center gap-x-5" data-testid="sales-day-pages">
                  {page > 1 && <Link href={`/analytics${periodQuery(period, { giorno: d.day, pagina: page - 1 })}#giorno`} scroll={false} className={linkClass}>← Precedenti</Link>}
                  <span className="text-xs text-ink-muted">
                    {formatQuantity((page - 1) * RECEIPTS_PER_PAGE + 1)}–{formatQuantity(Math.min(page * RECEIPTS_PER_PAGE, d.receipts))} di {formatQuantity(d.receipts)}
                  </span>
                  {page < pages && <Link href={`/analytics${periodQuery(period, { giorno: d.day, pagina: page + 1 })}#giorno`} scroll={false} className={linkClass}>Successivi →</Link>}
                </nav>
              )}
            </>
          )}
    </section>
  );
}

export function SalesRanking({ period, target, top, history }: {
  period: AnalyticsPeriod;
  target: string;
  top: TopProduct[] | null;
  history: DemandAnalytics | null;
}) {
  const byRecipe = new Map(history?.rows.map(r=>[r.recipeId,r]));
  function averageLine(product:TopProduct) {
    if (!product.recipeId || product.unit!=='pz') return null;
    const r = byRecipe.get(product.recipeId);
    if(!r) return <span className="block text-xs text-ink-muted">Storico non disponibile</span>;
    return <span className="block text-xs text-ink-muted">
      {r.weighted === null ? 'Storico insufficiente' : 'Media ponderata · '+formatQuantity(r.weighted)+' pz'}
      {' · '}{r.validDays} giorni validi
    </span>;
  }

  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-2 p-4 sm:p-5" data-testid="sales-top-products">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h3 className="text-base font-semibold text-ink">Prodotti più venduti</h3>
        <Link className={linkClass} href={'/analytics?vista=produzione&ordine=ponderata&dal='+period.from+'&al='+period.to+'&produci='+target}>Confronta le medie ponderate</Link>
      </div>
      <p className="text-xs text-ink-muted">Quantità per unità di vendita, esclusi gli annulli. Confronta solo righe con la stessa unità.</p>
      <p className="text-xs text-ink-muted">La media riguarda le vendite al banco, esclusi i ritiri, nei giorni confrontabili con {longDay(target)}.</p>
      {top === null ? <p className="text-sm text-warning-strong">Non posso dire quali prodotti si vendono di più.</p>
        : top.length === 0 ? <p className="text-sm text-ink-muted">Nessuna riga di vendita negli scontrini del periodo.</p>
          : (
            <ol className="divide-y divide-divider">
              {top.map((p, i) => (
                <li key={`${p.recipeId ?? 'x'}-${p.productName}-${p.unit}`} className="grid min-h-[44px] grid-cols-[1.4rem_minmax(0,1fr)_minmax(0,35%)] items-center gap-x-3 py-2 bigtext:grid-cols-[2rem_minmax(0,1fr)]" data-testid="sales-top-row">
                  <span className="font-mono text-xs text-ink-muted tnum">{i + 1}</span>
                  <span className="min-w-0 break-words text-sm">
                    {p.recipeId
                      ? <Link href={`/recipes/${p.recipeId}`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">{p.productName}</Link>
                      : <span className="font-semibold text-ink">{p.productName}</span>}
                    {averageLine(p)}
                    {!p.linked && <span className="block text-xs text-warning-strong">Non collegato a una ricetta: il banco non è stato scalato</span>}
                  </span>
                  {/* col testo molto grande la quantità va sotto il nome, che altrimenti finisce schiacciato sotto di lei */}
                  <span className="text-right text-xs text-ink-muted bigtext:col-start-2 bigtext:text-left">
                    <strong className="block font-mono text-sm text-ink tnum">{formatQuantity(p.quantity)} {p.unit}</strong>
                    in {receiptsLabel(p.receipts)}
                  </span>
                </li>
              ))}
            </ol>
          )}
    </div>
  );
}
