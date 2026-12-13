// =============================================================================
// app/(main)/inventory/movement/page.tsx — Server Component (P0-1).
// Gli ingredienti si caricano lato server: mai una tendina muta.
// =============================================================================

import { requireSession } from '@/modules/identity/service';
import { businessToday } from '@/lib/business-calendar';
import type { Metadata } from 'next';
import Link from 'next/link';
import { listIngredients } from '@/modules/catalog/service';
import { getLotCoverage, getOpenBatches } from '@/modules/inventory/service';
import { MovementForm } from './MovementForm';

export const metadata: Metadata = { title: 'Registra movimento' };

const PREFILL_TYPES = ['waste', 'return_to_supplier'] as const;

export default async function MovementPage(props: { searchParams: Promise<{ tipo?: string; ingrediente?: string }> }) {
  if ((await requireSession()).role === 'viewer') return (
    <p className="p-6">Hai accesso in sola lettura. <Link className="link" href="/inventory">Vai al magazzino</Link></p>
  );
  const query = await props.searchParams;
  // R4 (092): scarto e reso scelgono il lotto, e mostrano quanta merce non ne ha uno.
  const [ingredients, lots, coverage] = await Promise.all([listIngredients(), getOpenBatches(), getLotCoverage()]);
  const today = businessToday();

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-xl mx-auto">
      <div className="mb-6">
        <Link href="/inventory" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Magazzino
        </Link>
        <h1 className="text-3xl font-bold text-ink mt-3">Registra movimento</h1>
      </div>
      <MovementForm
        // R5: dalla coda per cause si arriva con tipo e ingrediente già scelti (solo valori che esistono).
        initialType={PREFILL_TYPES.find((t) => t === query.tipo)}
        initialIngredientId={ingredients.find((i) => i.id === query.ingrediente)?.id}
        ingredients={ingredients.map((i) => ({ id: i.id, name: i.name, unit: i.unit }))}
        lots={lots.map((l) => ({
          id: l.id, ingredientId: l.ingredientProductId, lotNumber: l.lotNumber, expiryDate: l.expiryDate,
          remaining: l.quantityRemaining, unit: l.unit, expired: l.expiryDate < today,
        }))}
        coverage={coverage.map((c) => ({
          ingredientId: c.ingredientProductId, unit: c.unit, ledger: c.ledgerQuantity, inLots: c.lotsQuantity,
          unattributed: c.unattributedQuantity, lotsExcess: c.lotsExcessQuantity, expired: c.expiredQuantity,
        }))}
      />
    </div>
  );
}
