// =============================================================================
// app/(main)/ingredients/[id]/page.tsx — Server Component (P0-1).
// Ingrediente, fornitori, giacenza e permessi caricati lato server: un id
// inesistente è un vero 404, non una card "non trovato" dopo uno spinner.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getIngredient, listSuppliers, getPriceOrigins } from '@/modules/catalog/service';
import { getLevelForIngredient, listMovementsWithSources } from '@/modules/inventory/service';
import { movementTypeLabel } from '@/modules/inventory/answer';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import { PriceOriginLine } from '@/components/catalog/PriceOriginLine';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { UNIT_SHORT, cn } from '@/lib/utils';
import { listOpenOrderLines } from '@/modules/ordering/service';
import { expectedStock } from '@/lib/fact-state';
import { requireSession } from '@/modules/identity/service';
import { NotFoundError } from '@/lib/errors';
import { Badge } from '@/components/ui/Badge';
import { IngredientEditForm } from './IngredientEditForm';

export const metadata: Metadata = { title: 'Ingrediente' };

export default async function IngredientDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const session = await requireSession();

  let ingredient;
  try {
    ingredient = await getIngredient(params.id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  if (!ingredient) notFound();

  const [suppliers, level, openLines, origins, recent] = await Promise.all([
    listSuppliers(),
    getLevelForIngredient(params.id),
    // V1 «Atteso»: best-effort, null = non disponibile (mai un falso zero).
    listOpenOrderLines(params.id).catch(() => null),
    // V4: origine del prezzo e fonti dei movimenti, best-effort (null = non disponibile).
    getPriceOrigins([params.id]).catch(() => null),
    listMovementsWithSources({ ingredient: params.id }, 5).catch(() => null),
  ]);
  const origin = origins?.get(params.id) ?? null;
  const expected = openLines === null ? null : expectedStock(openLines, level?.unit ?? ingredient.unit);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
      <div className="mb-6">
        <Link href="/ingredients" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Ingredienti
        </Link>
        <div className="flex items-center justify-between mt-3">
          <h1 className="text-3xl font-bold text-ink">{ingredient.name}</h1>
          <Badge variant={ingredient.isActive ? 'success' : 'neutral'}>
            {ingredient.isActive ? 'Attivo' : 'Inattivo'}
          </Badge>
        </div>
      </div>

      <IngredientEditForm
        ingredient={ingredient}
        suppliers={suppliers.map((s) => ({ id: s.id, name: s.name, email: s.email }))}
        currentQuantity={level?.currentQuantity ?? 0}
        hasLevel={level !== null}
        expected={expected}
        canAdjust={session.role !== 'viewer'}
      />

      {/* V4 — Provenienza: prezzo → origine → ordine/listino; movimento → fonte. */}
      <section id="prezzo" className="mt-6 rounded-2xl border border-border bg-surface-2 p-5" data-testid="ingredient-price-origin">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-muted">Prezzo e origine</h2>
        <p className="mt-2 text-sm text-ink">
          {ingredient.unitPrice !== null
            ? <>€{ingredient.unitPrice.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} per {UNIT_SHORT[ingredient.unit]} · prezzo corrente in anagrafica</>
            : 'Nessun prezzo in anagrafica'}
        </p>
        {origin ? (
          <PriceOriginLine origin={origin} className="mt-1" />
        ) : (
          <p className="mt-1 text-xs text-warning-strong">Origine del prezzo non disponibile · la lettura non è riuscita</p>
        )}
        <p className="mt-2 text-xs text-ink-muted">
          L&apos;app conserva solo il prezzo corrente: non c&apos;è uno storico dei prezzi dell&apos;anagrafica. I costi delle ricette
          usano questo prezzo.
        </p>
      </section>

      <section className="mt-4 rounded-2xl border border-border bg-surface-2 p-5" data-testid="ingredient-recent-movements">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-muted">Ultimi movimenti</h2>
          <Link href={`/inventory/movements?ingredient=${params.id}`} className="text-xs font-semibold text-primary hover:underline">
            Tutti i movimenti →
          </Link>
        </div>
        {recent === null ? (
          <p className="mt-2 text-sm text-warning-strong">Dato non disponibile · i movimenti non si leggono in questo momento</p>
        ) : recent.rows.length === 0 ? (
          <p className="mt-2 text-sm text-ink-muted">Nessun movimento registrato.</p>
        ) : (
          <ul className="mt-2 divide-y divide-divider">
            {recent.rows.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">
                    {movementTypeLabel(m.movementType)}
                    <span className="ml-2 text-xs font-normal text-ink-muted">
                      {new Date(m.createdAt).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </p>
                  <MovementSourceLink source={m.source} />
                </div>
                <span className={cn('shrink-0 font-mono tnum text-sm font-semibold', m.quantityDelta < 0 ? 'text-danger' : 'text-success-strong')}>
                  {m.quantityDelta > 0 ? '+' : ''}{formatQuantity(Number(m.quantityDelta))} {UNIT_SHORT[m.unit]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
