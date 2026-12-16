// =============================================================================
// app/(main)/production/page.tsx
// Lista piani di produzione — Server Component.
// R4 (ADR 015): qui si registra anche la produzione già fatta (sezione #registra,
// ?registra=1&recipe=…). È l'unico ingresso: «Scarica per ricetta» è ritirata e
// /production/quick porta qui conservando la ricetta.
// =============================================================================

import { cookies } from 'next/headers';
import { Suspense } from 'react';
import { requireSession } from '@/modules/identity/service';
import { favoritesCookie, readFavorites } from '@/modules/production/favorites';
import { canPostRecipe } from '@/modules/production/preflight';
import { FavoriteRecipes } from '@/components/production/FavoriteRecipes';
import { getSalesRegime } from '@/modules/sales/analytics';
import { businessDayOf, businessToday } from '@/lib/business-calendar';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { Preparations } from '@/components/production/Preparations';
import { LotLabels } from '@/components/production/LotLabels';
import { ProductionPickups } from '@/components/production/ProductionPickups';
import { LinkPending } from '@/components/ui/LinkPending';
import { ChevronRight } from 'lucide-react';
import { getDailyRuns, getUsageRecipe, getSubstitutes, listPlans } from '@/modules/production/service';
import { listRecipes } from '@/modules/catalog/service';
import { quickProduceSchema } from '@/modules/production/schemas';
import { QuickProduceForm, type SelectedRecipe } from '@/components/production/QuickProduceForm';
import { producedHref } from '@/lib/production-links';
import { isPendingConfirmation } from '@/modules/production/status';
import type { PlanStatus } from '@/modules/production/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { ChefHat, Clock } from 'lucide-react';

export const metadata: Metadata = { title: 'Produzione' };

const STATUS_VARIANT: Record<PlanStatus, 'gray' | 'blue' | 'green' | 'red'> = {
  draft:       'gray',
  in_progress: 'blue',
  completed:   'green',
  cancelled:   'red',
};

const STATUS_LABELS: Record<PlanStatus, string> = {
  draft:       'Bozza',
  in_progress: 'In corso',
  completed:   'Completato',
  cancelled:   'Annullato',
};

function formatDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', {
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  });
}

export const dynamic = 'force-dynamic';

async function Favorites() {
  const session = await requireSession();
  if (session.role === 'viewer') return null;
  const ids = readFavorites((await cookies()).get(favoritesCookie(session))?.value);
  const recipes = await listRecipes().catch(() => null);
  if (!recipes) return <p>Ricette preferite non disponibili.</p>;
  if (!recipes.length) return null;
  const [favorites, regime] = await Promise.all([
    Promise.all(recipes.filter(r => ids.includes(r.id)).map(async recipe => {
      const snapshot = await getUsageRecipe(recipe.id).catch(() => null);
      return {
        id: recipe.id, name: recipe.name,
        output: snapshot?.current.output ?? recipe.basePortions,
        fingerprint: snapshot?.current.fingerprint ?? null,
        complete: snapshot ? canPostRecipe(snapshot.current.lines) : null,
      };
    })),
    ids.length ? getSalesRegime().catch(() => null) : null,
  ]);
  return <FavoriteRecipes recipes={recipes.map(({id, name}) => ({id, name}))}
    favorites={favorites} manual={regime?.regime === 'manual'} />;
}

