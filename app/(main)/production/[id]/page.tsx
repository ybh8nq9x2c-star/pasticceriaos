import type { Metadata } from 'next';
import { Suspense } from 'react';
import Link from 'next/link';
import { ArrowLeft, BookOpen } from 'lucide-react';
import { notFound } from 'next/navigation';
import { AgentEntry, type AgentQuestion } from '@/components/agent/AgentEntry';
import { CompletionReportCard, CompletionReportLots } from '@/components/production/CompletionReportCard';
import { PlanMovementsCard } from '@/components/production/PlanMovementsCard';
import { ProductionPickups } from '@/components/production/ProductionPickups';
import { PreflightExceptions } from '@/components/production/PreflightSummary';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { QuantityFact, formatQuantity } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { DatabaseError, NotFoundError } from '@/lib/errors';
import { FACT_LABELS } from '@/lib/fact-state';
import { sectionSource, settleSources } from '@/lib/source-status';
import { businessToday } from '@/lib/business-calendar';
import { formatQuantityFull } from '@/lib/units';
import { formatCurrency, UNIT_SHORT } from '@/lib/utils';
import { getPassageActor, getPlanMovements } from '@/modules/inventory/service';
import { cancelPlanAction } from '@/modules/production/actions';
import { getPlan, getPlanPreflight, getSubstitutes } from '@/modules/production/service';
import { canPostRecipe, hasIncompleteRecipe } from '@/modules/production/preflight';
import { doseOutputText, pieceName } from '@/modules/production/simulation';
import { isPendingConfirmation } from '@/modules/production/status';
import type { PlanStatus } from '@/modules/production/types';
import { excludedLabel, requirementRowState, sortRequirements } from '@/modules/reporting/requirement-state';
import { formatDate, romeDay } from '@/modules/whatsapp/language';
import { getPreparationPlan } from '@/modules/production/preparation-service';
import { getFinishedGoodsTheoretical, getIngredientRequirements } from '@/modules/reporting/service';
import { CompleteProductionButton } from './CompleteProductionButton';
import { DraftOrdersButton } from './DraftOrdersButton';

export const metadata: Metadata = { title: 'Piano di produzione' };

const STATUS = {
  draft: { label: 'Bozza', variant: 'gray' },
  in_progress: { label: 'In corso', variant: 'blue' },
  completed: { label: 'Completato', variant: 'green' },
  cancelled: { label: 'Annullato', variant: 'red' },
} as const satisfies Record<PlanStatus, { label: string; variant: string }>;

const dateLabel = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', {
  weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
});

