// =============================================================================
// app/(main)/inventory/ritiri/page.tsx — «Quante torte per sabato?» (V3, PB-06) e «Ho coperto i ritiri?».
// Data ESPLICITA (selettore giorno + scorciatoie con la data scritta), quantità
// per prodotto e stato delle prenotazioni cliente di quel giorno. Fonte:
// `customer_orders` + `customer_order_items` (RLS per org). Niente LLM.
// Copertura dal piano: la stessa ripartizione della chat (production.getPickupCoverage, pickup-coverage.ts),
// per fascia, con pianificato / prodotto / destinato / pronto / ritirato distinti; `?fino=HH:MM` limita alle
// fasce fino a quell'ora (la mattina = fino alle 12). «Simula N dosi in più» apre la simulazione del piano.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { ZodError } from 'zod';
import { getPickupSummary } from '@/modules/customers/service';
import { getPickupCoverage } from '@/modules/production/service';
import { MORNING_UNTIL, coverageAnswer, hourLabel, type CoverageSlot, type PickupCoverage } from '@/modules/production/pickup-coverage';
import { formatDate } from '@/modules/whatsapp/language';
import { ButtonLink } from '@/components/ui/Button';
import { PICKUP_STATUS_ORDER, addDays, longDateLabel, nextWeekday } from '@/modules/customers/pickup-summary';
import { CUSTOMER_ORDER_STATUS_LABELS } from '@/modules/customers/types';
import { romeToday } from '@/modules/inventory/answer';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { cn } from '@/lib/utils';
import type { CustomerOrderStatus } from '@/lib/database.types';

export const metadata: Metadata = { title: 'Ritiri per giorno' };

/** Per i ritiri «Consegnato» si legge come «Ritirato». */
const PICKUP_LABEL: Record<CustomerOrderStatus, string> = {
  ...CUSTOMER_ORDER_STATUS_LABELS,
  delivered: 'Ritirato',
};

const STATUS_TONE: Partial<Record<CustomerOrderStatus, string>> = {
  pending: 'text-warning-strong',
  ready: 'text-success-strong',
  delivered: 'text-ink-muted',
};

const UNTIL = /^([01]\d|2[0-3]):[0-5]\d$/u;

function slotTone(s: CoverageSlot): string {
  if (s.missing === null) return 'text-ink-muted';
  return s.missing > 0 ? 'text-warning-strong' : 'text-success-strong';
}

function slotOutcome(s: CoverageSlot): string {
  if (s.missing === null) return 'non so';
  if (s.customers.every((c) => c.status === 'delivered')) return 'ritirato';
  return s.missing > 0 ? `ne mancano ${formatQuantity(s.missing)}${s.customers.length > 1 ? ` su ${formatQuantity(s.booked)}` : ''}` : 'coperto';
}

