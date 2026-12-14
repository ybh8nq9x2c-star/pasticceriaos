// =============================================================================
// app/(main)/dashboard/page.tsx — «Oggi»: la home del mattino.
//
// Tre domande, in quest'ordine:
//   1. Cosa prepariamo oggi?            → il piano del giorno, in primo piano
//   2. Cosa devo fare adesso?           → poche attività concrete, per urgenza
//   3. Quanto mi costa quello che preparo? → costo ingredienti previsto
// Sopra il piano sta solo ciò che ferma davvero la giornata (ingredienti che non
// bastano per il piano aperto). Niente saluto, niente griglia di indicatori.
//
// Letture: tutte in parallelo e indipendenti (read-today-focus.ts). I costi sono
// in <Suspense>: piano e attività non aspettano le analisi. <HomeLive> rilegge
// la pagina quando cambia qualcosa (per esempio il piano confermato in chat).
// Telefono: una colonna in quest'ordine. Desktop: piano e costi a sinistra,
// attività a destra, visibili insieme.
// =============================================================================

import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, ChevronDown } from 'lucide-react';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource } from '@/lib/source-status';
import { romeToday } from '@/modules/inventory/answer';
import { getHomePulse } from '@/modules/reporting/pulse-service';
import { ChannelChip } from '@/components/today/ChannelChip';
import { HomeCosts, HomeCostsFallback } from '@/components/today/HomeCosts';
import { HomeLive } from '@/components/today/HomeLive';
import { HomePlan } from '@/components/today/HomePlan';
import { TodayFocusBlock } from '@/components/today/TodayFocusBlock';
import { IncomingOrders } from '@/components/orders/IncomingOrders';
import { RepeatOrderLink } from '@/components/orders/RepeatOrderLink';
import { incomingOrders } from '@/modules/ordering/service';
import { TomorrowCard } from '@/components/today/TomorrowCard';
import { ReadySnapshot } from '@/components/today/ReadyBadge';
import { Shift } from '@/components/today/Shift';
import { shiftFocus } from '@/modules/reporting/shift';
import { readShift } from '@/modules/reporting/shift-service';
import { readTodayFocus } from './read-today-focus';

export const metadata: Metadata = { title: 'Oggi' };
export const dynamic = 'force-dynamic';

const moreLink = 'inline-flex min-h-[44px] items-center rounded-lg px-4 py-2 font-semibold text-primary';
const pieces = (value: number) => value.toLocaleString('it-IT');

