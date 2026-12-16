import { productHistoryHref, productMovementHref } from '@/lib/inventory-links';
import type { Metadata } from 'next';
import Link from 'next/link';
import { LotCountForm } from '@/components/inventory/LotCountForm';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { addDays, businessToday } from '@/lib/business-calendar';
import { sectionSource, settleSources } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { requireCustomerSession } from '@/modules/identity/workspace';
import { lotsToReview } from '@/modules/inventory/lot-review';
import type { LotReviewRow } from '@/modules/inventory/schemas';
import { countReceiptsForStocktake, getLotReview, getPlansForStocktake, getRecentLotCounts } from '@/modules/inventory/service';

export const metadata: Metadata = { title: 'Giacenze e lotti' };

function when(iso: string) {
  return new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' });
}

function LotSummary({ row, today }: { row: LotReviewRow; today: string }) {
  const q = (v: number) => `${formatQuantityFull(v)} ${UNIT_SHORT[row.unit]}`;
  return (
    <div className="min-w-0 space-y-1 break-words">
      <h2 className="font-bold">{row.name}{row.supplier && <span className="font-normal"> · {row.supplier}</span>}</h2>
      <p className="tnum">Giacenza {q(row.balance)}{!row.incompatible && ` · Nei lotti ${q(row.tracked)}`}</p>
      {row.balance < 0 && <p className="text-danger">Saldo negativo. Verifica prima carichi e scarichi.</p>}
      {row.incompatible
        ? <p className="text-danger">Unità dei lotti incompatibili. Il totale dei lotti non è verificabile.</p>
        : <>
          {row.excess > 0 && <p className="text-danger tnum">Nei lotti risultano {q(row.excess)} oltre la giacenza disponibile.</p>}
          {row.expired > 0 && <p className="text-warning-strong tnum">Scaduti {q(row.expired)}, inclusi nei lotti.</p>}
          {row.untracked > 0 && <p className="text-warning-strong tnum">Giacenza senza lotto · {q(row.untracked)}</p>}
        </>}
      {row.missingCount > 0 && (
        <p className="text-sm text-warning-strong">
          Consumi di produzione senza lotto · {q(row.missing)} su {row.missingCount} {row.missingCount === 1 ? 'scarico' : 'scarichi'}
          {row.lastMissingAt && ` · Ultimo il ${when(row.lastMissingAt)}`}.{' '}
          <Link className="link" href={productHistoryHref(row.id, { tipo: 'production_usage', dal: addDays(today, -29), al: today })}>
            Vedi gli scarichi
          </Link>
        </p>
      )}
      {row.lastCountAt && <p className="text-xs text-ink-muted">Ultimo conteggio dei lotti · {when(row.lastCountAt)} · {row.lastReason}</p>}
    </div>
  );
}

