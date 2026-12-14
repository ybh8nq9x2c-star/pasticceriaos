// =============================================================================
// app/(main)/inventory/scheda/[kind]/[id]/page.tsx — scheda risposta (V3).
// «Burro · 4,2 kg registrati · aggiornato oggi alle 07:43 · da ricevimento del 25/11».
//
// Regole visibili qui:
//  - il SALDO è uno solo (registrato); «In arrivo» e «Previsto in uso» stanno in
//    un blocco separato e non vengono mai sommati al saldo;
//  - i tre stati onesti (zero / da inizializzare / non disponibile) hanno tre
//    etichette diverse (`modules/inventory/answer.ts`);
//  - lotti validi per scadenza, scaduti a parte come «Scaduto · verifica»;
//  - V4: la fonte dell'ultimo movimento è un LINK alla sua origine (ricevimento,
//    ordine, piano, vendita) se riletta nella stessa org; rettifica e scarto
//    mostrano il motivo (`MovementSourceLink`).
// =============================================================================

import { QuickCount } from '@/components/inventory/QuickCount';
import { requireSession } from '@/modules/identity/service';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource } from '@/lib/source-status';
import { answerKindSchema } from '@/modules/inventory/schemas';
import { getFinishedAnswer, getIngredientAnswer } from '@/modules/inventory/service';
import { lastMovementSource, movementTypeLabel, romeToday } from '@/modules/inventory/answer';
import { expectedStockFact, unconfirmedExpectedFact } from '@/lib/fact-state';
import { FactTag, QuantityFact, formatQuantity } from '@/components/ui/QuantityFact';
import { formatQuantityFull } from '@/lib/units';
import { StockAnswerValue } from '@/components/inventory/StockAnswerLine';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import type { MovementSource } from '@/modules/inventory/provenance';
import { UNIT_SHORT } from '@/lib/utils';
import { cn } from '@/lib/utils';
import type { FinishedAnswer, IngredientAnswer } from '@/modules/inventory/types';
import { FACT_LABELS } from '@/lib/fact-state';

export const metadata: Metadata = { title: 'Quanto ho adesso?' };