export default async function PickupsPage(props: { searchParams: Promise<{ data?: string; fino?: string }> }) {
  const { data, fino } = await props.searchParams;
  const until = fino && UNTIL.test(fino) ? fino : null;
  const today = romeToday(new Date());
  const saturday = nextWeekday(today, 6);
  const date = data ?? saturday;

  let invalid = false;
  let res: Awaited<ReturnType<typeof getPickupSummary>> | null = null;
  let coverage: PickupCoverage | null = null;
  let coverageUnreadable = false;
  try {
    res = await getPickupSummary(date);
  } catch (e) {
    if (e instanceof ZodError) invalid = true;
    else throw e;
  }
  if (res) {
    // Una lettura non riuscita del piano non è «tutto coperto»: lo si dice.
    coverage = await getPickupCoverage({ date, until }).catch(() => { coverageUnreadable = true; return null; });
  }
  const answer = coverage ? coverageAnswer(coverage, (iso) => formatDate(iso, today)) : null;
  const simulateHref = answer?.offer
    ? `/production/simula?data=${answer.offer.planDate}&r=${answer.offer.items.map((i) => Number.isInteger(i.batchCount) ? `${i.recipeId}.${i.batchCount * i.piecesPerBatch}p` : `${i.recipeId}.${i.batchCount}b`).join(',')}${answer.offer.existing ? `&m=${answer.offer.existing}` : ''}`
    : null;

  const shortcuts = [
    { label: 'Oggi', date: today },
    { label: 'Domani', date: addDays(today, 1) },
    { label: 'Sabato', date: saturday },
  ];

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <PageHeader
        title="Quante torte per…?"
        subtitle="Pezzi prenotati dai clienti per il giorno scelto, divisi per stato della prenotazione."
        backHref="/customers"
        backLabel="Ordini cliente"
      />

      <form method="get" className="flex flex-wrap items-end gap-2" data-testid="pickups-date">
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink-muted">
          Giorno del ritiro
          <input
            type="date"
            name="data"
            defaultValue={invalid ? saturday : date}
            required
            className="h-11 rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink"
          />
        </label>
        <button type="submit" className="inline-flex items-center justify-center h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover">
          Mostra
        </button>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Scorciatoie giorno">
          {shortcuts.map((s) => (
            <Link
              key={s.label}
              href={`/inventory/ritiri?data=${s.date}`}
              className={cn(
                'inline-flex h-11 items-center rounded-xl border px-3 text-sm font-semibold',
                s.date === date ? 'border-primary-soft bg-primary-light text-primary' : 'border-border bg-surface-2 text-ink',
              )}
            >
              {s.label} {s.date.slice(8, 10)}/{s.date.slice(5, 7)}
            </Link>
          ))}
        </div>
      </form>

      {invalid && <p role="alert" className="text-sm text-warning-strong">Data non valida: scegli un giorno dal calendario.</p>}

      {res && (
        <>
          <section className="rounded-xl border border-border bg-surface-2 p-5" data-testid="pickups-answer">
            <p className="text-xs font-semibold text-ink-muted">Ritiri di {longDateLabel(res.summary.date)}</p>
            {res.summary.orderCount === 0 ? (
              <p className="mt-1 text-xl font-bold text-ink">Nessuna prenotazione registrata</p>
            ) : (
              <>
                <p className="mt-1 text-2xl font-bold text-ink">
                  <span className="font-mono tnum">{formatQuantity(res.summary.piecesToDeliver)}</span> pezzi da consegnare
                </p>
                <p className="mt-1 text-sm text-ink-muted">
                  {res.summary.orderCount} prenotazion{res.summary.orderCount === 1 ? 'e' : 'i'}:{' '}
                  {PICKUP_STATUS_ORDER.filter((s) => res!.summary.ordersByStatus[s])
                    .map((s) => `${res!.summary.ordersByStatus[s]} ${PICKUP_LABEL[s].toLowerCase()}`)
                    .join(' · ')}
                </p>
              </>
            )}
            {res.summary.cancelledOrders > 0 && (
              <p className="mt-1 text-xs text-ink-muted">
                {res.summary.cancelledOrders} annullat{res.summary.cancelledOrders === 1 ? 'a' : 'e'}, non contat{res.summary.cancelledOrders === 1 ? 'a' : 'e'}.
              </p>
            )}
          </section>

          <section aria-labelledby="copertura" className="space-y-3 rounded-xl border border-border bg-surface-2 p-5" data-testid="pickups-coverage">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="copertura" className="text-base font-semibold text-ink">Copertura dal piano</h2>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Fasce di ritiro">
                {[{ label: `Mattina, fino alle ${hourLabel(MORNING_UNTIL)}`, value: MORNING_UNTIL }, { label: 'Tutto il giorno', value: null }].map((o) => (
                  <Link
                    key={o.label}
                    href={`/inventory/ritiri?data=${date}${o.value ? `&fino=${o.value}` : ''}`}
                    aria-current={o.value === until ? 'true' : undefined}
                    className={cn(
                      'inline-flex h-11 items-center rounded-xl border px-3 text-sm font-semibold',
                      o.value === until ? 'border-primary-soft bg-primary-light text-primary' : 'border-border bg-surface-2 text-ink',
                    )}
                  >
                    {o.label}
                  </Link>
                ))}
              </div>
            </div>
            {coverageUnreadable && <p role="status" className="text-sm text-warning-strong">Non riesco a leggere il piano del giorno: non so dire se i ritiri sono coperti.</p>}
            {coverage && answer && (
              <>
                <p className="text-lg font-bold text-ink" data-testid="pickups-coverage-headline">{answer.headline}.</p>
                {coverage.products.filter((p) => p.slots.some((x) => x.inWindow)).map((p) => (
                  <div key={p.recipeId} className="space-y-2" data-testid={`pickups-coverage-${p.recipeId}`}>
                    <p className="text-sm text-ink" data-testid="pickups-coverage-product">
                      {answer.lines.find((l) => l.startsWith(`${p.recipeName}:`))}
                    </p>
                    <ul className="divide-y divide-divider overflow-hidden rounded-xl border border-border">
                      {p.slots.filter((x) => x.inWindow).map((x) => (
                        <li key={x.time ?? 'senza'} className="flex items-start justify-between gap-3 px-3 py-2">
                          <span className="shrink-0 font-mono text-sm tnum">{x.time ?? 'Senza orario'}</span>
                          <span className="min-w-0 flex-1 text-sm text-ink">
                            {x.customers.map((c) => `${c.name} ${formatQuantity(c.quantity)}${c.status === 'pending' ? ' (da confermare)' : c.status === 'ready' ? ' (pronta)' : c.status === 'delivered' ? ' (ritirata)' : ''}`).join(' · ')}
                          </span>
                          <span className={cn('shrink-0 text-sm font-semibold', slotTone(x))}>{slotOutcome(x)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-ink-muted" data-testid="pickups-coverage-states">
                      {answer.lines.find((l) => /^Pianificat[ei] /u.test(l) && l.includes(`ai ritiri ${formatQuantity(p.destined)}`))}
                    </p>
                  </div>
                ))}
                {answer.lines.filter((l) => /^(?:Dopo le|Senza orario|Non contat)/u.test(l)).map((l) => (
                  <p key={l} className="text-sm text-ink-muted">{l}</p>
                ))}
                {simulateHref && answer.offer && (
                  <ButtonLink href={simulateHref} data-testid="pickups-simulate">{answer.offer.label}</ButtonLink>
                )}
                <p className="text-xs text-ink-muted">Un piano salvato non rende pronte le prenotazioni: pronte e ritirate si segnano al banco. I ritiri parziali non si registrano.</p>
              </>
            )}
          </section>

          {res.summary.products.length > 0 && (
            <section aria-labelledby="per-prodotto">
              <h2 id="per-prodotto" className="mb-2 text-sm font-semibold text-ink-muted">Per prodotto</h2>
              <ul className="divide-y divide-divider overflow-hidden rounded-xl border border-border bg-surface-2">
                {res.summary.products.map((p) => (
                  <li key={p.key} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">
                        {p.recipeId ? (
                          <Link href={`/inventory/scheda/finito/${p.recipeId}`} className="hover:underline">{p.name}</Link>
                        ) : (
                          p.name
                        )}
                      </p>
                      <p className="text-xs text-ink-muted">
                        {PICKUP_STATUS_ORDER.filter((s) => p.byStatus[s])
                          .map((s) => `${formatQuantity(p.byStatus[s]!)} ${PICKUP_LABEL[s].toLowerCase()}`)
                          .join(' · ')}
                        {p.freeText && ' · voce libera, non collegata a una ricetta'}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono tnum text-md font-semibold text-ink">{formatQuantity(p.toDeliver)} pz</p>
                      <p className="text-xs text-ink-muted">da consegnare</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {res.orders.length > 0 && (
            <section aria-labelledby="prenotazioni">
              <h2 id="prenotazioni" className="mb-2 text-sm font-semibold text-ink-muted">Prenotazioni</h2>
              <ul className="divide-y divide-divider overflow-hidden rounded-xl border border-border bg-surface-2">
                {res.orders.map((o) => (
                  <li key={o.id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">
                        <Link className="link inline-flex min-h-11 items-center break-words" href={`/customers/${o.id}`}>{o.customerName}</Link>
                        {o.pickupTime && <span className="ml-2 font-mono text-xs text-ink-muted">{o.pickupTime.slice(0, 5)}</span>}
                      </p>
                      <p className="truncate text-xs text-ink-muted">
                        {o.items.map((i) => `${formatQuantity(Number(i.quantity))}× ${i.recipeName ?? i.description}`).join(', ') || 'nessuna riga'}
                      </p>
                    </div>
                    <span className={cn('shrink-0 text-xs font-semibold', STATUS_TONE[o.status] ?? 'text-ink')}>
                      {PICKUP_LABEL[o.status]}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <p className="text-xs text-ink-muted">
            Sono prenotazioni, non scorte: i pezzi al banco li trovi cercando il prodotto («Quanto ho adesso?»).
          </p>
        </>
      )}
    </div>
  );
}