export default async function LotReviewPage({ searchParams }: {
  searchParams: Promise<{ ingrediente?: string; tutti?: string }>;
}) {
  const session = await requireCustomerSession();
  const canEdit = session.role !== 'viewer';
  const { ingrediente, tutti } = await searchParams;
  const all = tutti === '1';
  const today = businessToday();
  const { values, reads } = await settleSources({
    stock: getLotReview(ingrediente),
    counts: ingrediente ? getRecentLotCounts(ingrediente) : Promise.resolve([]),
    open: countReceiptsForStocktake(today, 'open'),
    expected: countReceiptsForStocktake(today, 'expected'),
    plans: getPlansForStocktake(today),
  }, {
    stock: 'giacenze e lotti', counts: 'conteggi dei lotti', open: 'ricevimenti in corso',
    expected: 'ricevimenti attesi', plans: 'produzioni da confermare',
  });
  const rows = lotsToReview(values.stock ?? [], all || !!ingrediente);
  const root = '/inventory/lotti';
  return (
    <div className="f0b-page mx-auto max-w-4xl space-y-4 p-4 sm:p-6 lg:p-8">
      <PageHeader title="Giacenze e lotti" backHref={ingrediente ? root : '/inventory'} backLabel={ingrediente ? 'Tutti i controlli' : 'Magazzino'}
        subtitle="Confronta la giacenza attuale con i residui dei lotti. I consumi senza lotto riguardano gli ultimi 30 giorni, oggi compreso." />
      <SourceStamp source={sectionSource([reads.stock, reads.open, reads.expected, reads.plans])}
        retryHref={ingrediente ? `${root}?ingrediente=${encodeURIComponent(ingrediente)}` : all ? `${root}?tutti=1` : root} />
      {!!(values.open || values.expected || values.plans?.length) && (
        <aside className="space-y-1 rounded-md bg-warning-light px-4 py-3 text-sm text-warning-strong">
          <h2 className="font-semibold">Prima del conteggio</h2>
          <p>Controlla le registrazioni del laboratorio fino a oggi. Conferma solo la merce arrivata e le dosi già prodotte.</p>
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {!!values.open && <Link className="link" href="/receipts?tab=open">Consegne in corso ({values.open})</Link>}
            {!!values.expected && <Link className="link" href="/receipts?tab=expected">Consegne attese ({values.expected})</Link>}
          </div>
          {!!values.plans?.length && (
            <details>
              <summary className="cursor-pointer py-1 font-semibold">Piani con dosi da confermare ({values.plans.length})</summary>
              <ul>
                {values.plans.map((plan) => (
                  <li key={plan.id}><Link className="link inline-flex min-h-[44px] items-center" href={`/production/${plan.id}`}>
                    {plan.date.split('-').reverse().join('/')} · {plan.batches} {plan.batches === 1 ? 'dose' : 'dosi'} da confermare
                  </Link></li>
                ))}
              </ul>
            </details>
          )}
        </aside>
      )}
      {!ingrediente && <div className="flex flex-wrap gap-3">
        <ButtonLink variant="secondary" href={all ? root : `${root}?tutti=1`}>{all ? 'Solo da verificare' : 'Tutte le giacenze'}</ButtonLink>
        <ButtonLink variant="secondary" href="/inventory/batches">Lotti in scadenza</ButtonLink>
      </div>}
      {values.stock && !rows.length && <p>{ingrediente ? 'Nessuna giacenza o lotto aperto da verificare per questo ingrediente.' :
        all ? 'Nessuna giacenza registrata.' : 'Nessuna differenza, scadenza superata o consumo senza lotto nel periodo.'}</p>}
      {rows.map((row) => (
        <Card key={row.id}>
          <CardBody className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <LotSummary row={row} today={today} />
              {!ingrediente && <ButtonLink className="shrink-0" variant="secondary" href={`${root}?ingrediente=${row.id}`}>Verifica lotti</ButtonLink>}
            </div>
            {ingrediente && <>
              {row.isPreparation && <p>Il lotto di un semilavorato si registra in Produzione. Per uno scarto indica il lotto interessato.</p>}
              <div className="flex flex-wrap gap-x-5 text-sm">
                <Link className="link inline-flex min-h-[44px] items-center" href={`/inventory/scheda/materia/${row.id}`}>Scheda e movimenti</Link>
                {canEdit && !row.isPreparation && <Link className="link inline-flex min-h-[44px] items-center" href={`/ingredients/${row.id}#rettifica`}>Rettifica la giacenza</Link>}
                {canEdit && row.balance > 0 && <Link className="link inline-flex min-h-[44px] items-center" href={productMovementHref(row.id, 'waste')}>Registra uno scarto</Link>}
              </div>
              <LotCountForm row={row} today={today} canEdit={canEdit} />
              <details className="border-t border-divider">
                <summary className="cursor-pointer py-3 font-semibold">Ultimi 10 conteggi dei lotti</summary>
                <SourceStamp source={sectionSource([reads.counts])} retryHref={`${root}?ingrediente=${row.id}`} />
                {values.counts?.length === 0 && <p className="text-sm">Nessun conteggio registrato.</p>}
                <ol className="divide-y divide-divider text-sm">
                  {values.counts?.map((entry) => (
                    <li key={entry.id} className="break-words py-3">
                      <p className="font-semibold">{when(entry.at)} · {entry.actor === session.userId ? 'Da te' : 'Da un collega'}</p>
                      <p>{entry.reason} · Giacenza {formatQuantityFull(entry.balance)} {UNIT_SHORT[entry.unit]}</p>
                      <ul className="mt-1 list-disc pl-5 text-ink-muted">
                        {entry.counts.map((item) => (
                          <li key={item.id}>
                            {item.lot || 'Senza numero'} · {item.expiry.split('-').reverse().join('/')} ·{' '}
                            {item.before === null ? 'Nuovo lotto' : formatQuantityFull(item.before)}
                            {' → '}{formatQuantityFull(item.after)} {UNIT_SHORT[item.unit]}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ol>
              </details>
            </>}
          </CardBody>
        </Card>
      ))}
    </div>
  );
}