function dateIt(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function dateTimeIt(iso: string) {
  return new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(new Date(iso));
}

function Block({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className="rounded-xl border border-border bg-surface-2 p-4 sm:p-5" data-testid={testId}>
      <h2 className="mb-3 text-sm font-semibold text-ink-muted">{title}</h2>
      {children}
    </section>
  );
}

function Unavailable({ what }: { what: string }) {
  return <p className="text-sm text-warning-strong">Dato non disponibile · {what} non si legge in questo momento</p>;
}

// ---------------------------------------------------------------------------

function AnswerHead({
  name, subtitle, answer, unit, last, now,
}: {
  name: string;
  subtitle: string;
  answer: IngredientAnswer['answer'];
  unit: string;
  last: { movementType: string; createdAt: string; source?: MovementSource } | null;
  now: Date;
}) {
  const src = answer.state === 'unavailable' ? null : lastMovementSource(last, now);
  return (
    <header className="rounded-xl border border-border bg-surface-2 p-5" data-testid="stock-answer">
      <p className="text-xs font-semibold text-ink-muted">{subtitle}</p>
      <div className="mt-1 flex items-start justify-between gap-4">
        <h1 className="min-w-0 text-2xl font-bold leading-tight text-ink sm:text-3xl [overflow-wrap:anywhere]">{name}</h1>
        <StockAnswerValue answer={answer} unit={unit} size="lg" />
      </div>
      <p className="mt-2 text-sm text-ink-muted" data-testid="stock-answer-source">
        {src ? (
          <>
            <span className="font-semibold text-ink">{answer.label}</span> · {src.updated} ·{' '}
            {last?.source?.href ? (
              <Link href={last.source.href} className="font-semibold text-primary link" data-testid="stock-answer-source-link">
                {src.source}
              </Link>
            ) : (
              src.source
            )}
          </>
        ) : (
          <>
            <span className="font-semibold text-ink">{answer.label}</span> · {answer.detail}
          </>
        )}
      </p>
    </header>
  );
}

// ---------------------------------------------------------------------------

function IngredientCard({ a, now, highlightLot, canWrite }: { canWrite: boolean; a: IngredientAnswer; now: Date; highlightLot?: string }) {
  const unit = UNIT_SHORT[a.unit];
  const incomingFact = a.incoming ? expectedStockFact(a.incoming) : null;
  const incomingCheck = a.incoming ? unconfirmedExpectedFact(a.incoming) : null;
  const today = romeToday(now);

  return (
    <>
      <AnswerHead
        name={a.name}
        subtitle={`Materia prima${a.isActive ? '' : ' · disattivata'}`}
        answer={a.answer}
        unit={unit}
        last={a.lastMovement}
        now={now}
      />

      <div className="flex flex-wrap gap-2">
        <Link
          href={`/inventory/movements?ingredient=${a.id}`}
          className="inline-flex h-11 items-center rounded-lg border border-border bg-surface-2 px-4 text-sm font-semibold text-ink hover:bg-surface-offset"
        >
          Perché questo numero · Movimenti di {a.name} →
        </Link>
        {canWrite && a.answer.state !== 'unavailable' &&
          <QuickCount item={{ ingredientProductId: a.id, ingredientName: a.name, unit: a.unit, currentQuantity: a.answer.quantity ?? 0 }} />}
      </div>

      {a.lastMovement && (
        <Block title="Ultimo movimento">
          <p className="text-sm text-ink">
            <span className="font-semibold">{movementTypeLabel(a.lastMovement.movementType)}</span> del{' '}
            {dateTimeIt(a.lastMovement.createdAt)} ·{' '}
            <span className={cn('font-mono tnum', a.lastMovement.quantityDelta < 0 ? 'text-danger' : 'text-success-strong')}>
              {a.lastMovement.quantityDelta > 0 ? '+' : ''}
              {formatQuantityFull(a.lastMovement.quantityDelta)} {a.lastMovement.unit ? UNIT_SHORT[a.lastMovement.unit as keyof typeof UNIT_SHORT] ?? a.lastMovement.unit : unit}
            </span>
          </p>
          <MovementSourceLink source={a.lastMovement.source} className="mt-1" />
        </Block>
      )}

      {/* FUTURO: separato dal saldo, mai sommato. */}
      <Block title="Non incluso nel saldo" testId="stock-answer-future">
        <p className="-mt-2 mb-3 text-xs text-ink-muted">Quantità future: non sono nel saldo e non si sommano al registrato.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold text-ink-muted">In arrivo</p>
            {a.incoming === null ? (
              <Unavailable what="gli ordini aperti" />
            ) : incomingFact || incomingCheck ? (
              <div className="mt-1 flex flex-col items-start gap-1">
                {incomingFact && (
                  <QuantityFact quantity={a.incoming.quantity} unit={unit} fact={incomingFact} align="start" />
                )}
                {incomingCheck && (
                  <Link href="/orders" className="hover:underline">
                    <FactTag fact={incomingCheck} />
                  </Link>
                )}
              </div>
            ) : (
              <p className="mt-1 text-sm text-ink-muted">Nessun ordine d&apos;acquisto aperto</p>
            )}
          </div>
          <div>
            <p className="text-xs font-semibold text-ink-muted">Previsto in uso</p>
            {a.plannedUse === null ? (
              <Unavailable what="il fabbisogno dei piani" />
            ) : a.plannedUse.quantity > 0 || a.plannedUse.otherUnitLines > 0 ? (
              <div className="mt-1 flex flex-col items-start gap-1">
                {a.plannedUse.quantity > 0 && (
                  <QuantityFact
                    quantity={a.plannedUse.quantity}
                    unit={unit}
                    align="start"
                    fact={{
                      state: 'expected',
                      label: FACT_LABELS.expected,
                      detail: `da ${a.plannedUse.planCount} pian${a.plannedUse.planCount === 1 ? 'o' : 'i'} non completat${a.plannedUse.planCount === 1 ? 'o' : 'i'}${a.plannedUse.firstDate ? `, il primo il ${dateIt(a.plannedUse.firstDate)}` : ''}`,
                    }}
                  />
                )}
                {a.plannedUse.otherUnitLines > 0 && (
                  <FactTag
                    fact={{
                      state: 'to_verify',
                      label: FACT_LABELS.to_verify,
                      detail: `${a.plannedUse.otherUnitLines} rig${a.plannedUse.otherUnitLines === 1 ? 'a' : 'he'} di ricetta in un'unità non convertibile`,
                    }}
                  />
                )}
              </div>
            ) : (
              <p className="mt-1 text-sm text-ink-muted">Nessun piano da oggi in poi lo usa</p>
            )}
          </div>
        </div>
        <p className="mt-3 text-xs text-ink-muted">
          Il saldo in alto è solo quello registrato. «In arrivo» è il residuo degli ordini inviati, confermati o
          parziali; «Previsto in uso» è il fabbisogno dei piani di produzione da oggi in poi non ancora completati.
        </p>
      </Block>

      <Block title="Lotti attivi" testId="stock-answer-lots">
        {a.batches === null ? (
          <Unavailable what="l'elenco dei lotti" />
        ) : a.batches.valid.length === 0 && a.batches.expired.length === 0 ? (
          <p className="text-sm text-ink-muted">Nessun lotto con residuo registrato.</p>
        ) : (
          <div className="space-y-3">
            {a.batches.valid.length > 0 && (
              <ul className="divide-y divide-divider">
                {a.batches.valid.map((b) => (
                  <li
                    key={b.id}
                    className={cn('flex items-center justify-between gap-3 py-2', highlightLot === b.id && 'rounded-lg bg-primary-light px-2')}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-ink">{b.lotNumber ? `Lotto ${b.lotNumber}` : 'Lotto senza numero'}</p>
                      <p className="text-xs text-ink-muted">
                        {b.expiryDate === today ? 'scade oggi' : `scade il ${dateIt(b.expiryDate)}`}
                      </p>
                    </div>
                    <QuantityFact quantity={b.quantityRemaining} unit={UNIT_SHORT[b.unit]} size="sm" />
                  </li>
                ))}
              </ul>
            )}
            {a.batches.expired.length > 0 && (
              <div className="rounded-xl border border-danger-soft bg-danger-light/40 p-3">
                <p className="text-sm font-semibold text-danger">Scaduto · verifica</p>
                <p className="mb-2 text-xs text-ink-muted">
                  Non usarli: controlla la merce e registra lo scarto o la rettifica.
                </p>
                <ul className="divide-y divide-divider">
                  {a.batches.expired.map((b) => (
                    <li
                      key={b.id}
                      className={cn('flex items-center justify-between gap-3 py-2', highlightLot === b.id && 'rounded-lg bg-primary-light px-2')}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink">{b.lotNumber ? `Lotto ${b.lotNumber}` : 'Lotto senza numero'}</p>
                        <p className="text-xs text-danger">scaduto il {dateIt(b.expiryDate)}</p>
                      </div>
                      <QuantityFact quantity={b.quantityRemaining} unit={UNIT_SHORT[b.unit]} size="sm" />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-ink-muted">
              Il residuo dei lotti è la traccia di scadenza: il saldo vero è quello in alto.
            </p>
          </div>
        )}
      </Block>
    </>
  );
}

// ---------------------------------------------------------------------------

function FinishedCard({ a, now }: { a: FinishedAnswer; now: Date }) {
  const last = a.recent[0] ?? null;
  return (
    <>
      <AnswerHead
        name={a.name}
        subtitle="Prodotto finito · banco"
        answer={a.answer}
        unit="pz"
        last={last}
        now={now}
      />

      <Block title="Oggi al banco" testId="stock-answer-today">
        {a.todayReadFailed ? (
          <Unavailable what="il riepilogo di oggi" />
        ) : !a.today ? (
          <p className="text-sm text-ink-muted">Nessun movimento oggi e nessun riporto da ieri.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              ['Riporto da ieri', a.today.openingQty],
              ['Prodotti oggi', a.today.producedQty],
              ['Venduti oggi', a.today.soldQty],
              ['Scartati oggi', a.today.wastedQty],
              ['Rimanenza', a.today.remaining],
            ].map(([label, v]) => (
              <div key={label as string}>
                <dt className="text-xs text-ink-muted">{label}</dt>
                <dd className="font-mono tnum text-md font-semibold text-ink">{formatQuantity(v as number)} pz</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="mt-3 text-xs text-ink-muted">
          Rimanenza = riporto + prodotti − venduti − scartati ± rettifiche, dai movimenti registrati (giorno di Roma).
        </p>
      </Block>

      <Block title="Non incluso nel saldo" testId="stock-answer-future">
        <p className="-mt-2 mb-3 text-xs text-ink-muted">Quantità future: non sono nel saldo e non si sommano al registrato.</p>
        {a.future === null ? (
          <Unavailable what="prenotazioni e piani" />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold text-ink-muted">Previsto in uso · prenotato</p>
              {a.future.reserved > 0 ? (
                <QuantityFact
                  quantity={a.future.reserved}
                  unit="pz"
                  align="start"
                  fact={{ state: 'expected', label: FACT_LABELS.expected, detail: `${a.future.reservedOrders} prenotazion${a.future.reservedOrders === 1 ? 'e' : 'i'} da ritirare` }}
                />
              ) : (
                <p className="mt-1 text-sm text-ink-muted">Nessuna prenotazione da oggi in poi</p>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold text-ink-muted">In arrivo · da produrre</p>
              {a.future.plannedOutput > 0 ? (
                <QuantityFact
                  quantity={a.future.plannedOutput}
                  unit="pz"
                  align="start"
                  fact={{ state: 'expected', label: FACT_LABELS.expected, detail: `da ${a.future.plannedPlans} pian${a.future.plannedPlans === 1 ? 'o' : 'i'} non completat${a.future.plannedPlans === 1 ? 'o' : 'i'}` }}
                />
              ) : (
                <p className="mt-1 text-sm text-ink-muted">Nessun piano da oggi in poi</p>
              )}
            </div>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-3 text-xs">
          <Link href="/inventory/ritiri" className="font-semibold text-primary link">Ritiri per giorno →</Link>
        </div>
      </Block>

      <Block title="Ultimi movimenti">
        {a.recent.length === 0 ? (
          <p className="text-sm text-ink-muted">Nessun movimento registrato.</p>
        ) : (
          <ul className="divide-y divide-divider">
            {a.recent.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">{movementTypeLabel(m.movementType)}</p>
                  <p className="text-xs text-ink-muted">{dateTimeIt(m.createdAt)}</p>
                  <MovementSourceLink source={m.source} />
                </div>
                <span className={cn('font-mono tnum text-sm font-semibold', m.quantityDelta < 0 ? 'text-danger' : 'text-success-strong')}>
                  {m.quantityDelta > 0 ? '+' : ''}
                  {formatQuantity(m.quantityDelta)} pz
                </span>
              </li>
            ))}
          </ul>
        )}
      </Block>
    </>
  );
}

// ---------------------------------------------------------------------------

export default async function AnswerPage(props: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<{ q?: string; lotto?: string }>;
}) {
  const [{ kind: rawKind, id }, { q, lotto }] = await Promise.all([props.params, props.searchParams]);
  const kind = answerKindSchema.safeParse(rawKind);
  if (!kind.success || !/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const now = new Date();
  const canWrite = (await requireSession()).role !== 'viewer';
  const answer = kind.data === 'materia' ? await getIngredientAnswer(id, now) : await getFinishedAnswer(id, now);
  if (!answer) notFound();

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <Link href={q ? `/inventory/cerca?q=${encodeURIComponent(q)}&elenco=1` : '/inventory'} className="text-ink-muted hover:text-ink">
          ← {q ? `Risultati per «${q}»` : 'Magazzino'}
        </Link>
      </div>
      <StockSearchForm key={q ?? ''} defaultValue={q} showPickupsLink={false} />
      {answer.kind === 'materia' ? (
        <IngredientCard canWrite={canWrite} a={answer} now={now} highlightLot={lotto} />
      ) : (
        <FinishedCard a={answer} now={now} />
      )}
      {/* V7 — nota vincolante 2: fonte e orario per ogni sezione della scheda. */}
      <SourceStamp
        retryHref={`/inventory/scheda/${kind.data}/${id}/dettaglio`}
        source={sectionSource(
          answer.kind === 'materia'
            ? [
                { label: 'saldo', ok: answer.answer.state !== 'unavailable', at: now.toISOString() },
                { label: 'lotti', ok: answer.batches !== null, at: now.toISOString() },
                { label: 'ordini aperti', ok: answer.incoming !== null, at: now.toISOString() },
                { label: 'piani', ok: answer.plannedUse !== null, at: now.toISOString() },
              ]
            : [
                { label: 'saldo del banco', ok: answer.answer.state !== 'unavailable', at: now.toISOString() },
                { label: 'banco di oggi', ok: answer.today !== null, at: now.toISOString() },
                { label: 'prenotazioni e piani', ok: answer.future !== null, at: now.toISOString() },
              ],
        )}
      />
    </div>
  );
}
