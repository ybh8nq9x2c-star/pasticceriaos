// =============================================================================
// components/production/PlanMovementsCard.tsx — resoconto ricostruibile (V4).
// I movimenti che il completamento del piano ha scritto nei due registri:
// −ingredienti (inventory_movements) e +pezzi a banco (finished_goods_movements),
// tutti con reference_type = production_plan e reference_id = questo piano.
// Ogni riga apre i movimenti dell'ingrediente o la scheda del prodotto finito,
// dove lo stesso movimento riporta a questo piano. Server Component.
// Le materie prime si scrivono per intero (formatQuantityFull, fino a 7 decimali):
// un movimento di −0,0004 kg non si legge «-0 kg».
// =============================================================================

import { productHistoryHref } from '@/lib/inventory-links';
import Link from 'next/link';
import type { InventoryMovement } from '@/modules/inventory/types';
import type { PlanFinishedMovement } from '@/modules/inventory/repository';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';

function time(iso: string) {
  return new Date(iso).toLocaleString('it-IT', {
    timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

export function PlanMovementsCard({
  ingredients,
  finished,
}: {
  ingredients: InventoryMovement[] | null;
  finished: PlanFinishedMovement[] | null;
}) {
  return (
    <div id="movimenti-piano" className="scroll-mt-24 rounded-xl border border-border bg-surface p-4" data-testid="plan-movements">
      <p className="text-xs font-semibold text-ink-muted">Movimenti registrati da questo piano</p>

      <p className="mt-3 text-xs font-semibold text-ink">Materie prime scaricate</p>
      {ingredients === null ? (
        <p className="mt-1 text-xs text-warning-strong">Dato non disponibile · i movimenti non si leggono in questo momento</p>
      ) : ingredients.length === 0 ? (
        <p className="mt-1 text-xs text-ink-muted">Nessun movimento di materie prime collegato a questo piano.</p>
      ) : (
        <ul className="mt-1 space-y-1 text-xs">
          {ingredients.map((m) => (
            <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <Link
                href={productHistoryHref(m.ingredientProductId)}
                className="inline-flex min-h-[44px] min-w-0 items-center break-words font-medium text-primary link"
              >
                {m.ingredientName} →
              </Link>
              <span className="min-w-0 break-words font-mono tnum text-danger-hover">
                {formatQuantityFull(Number(m.quantityDelta))} {UNIT_SHORT[m.unit]}
                <span className="ml-2 text-ink-muted">{time(m.createdAt)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-3 text-xs font-semibold text-ink">Pezzi messi a banco</p>
      {finished === null ? (
        <p className="mt-1 text-xs text-warning-strong">Dato non disponibile · i movimenti non si leggono in questo momento</p>
      ) : finished.length === 0 ? (
        <p className="mt-1 text-xs text-ink-muted">Nessun movimento di prodotti finiti collegato a questo piano.</p>
      ) : (
        <ul className="mt-1 space-y-1 text-xs">
          {finished.map((m) => (
            <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0">
                <Link href={`/inventory/scheda/finito/${m.recipeId}`} className="inline-flex min-h-[44px] items-center break-words font-medium text-primary link">
                  {m.recipeName} →
                </Link>
                {m.notes && <span className="block text-warning-strong">{m.notes}</span>}
              </span>
              <span className="min-w-0 break-words font-mono tnum text-success-strong">
                +{formatQuantity(m.quantityDelta)} pz
                <span className="ml-2 text-ink-muted">{time(m.createdAt)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