export default async function ProductionDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ creato?: string; gia?: string }>;
}) {
  const { id } = await params;
  const flags = await searchParams;
  const plan = await getPlan(id).catch((error: unknown) => {
    if (error instanceof NotFoundError || (error instanceof DatabaseError && error.pgCode === '22P02')) notFound();
    throw error;
  });
  const planReadAt = new Date().toISOString();
  const completed = plan.status === 'completed';
  const open = plan.status === 'draft' || plan.status === 'in_progress';
  const today = businessToday();
  const canComplete = open && plan.planDate <= today;
  const pending = isPendingConfirmation(plan.planDate, plan.status);
  const retryHref = `/production/${plan.id}`;
  const requirementsRead = getIngredientRequirements(plan.id);
  const preparationRead = open ? requirementsRead.then(getPreparationPlan) : null;
  const directRead = preparationRead ? preparationRead.then(result => result.direct) : requirementsRead;
  const { reads, values } = await settleSources({
    products: canComplete ? getSubstitutes() : Promise.resolve([]),
    bases: preparationRead ?? Promise.resolve(null),
    requirements: directRead,
    preflight: open ? getPlanPreflight(plan.id) : Promise.resolve(null),
    finished: completed ? getFinishedGoodsTheoretical(plan.planDate) : Promise.resolve(null),
    movements: completed ? getPlanMovements(plan.id) : Promise.resolve(null),
    actor: completed ? getPassageActor('production_plan', plan.id, { reportReadFailure: true }) : Promise.resolve(null),
  }, {
    products: 'ingredienti sostitutivi',
    bases: 'semilavorati',
    requirements: 'fabbisogno ingredienti',
    preflight: 'anteprima di produzione',
    finished: 'rimanenze del giorno',
    movements: 'movimenti del piano',
    actor: 'autore nel registro',
  });
  const { requirements, finished, movements, actor } = values;
  const preflight = values.preflight ?? null;
  const incomplete = preflight && hasIncompleteRecipe(preflight);
  const canChooseCompleteVersion = preflight?.versions?.every(v => v.posted >= v.total ||
    canPostRecipe(v.current.lines) || (v.planned && canPostRecipe(v.planned.lines)));
  const missingIngredients = requirements?.filter(row => row.estimatedShortage > 0).length;
  const toMake = values.bases?.steps ?? [];
  const baseMissingNow = toMake.length > 0 && preflight?.exceptions.some(entry =>
    entry.kind === 'insufficient_stock' && values.bases?.productIds.includes(entry.ingredientProductId),
  );
  const shortage = (values.bases?.purchasing ?? (open ? [] : requirements ?? [])).filter(row => row.estimatedShortage > 0);
  const reorderCost = shortage.some((row) => row.estimatedShortageCost !== null)
    ? shortage.reduce((sum, row) => sum + (row.estimatedShortageCost ?? 0), 0)
    : null;
  const recipeNames = new Map(plan.items.map((item) => [item.recipeId, item.recipeName]));
  const totalPortions = plan.items.reduce((sum, item) => sum + item.totalPortions, 0);
  const movementSource = sectionSource(movements ? [
    { ...reads.movements, label: 'movimenti delle materie prime', ok: movements.ingredients !== null },
    { ...reads.movements, label: 'movimenti dei prodotti finiti', ok: movements.finished !== null },
  ] : [reads.movements]);

  // L'agente nella pagina: la verifica della bozza qui accanto; la sfornata si registra dal suo flusso (L'atto).
  const agentQuestions: AgentQuestion[] = [
    ...(plan.status === 'draft' ? [{ label: 'Verifica cosa manca', ask: { question: 'piano.manca' as const, planId: plan.id } }] : []),
    ...(canComplete ? [{ label: 'Registra la sfornata', href: '#plan-atto' }] : []),
  ];

  async function handleCancel(): Promise<void> {
    'use server';
    await cancelPlanAction(id);
  }

  return (
    <div className={`f0b-page mx-auto max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8 ${canComplete ? 'max-lg:pb-24' : ''}`}>
      <header className="space-y-2">
        <Link href="/production" className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold hover:underline">
          <ArrowLeft size={16} aria-hidden="true" /> Produzione
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="min-w-0 break-words text-3xl font-bold capitalize">{dateLabel(plan.planDate)}</h1>
          <StatusBadge label={pending ? 'Da confermare' : STATUS[plan.status].label}
            variant={pending ? 'amber' : STATUS[plan.status].variant} />
        </div>
        <p className="text-sm">{plan.items.length} {plan.items.length === 1 ? 'ricetta' : 'ricette'} · {formatQuantity(totalPortions)} porzioni</p>
        <div className="flex flex-wrap gap-2">
          {plan.status === 'draft' && (
            // Stessa simulazione della chat, con giorno e righe di questo piano già scelti.
            <Link href={`/production/simula?piano=${plan.id}`} data-testid="plan-check-link"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 text-sm font-semibold text-primary hover:bg-surface-offset">
              Verifica cosa manca
            </Link>
          )}
          {agentQuestions.length > 0 && (
            <AgentEntry day={formatDate(plan.planDate, romeDay(new Date()))} subject={`Piano di produzione · ${plan.items.length} ${plan.items.length === 1 ? 'ricetta' : 'ricette'}`} questions={agentQuestions}
              chat={{ context: { page: 'piano', day: plan.planDate, planId: plan.id }, placeholder: 'Chiedi del piano o modifica le dosi…' }} />
          )}
        </div>
      </header>

      {(flags.creato === '1' || flags.gia === '1') && (
        <p role="status" className="rounded-lg bg-success-light px-3 py-2 text-sm text-success-strong" data-testid="plan-saved">
          {flags.gia === '1'
            ? 'Piano già salvato da questa bozza: nessun secondo piano creato. Le righe inviate sono applicate se il piano era ancora in bozza.'
            : 'Piano salvato. Il magazzino cambia solo con «Conferma produzione eseguita».'}{' '}
          La bozza sul dispositivo è stata chiusa.
        </p>
      )}

      <section aria-labelledby="plan-atto" data-testid="plan-block-atto" className="space-y-3">
        <h2 id="plan-atto" className="text-xl font-semibold text-ink">L’atto</h2>
        {completed && (
          <>
            {plan.completionReport ? (
              <CompletionReportCard report={plan.completionReport} planId={plan.id}
                completedAt={actor?.at ?? plan.completedAt}
                actor={reads.actor.ok ? actor?.actor ?? null : '· autore non disponibile'} />
            ) : (
              <p className="text-sm text-ink-muted">
                Produzione completata{plan.completedAt && ` il ${new Date(plan.completedAt).toLocaleString('it-IT', {
                  timeZone: 'Europe/Rome', dateStyle: 'medium', timeStyle: 'short',
                })}`}. Per questo piano non è stato registrato un resoconto.
              </p>
            )}
            <p className="text-xs text-ink-muted">Resoconto dal piano e autore dal registro</p>
            <SourceStamp section="resoconto" retryHref={retryHref}
              source={sectionSource([{ label: 'piano', ok: true, at: planReadAt }, reads.actor])} />
          </>
        )}
        {plan.status === 'cancelled' && <p className="text-sm text-ink-muted">Il piano è stato annullato.</p>}
        {open && (
          <>
            {pending && (
              <p className="text-sm text-warning-strong">
                Questa produzione non è ancora confermata. Il piano è di un giorno passato. Confermalo se hai prodotto, oppure annullalo.
              </p>
            )}
            {incomplete ? (
              <div id="ricette-incomplete" className="scroll-mt-24" role="alert">
                <PreflightExceptions result={preflight} />
              </div>
            ) : preflight ? (
              <p className="text-sm text-ink">
                Servono {preflight.totals.ingredients} ingredienti
                {missingIngredients !== undefined && ` · ${missingIngredients} mancanti`}
              </p>
            ) : <p className="text-sm font-semibold text-warning-strong">Anteprima non disponibile</p>}
            <SourceStamp section="preflight" source={sectionSource([reads.preflight])} retryHref={retryHref} />
            {!requirements && (
              <div>
                <p className="text-sm text-warning-strong">Non posso dire se basta.</p>
                <SourceStamp section="fabbisogno-atto" source={sectionSource([reads.requirements])} retryHref={retryHref} />
              </div>
            )}
            <div className="flex flex-wrap items-start gap-3">
              {!canComplete ? <p className="text-sm text-ink-muted">
                Puoi confermare la produzione dal {plan.planDate.split('-').reverse().join('/')}. Fino ad allora puoi modificare il piano e verificare gli ingredienti.
              </p> : <StickyActionBar fixedOnMobile className="lg:w-fit">
                {incomplete && !canChooseCompleteVersion ? (
                  <a className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-primary px-4 font-semibold text-primary-fg" href="#ricette-incomplete">
                    Verifica le ricette incomplete
                  </a>
                ) : !preflight || !values.products ? (
                  <Link href={retryHref} className="link inline-flex min-h-11 items-center">Ricarica ingredienti e dosi prima di confermare</Link>
                ) : baseMissingNow && !preflight.versions?.some(v => v.planned && v.planned.fingerprint !== v.current.fingerprint) ? (
                  <a className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-primary px-4 font-semibold text-primary-fg" href="#basi-per-piano">
                    Verifica i semilavorati mancanti
                  </a>
                ) : <CompleteProductionButton products={values.products} planId={plan.id}
                  key={preflight.versions?.map(v => [v.current.recipeId,v.current.fingerprint,v.total,v.posted].join(':')).join('|')} recipeCount={plan.items.length} totalPortions={totalPortions}
                  preflight={preflight}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-fg hover:bg-primary-hover" />}
              </StickyActionBar>}
              <form action={handleCancel}>
                <SubmitButton pendingLabel="Annullamento…"
                  className="min-h-[44px] rounded-xl border border-danger-soft px-4 text-sm font-semibold text-danger-hover hover:bg-danger-light">
                  Annulla piano
                </SubmitButton>
              </form>
            </div>
            <div id="mancanti" className="group scroll-mt-24 space-y-3">
              {!reads.bases.ok && <p role="alert">Non posso verificare i semilavorati. Ricarica il piano.</p>}
              {toMake.length > 0 && (
                <section id="basi-per-piano" className="scroll-mt-24 space-y-2 rounded-xl border border-border p-3" data-testid="plan-preparations">
                  <h3 className="font-semibold">Semilavorati da preparare in ordine</h3>
                  <ol className="list-decimal space-y-2 pl-5">
                    {toMake.map(step => (
                      <li key={step.recipeId}>
                        <strong>{step.name}</strong> · {formatQuantityFull(step.available)} {step.unit} disponibili, mancano {formatQuantityFull(step.missing)} {step.unit}
                        {step.firstProductionDay > today ? (
                          <p className="text-sm text-warning-strong">
                            Prepara {step.doses} {step.doses === 1 ? 'dose' : 'dosi'} dal {dateLabel(step.firstProductionDay)}.
                            Un lotto preparato oggi scadrebbe prima del giorno previsto.
                          </p>
                        ) : (
                          <Link href={`/production?base=${step.recipeId}&dosi=${step.doses}&piano=${plan.id}#semilavorati`} className="link flex min-h-11 items-center font-semibold">
                            Prepara {step.doses} {step.doses === 1 ? 'dose' : 'dosi'}
                          </Link>
                        )}
                      </li>
                    ))}
                  </ol>
                  <p className="text-sm">Materie prime per il piano e le basi mancanti</p>
                  <ul className="text-sm">{values.bases?.raw.map(line => (
                    <li key={line.id}>{line.name} · {formatQuantityFull(line.required)} {line.unit}
                      {line.missing > 0 && ` · mancano ${formatQuantityFull(line.missing)} ${line.unit}`}</li>
                  ))}</ul>
                  <SourceStamp source={sectionSource([reads.bases])} section="semilavorati-piano" />
                </section>
              )}
              {shortage.length > 0 && (
                <div className="space-y-1 rounded-xl border border-border bg-surface-2 p-3">
                  <p className="text-sm font-semibold text-ink">
                    {shortage.length === 1 ? 'Manca 1 ingrediente' : `Mancano ${shortage.length} ingredienti`}
                  </p>
                  <DraftOrdersButton planId={plan.id} />
                </div>
              )}
              {reads.bases.ok && toMake.length === 0 && shortage.length === 0 && (
                <p className="hidden group-target:block text-sm text-ink-muted">Nessun mancante indicato. Controlla il piano aggiornato.</p>
              )}
            </div>
          </>
        )}
      </section>

      {plan.status !== 'cancelled' && plan.planDate >= today && (
        <Suspense fallback={<p role="status">Verifica dei ritiri…</p>}>
          <ProductionPickups date={plan.planDate} retryHref={retryHref} />
        </Suspense>
      )}
      <section aria-labelledby="plan-content" data-testid="plan-block-ricette" className="space-y-3">
        <h2 id="plan-content" className="text-xl font-semibold text-ink">Cosa produco</h2>
        <p className="text-xs text-ink-muted">Dosi del piano e ciò che ne esce: pezzi e porzioni restano distinti</p>
        <SourceStamp section="piano" source={sectionSource([{ label: 'piano', ok: true, at: planReadAt }])} />
        {plan.items.length === 0 ? <p className="text-sm text-ink-muted">Nessuna ricetta in questo piano.</p> : (
          <ul className="divide-y divide-divider rounded-xl border border-border bg-surface-2">
            {plan.items.map((item) => (
              <li key={item.id} className="grid gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4">
                <div className="flex min-w-0 items-start gap-2">
                  <BookOpen size={18} aria-hidden="true" className="mt-1 shrink-0 text-primary" />
                  <div className="min-w-0 break-words">
                    <p className="font-semibold text-ink">{item.recipeName}</p>
                    <p className="text-xs text-ink-muted" data-testid="plan-item-output">
                      {doseOutputText({ recipeName: item.recipeName, batches: item.batchCount, piecesPerBatch: item.piecesPerBatch, portionsPerBatch: item.basePortions })}
                    </p>
                    {canComplete && plan.planDate === today && item.batchCount > item.postedBatchCount && (
                      <Link className="link inline-flex min-h-11 items-center text-sm font-semibold text-primary"
                        href={`/production?registra=1&recipe=${item.recipeId}&dosi=${Number((item.batchCount - item.postedBatchCount).toFixed(4))}#registra`}>
                        Registra solo questa ricetta
                      </Link>
                    )}
                    {item.notes && <p className="text-xs text-ink-muted">{item.notes}</p>}
                  </div>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-4">
                  {/* Il numero grande è ciò che esce: i pezzi se la resa li dà (3 crostate), altrimenti le dosi. */}
                  {item.piecesPerBatch !== null
                    ? <QuantityFact quantity={item.batchCount * item.piecesPerBatch} unit={pieceName(item.recipeName, item.batchCount * item.piecesPerBatch)} size="display" align="start" />
                    : <QuantityFact quantity={item.batchCount} unit={item.batchCount === 1 ? 'dose' : 'dosi'} size="display" align="start" />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <DetailDisclosure label="Dettaglio" testId="plan-block-dettaglio">
        <DetailDisclosure label="Fabbisogno ingredienti">
          <p className="text-xs text-ink-muted">{open ? 'Quantità dalle ricette e dalle scorte utilizzabili il giorno della produzione' : 'Quantità dalle ricette e dalle scorte attuali'}</p>
          <SourceStamp section="fabbisogno" source={sectionSource([reads.requirements])} retryHref={retryHref} />
          {!requirements ? <p className="text-sm text-warning-strong">Non posso dire se basta.</p> : requirements.length === 0 ? (
            <p className="text-sm text-ink-muted">Nessun fabbisogno registrato per questo piano.</p>
          ) : (
            <ul className="divide-y divide-divider">
              {sortRequirements(requirements).map((row) => {
                const unit = UNIT_SHORT[row.unit];
                const missing = row.estimatedShortage > 0;
                // 087 (D7): una riga con unità non convertibile è fuori dal totale e si dice.
                const state = requirementRowState(row);
                const excluded = state === 'unit_excluded' || state === 'unit_partial';
                return (
                  <li key={row.ingredientProductId} data-state={state} className="grid gap-1 break-words py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                    <div>
                      <p className="font-semibold text-ink">{row.ingredientName}</p>
                      <p className="text-xs text-ink-muted">
                        {/* Per intero (fino a 7 decimali): una mancanza di 0,0004 kg non si legge «manca 0 kg». */}
                        {state === 'unit_excluded'
                          ? `In casa ${formatQuantityFull(row.currentStock)} ${unit}`
                          : `Serve ${formatQuantityFull(row.totalRequired)} ${unit} · In casa ${formatQuantityFull(row.currentStock)} ${unit}`}
                      </p>
                    </div>
                    <div className="space-y-1 text-xs text-ink-muted">
                      {excluded && (
                        <div data-testid="requirement-unit-exception">
                          <p>
                            <strong className="text-danger">unità da correggere</strong> · {excludedLabel(state, row.excludedLines)}
                          </p>
                          {row.excludedRecipeIds.map((recipeId) => (
                            <Link key={recipeId} href={`/recipes/${recipeId}/edit`}
                              className="mr-3 inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">
                              {row.excludedRecipeIds.length === 1
                                ? 'Correggi la ricetta →'
                                : `Correggi «${recipeNames.get(recipeId) ?? 'ricetta'}» →`}
                            </Link>
                          ))}
                        </div>
                      )}
                      {state !== 'unit_excluded' && (
                        <p>
                          <strong className={missing ? 'text-todo' : 'text-success-strong'}>{missing ? 'Da fare' : FACT_LABELS.recorded}</strong>
                          {missing
                            ? ` · manca ${formatQuantityFull(row.estimatedShortage)} ${unit}`
                            : excluded ? ' · copre le righe calcolate' : ' · copre il fabbisogno'}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {reorderCost !== null && <p className="text-sm text-ink-muted">Costo riordino stimato · €{formatCurrency(reorderCost)}</p>}
          {shortage.length > 0 && (
            <div className="space-y-2">
              {!open && <DraftOrdersButton planId={plan.id} />}
              <Link href={`/orders/new?plan=${plan.id}`} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">
                Componi l’ordine a mano
              </Link>
            </div>
          )}
        </DetailDisclosure>

        {completed && (
          <>
            {plan.completionReport && <CompletionReportLots report={plan.completionReport} readAt={planReadAt} />}
            <DetailDisclosure label="Rimanenza teorica">
              <p className="text-xs text-ink-muted">Calcolata da produzione confermata e vendite registrate del giorno.</p>
              <SourceStamp section="rimanenza" source={sectionSource([reads.finished])} retryHref={retryHref} />
              {finished && (finished.length === 0 ? (
                <p className="text-sm text-ink-muted">Nessun prodotto finito da mostrare per questo giorno.</p>
              ) : (
                <ul className="divide-y divide-divider">
                  {finished.map((item) => (
                    <li key={item.sellableProductId} className="grid gap-1 break-words py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                      <div>
                        <p className="font-semibold text-ink">{item.productName}</p>
                        <p className="text-xs text-ink-muted">Prodotti {formatQuantity(item.producedQty)} · Venduti {formatQuantity(item.soldQty)}</p>
                      </div>
                      <QuantityFact quantity={item.remainingTheoretical} unit="pz rimasti" danger={item.remainingTheoretical < 0} size="display" align="start" />
                    </li>
                  ))}
                </ul>
              ))}
              <p className="text-xs text-ink-muted">
                Stima per prodotti a pezzo (cornetti, monoporzioni, biscotti). Non considera scarti, omaggi o invenduto del giorno prima.
              </p>
            </DetailDisclosure>
            <DetailDisclosure label="Movimenti del piano">
              <p className="text-xs text-ink-muted">Registri delle materie prime e dei prodotti finiti</p>
              <SourceStamp section="movimenti-piano" source={movementSource} retryHref={retryHref} />
              <PlanMovementsCard ingredients={movements?.ingredients ?? null} finished={movements?.finished ?? null} />
            </DetailDisclosure>
          </>
        )}
        {plan.notes && <p className="break-words whitespace-pre-wrap text-sm text-ink"><strong>Note</strong> · {plan.notes}</p>}
      </DetailDisclosure>
    </div>
  );
}