export default async function ProductionPage(props: { searchParams: Promise<{ registra?: string; recipe?: string; base?: string; dosi?: string; ottenuti?: string; invio?: string; piano?: string; lotto?: string }> }) {
  const searchParams = await props.searchParams;
  const preset = quickProduceSchema.safeParse({
    recipeId: searchParams.recipe, batchCount: searchParams.dosi, actualOutput: searchParams.ottenuti,
    requestKey: searchParams.invio,
  }).data;
  const requested = searchParams.registra === '1' || !!searchParams.recipe;
  const [plans, session] = await Promise.all([listPlans(), requireSession()]);

  const registering = requested && session.role !== 'viewer';
  // Sezione «Registra una produzione fatta»: ricette attive e, se scelta, la ricetta con
  // dosi, pezzi per infornata e impronta (la conferma la confronta in transazione).
  const recipes = registering ? await listRecipes() : [];
  let selected: SelectedRecipe | null = null;
  if (registering && searchParams.recipe) {
    try {
      const [snapshot, products, runs] = await Promise.all([
        getUsageRecipe(searchParams.recipe), getSubstitutes(), getDailyRuns(businessToday()).catch(() => []),
      ]);
      if (snapshot) {
        const r = snapshot.current;
        selected = {
          id:r.recipeId, name:r.name, outputPerBatch:r.output, fingerprint:r.fingerprint,
          complete:canPostRecipe(r.lines), snapshot, products,
          recent: runs.filter(run => run.recipeId === r.recipeId && Date.now() - Date.parse(run.at) <= 15 * 60_000)
            .map(run => ({ doses: run.doses, pieces: run.declared ?? run.expected })),
        };
      }
    } catch {
      // ricetta inesistente o di un'altra organizzazione (RLS): nessuna selezione
      selected = null;
    }
  }
  const pendingCount = plans.filter((p) => isPendingConfirmation(p.planDate, p.status)).length;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <PageHeader
        title="Produzione"
        subtitle={`${plans.length} piano/i`}
        action={session.role === 'viewer' ? <p className="text-sm text-ink-muted">Sola lettura · puoi consultare i piani e i lotti.</p> :
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <Link
              href={producedHref()}
              scroll={false}
              data-testid="produced-open"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-surface-2 text-ink border border-border rounded-lg text-sm font-semibold hover:bg-surface-offset transition-colors text-center whitespace-nowrap"
            >
              Registra produzione fatta
            </Link>
            <Link
              href="/production/template"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-surface-2 text-ink border border-border rounded-lg text-sm font-semibold hover:bg-surface-offset transition-colors text-center whitespace-nowrap"
            >
              Settimana tipo
            </Link>
            <Link
              href="/production/new"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors text-center whitespace-nowrap"
            >
              + Nuovo piano
            </Link>
          </div>
        }
      />

      {!registering && <Suspense fallback={<p role="status">Verifica dei ritiri di oggi…</p>}>
        <ProductionPickups date={businessToday()} retryHref="/production" />
      </Suspense>}
      {!registering && session.role !== 'viewer' && <Favorites />}
      <AgentEntry day="Oggi" subject="Produzione e lotti" className="mb-4"
        questions={[
          { label: 'Semilavorati disponibili', say: 'Quali semilavorati ho?' },
          { label: 'Allergeni e lotti di oggi', say: 'Allergeni e lotti di oggi' },
          ...(session.role === 'viewer' ? [] : [{ label: 'Registra semilavorato', say: 'Registra un semilavorato' }]),
        ]}
        chat={{ placeholder: 'Es. Ho preparato 2 dosi di crema, ottenuti 8 kg' }} />
      {!registering && <Preparations recipeId={searchParams.base} doses={searchParams.dosi} planId={searchParams.piano} />}
      {registering && (
        <div className="mb-5">
          <QuickProduceForm key={selected?.fingerprint + (selected?.id ?? '') + (preset?.requestKey ?? '')}
            initialKey={preset?.requestKey} initialBatches={preset?.batchCount.toString()}
            initialObtained={preset?.actualOutput?.toString()}
            recipes={recipes.map((r) => ({ id: r.id, name: r.name, basePortions: r.basePortions }))}
            selected={selected}
          />
        </div>
      )}

      <Suspense fallback={<p role="status">Lettura dei lotti in corso…</p>}>
        <LotLabels code={searchParams.lotto} />
      </Suspense>

      {/* Promemoria SOFT: piani passati non chiusi (stato derivato, niente auto-completamento). */}
      {pendingCount > 0 && (
        <div className="mb-4 rounded-xl border border-warning-soft bg-warning-light/50 px-5 py-3 flex items-start gap-3">
          <Clock className="size-5 text-warning-strong shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-sm text-ink">
            <strong>{pendingCount} pian{pendingCount === 1 ? 'o' : 'i'} da confermare:</strong> produzione di giorni
            passati non ancora chiusa. Aprila e conferma per scaricare gli ingredienti dal magazzino.
          </p>
        </div>
      )}

      {plans.length === 0 ? (
        <EmptyState
          icon={ChefHat}
          title="Nessun piano di produzione"
          description="Pianifica le produzioni giornaliere con ricette e batch."
          ctaHref="/production/new"
          ctaLabel="Crea piano"
        />
      ) : (
        <div className="space-y-3">
          {plans.map((plan) => {
            const pending = isPendingConfirmation(plan.planDate, plan.status);
            return (
            <Link
              key={plan.id}
              href={`/production/${plan.id}`}
              className="relative flex items-center gap-3 bg-surface-2 rounded-xl border border-border p-4 sm:p-5 hover:border-[color:var(--color-primary-soft)] transition-colors group"
            >
              <LinkPending />
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p className="whitespace-nowrap font-semibold text-ink">
                    {formatDate(plan.planDate)}
                  </p>
                  {/* Derivato: passato + aperto → "Da confermare" (ambra), niente cambio stato DB. */}
                  <StatusBadge
                    label={pending ? 'Da confermare' : STATUS_LABELS[plan.status]}
                    variant={pending ? 'amber' : STATUS_VARIANT[plan.status]}
                  />
                </div>
                {plan.notes && (
                  <p className="text-xs text-ink-muted mt-1 [overflow-wrap:anywhere]">{plan.notes}</p>
                )}
              </div>
              <div className="text-right text-sm shrink-0">
                <p className="whitespace-nowrap text-ink tnum">{plan.itemsCount} ricette</p>
                {plan.completedAt && (
                  <p className="whitespace-nowrap text-xs text-success-strong mt-0.5">
                    ✓ {formatDate(businessDayOf(plan.completedAt))}
                  </p>
                )}
              </div>
              <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-ink-muted group-hover:text-ink" />
            </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