/** «mercoledì 2 dicembre» dal giorno di lavoro (YYYY-MM-DD, Roma). */
function workDay(today: string): string {
  return new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${today}T12:00:00Z`));
}

export default async function TodayPage() {
  // Impronta PRIMA delle letture: ciò che cambia dopo l'impronta è già nei dati o la home lo vedrà
  // al giro successivo. In parallelo un cambiamento arrivato tra le letture e l'impronta finiva
  // nell'impronta ma non sullo schermo, e la home non si rileggeva più.
  const pulse = await getHomePulse(romeToday(new Date()), { reuseOpenWork: true }).catch(() => null);
  const home = await readTodayFocus({ channel: true });
  const [arrivals, shift] = await Promise.all([
    home.canWrite ? incomingOrders().catch(() => null) : null, readShift(home.today, home),
  ]);
  const focus = shiftFocus(home.focus, shift);
  const { today, canWrite, plan, planRead, counter, counterRead, channel } = home;
  const blocker = focus.blocker;

  const totals = counter?.reduce(
    (sum, row) => ({
      sold: sum.sold + row.soldQty,
      waste: sum.waste + row.wastedQty,
      remaining: sum.remaining + row.remainingTheoretical,
      negative: sum.negative || row.remainingTheoretical < 0,
    }),
    { sold: 0, waste: 0, remaining: 0, negative: false },
  );

  return (
    <div className="f0b-page mx-auto max-w-6xl space-y-4 px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
      <HomeLive pulse={pulse} />
      <ReadySnapshot count={canWrite ? shift.ready : 0} />
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">
          Oggi <time dateTime={today} className="font-normal text-ink-muted">· {workDay(today)}</time>
        </h1>
        <div className="flex items-center justify-between gap-x-2">
          <p className="f0b-label min-w-0 truncate text-ink-muted" title={home.orgName}>{home.orgName}</p>
          <Link className="inline-flex min-h-[44px] shrink-0 items-center text-sm font-semibold text-primary link" href="#turno" aria-label="Stato del turno"><span className="sm:hidden">Turno</span><span className="hidden sm:inline">Stato del turno</span></Link>
          <ChannelChip access={channel} />
        </div>
      </header>

      {blocker && (
        <section aria-labelledby="blocker-title" data-testid="home-blocker" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-danger bg-danger-light p-4 sm:p-5">
          <div className="min-w-0 grow basis-64">
            <h2 id="blocker-title" className="flex items-center gap-2 font-bold text-danger-hover">
              <AlertTriangle size={20} aria-hidden="true" className="shrink-0" /> Il piano di oggi è fermo
            </h2>
            <p className="break-words font-semibold">{blocker.text}</p>
            {blocker.why && <p className="f0b-label">{blocker.why}</p>}
          </div>
          <Link href={blocker.href} className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover">{blocker.label}</Link>
        </section>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-5">
        <HomePlan priorityRecipeId={shift.priorityRecipeId} plan={plan} counter={counter} confirmedZeros={shift.confirmedZeros} read={planRead} canWrite={canWrite} today={today} className="lg:col-start-1 lg:row-start-1" />

        <TodayFocusBlock key={`${home.orgId}:${home.userId}`} focus={focus}
          highlight={!blocker && !(canWrite && plan === null)} arrivals={home.openReceipts ? arrivals : null} orgId={home.orgId} userId={home.userId} className="lg:col-start-2 lg:row-start-1" />

        <Suspense fallback={<HomeCostsFallback className="lg:col-start-1 lg:row-start-2" />}>
          <HomeCosts plan={planRead.ok ? plan : undefined} canWrite={canWrite} className="lg:col-start-1 lg:row-start-2" />
        </Suspense>

        {canWrite && (
          <section aria-label="Ordini ai fornitori" className="rounded-xl border border-border bg-surface-2 p-4 lg:col-start-2 lg:row-start-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-bold">{arrivals?.length ? 'Merce in arrivo' : 'Ordini ai fornitori'}</h2>
              <Link href="/orders" className="py-3 text-sm font-semibold text-primary">Tutti gli ordini</Link>
            </div>
            <IncomingOrders orders={arrivals} receipts={home.openReceipts} />
            <RepeatOrderLink />
          </section>
        )}

        {/* «Cosa riesco a produrre?», il piano di domani e i suoi ritiri. Nel flusso DOPO attività e costi: su
            telefono il primo schermo resta data, piano di oggi e prossima azione (H6); su lg la griglia la mette
            sotto i costi, come prima. */}
        <Suspense fallback={null}>
          <TomorrowCard today={today} className="lg:col-start-1 lg:row-start-3" />
        </Suspense>

        <Shift shift={shift} />

        <section aria-labelledby="counter-title" data-testid="today-performance" className="space-y-2 rounded-xl border border-border bg-surface-2 p-4 sm:p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <h2 id="counter-title" className="text-xl font-bold">Banco di oggi</h2>
            <Link href="/banco" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Apri il banco</Link>
          </div>
          {totals ? (
            <>
              <dl className="grid grid-cols-3 gap-x-3">
                {[
                  { label: 'Venduti', value: totals.sold },
                  { label: 'Scarti registrati', value: totals.waste },
                  { label: 'Rimanenza teorica', value: totals.remaining },
                ].map(({ label, value }) => (
                  <div key={label} className="flex min-w-0 flex-col-reverse justify-end gap-0.5">
                    <dt className="f0b-label text-ink-muted">{label}</dt>
                    <dd className="whitespace-nowrap"><span className="tnum font-mono text-2xl font-semibold">{pieces(value)}</span> <span className="f0b-label text-ink-muted">pz</span></dd>
                  </div>
                ))}
              </dl>
              <p className={`f0b-label ${totals.negative ? 'font-semibold text-warning-strong' : 'text-ink-muted'}`}>
                {totals.negative
                  ? 'Una rimanenza teorica è sotto zero: va contata.'
                  : 'Gli scarti sono quelli annotati. La rimanenza è il saldo del registro: si conferma contando a fine turno.'}
              </p>
            </>
          ) : (
            <p className="font-semibold">Registro del banco non disponibile</p>
          )}
          <SourceStamp source={sectionSource([counterRead])} retryHref="/dashboard" section="banco-riepilogo" />
        </section>
      </div>

      <details data-testid="today-more" className="group rounded-xl border border-border bg-surface-2 px-4 sm:px-5">
        <summary className="flex min-h-[48px] list-none items-center justify-between gap-3 py-3 font-bold [&::-webkit-details-marker]:hidden">
          Altri dettagli della giornata
          <ChevronDown size={20} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <ul className="divide-y divide-divider border-t border-divider pb-2">
          <li><Link href="/dashboard/dettaglio" className={moreLink}>Giornata in dettaglio</Link></li>
          <li><Link href="/activity?coda=operazioni" className={moreLink}>Ordini e documenti</Link></li>
          <li><Link href="/inventory" className={moreLink}>Scorte dettagliate</Link></li>
          <li><Link href="/activity" className={moreLink}>Avvisi</Link></li>
        </ul>
      </details>
    </div>
  );
}
