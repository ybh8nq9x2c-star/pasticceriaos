// =============================================================================
// app/(main)/ingredients/[id]/page.tsx — Server Component (P0-1).
// Ingrediente, fornitori, giacenza e permessi caricati lato server: un id
// inesistente è un vero 404, non una card "non trovato" dopo uno spinner.
// =============================================================================

import { formatUnitPrice } from '@/lib/price-format';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getIngredient, listSuppliers, getPriceOrigins, getPriceHistory } from '@/modules/catalog/service';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { AllergenForm } from '@/components/production/AllergenForms';
import { getDeclaration } from '@/modules/production/allergen-service';
import { settleSources } from '@/lib/source-status';
import { getPreparationForProduct } from '@/modules/production/preparation-service';
import { getLevelForIngredient, readMovementPage } from '@/modules/inventory/service';
import { ProductRecent } from '@/components/inventory/ProductRecent';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { PriceOriginLine } from '@/components/catalog/PriceOriginLine';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { listOpenOrderLines } from '@/modules/ordering/service';
import { expectedStock } from '@/lib/fact-state';
import { requireSession } from '@/modules/identity/service';
import { NotFoundError } from '@/lib/errors';
import { Badge } from '@/components/ui/Badge';
import { ReactivateIngredient } from '@/components/ingredients/ReactivateIngredient';
import { IngredientEditForm } from './IngredientEditForm';
import { ProductActivity } from '@/components/inventory/ProductActivity';
import { prepareProductHistory } from '@/components/inventory/ProductMovements';
import type { StockCardQuery } from '@/lib/inventory-links';

export const metadata: Metadata = { title: 'Ingrediente' };

export default async function IngredientDetailPage(props: { params: Promise<{ id: string }>; searchParams: Promise<StockCardQuery> }) {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  const session = await requireSession();

  let ingredient;
  try {
    ingredient = await getIngredient(params.id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  if (!ingredient) notFound();
  const ledger = searchParams.pannello === 'movimenti' ? prepareProductHistory(ingredient.id, searchParams) : null;

  const [suppliers, level, openLines, origins, recent, history, base] = await Promise.all([
    listSuppliers(),
    getLevelForIngredient(params.id),
    // V1 «Atteso»: best-effort, null = non disponibile (mai un falso zero).
    listOpenOrderLines(params.id).catch(() => null),
    // V4: origine del prezzo e fonti dei movimenti, best-effort (null = non disponibile).
    getPriceOrigins([params.id]).catch(() => null),
    searchParams.pannello === 'movimenti' ? null : readMovementPage({ ingredient: params.id }, 5, false).catch(() => null),
    // ADR 007: storico SOLO dagli eventi del registro prezzi (null = non leggibile).
    getPriceHistory(params.id, 20).catch(() => null),
    getPreparationForProduct(params.id),
  ]);
  const sheet = base ? null : await settleSources(
    { declaration: getDeclaration(ingredient.id) }, { declaration: 'scheda degli allergeni del fornitore' },
  );
  const origin = origins?.get(params.id) ?? null;
  const expected = openLines === null ? null : expectedStock(openLines, level?.unit ?? ingredient.unit);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
      <div className="mb-6">
        <nav className="flex flex-wrap items-center justify-between gap-x-3" aria-label="Schede ingrediente">
          <Link href="/ingredients" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-ink-muted hover:text-ink">
            <ArrowLeft size={17} aria-hidden /> Ingredienti
          </Link>
          <Link href={`/inventory/scheda/materia/${ingredient.id}`} prefetch={false}
            className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-ink-muted hover:text-ink">
            Scheda magazzino <ArrowUpRight size={17} aria-hidden />
          </Link>
        </nav>
        <div className="flex items-center justify-between gap-3 mt-3">
          <h1 className="min-w-0 text-3xl font-bold text-ink [overflow-wrap:anywhere]">{ingredient.name}</h1>
          <Badge variant={ingredient.isActive ? 'success' : 'neutral'}>
            {ingredient.isActive ? 'Attivo' : 'Disattivato'}
          </Badge>
        </div>
      </div>

      {!ingredient.isActive && session.role !== 'viewer' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted">Riattiva la scheda per usare di nuovo l’ingrediente.</p>
          <ReactivateIngredient ingredientId={ingredient.id} name={ingredient.name} />
        </div>
      )}
      {ingredient.isActive && <AgentEntry day="Oggi" subject={ingredient.name} className="mb-4" autoAsk
        questions={[{ label: 'Allergeni e tracce', ask: base
          ? { question: 'allergeni.ricetta', recipeId: base.recipe_id }
          : { question: 'allergeni.ingrediente', ingredientProductId: ingredient.id } }]} />}
      {base ? <section className="space-y-2 rounded-xl border border-border bg-surface-2 p-4">
        <h2 className="font-semibold">Semilavorato del laboratorio</h2>
        <p>{formatQuantityFull(base.available ?? 0)} {ingredient.unit} disponibili
          {base.first_expiry && ` · prima scadenza ${base.first_expiry.split('-').reverse().join('/')}`}</p>
        <p className="text-sm">Il carico e il costo si registrano quando prepari la base. Per gli scarti scegli il lotto in magazzino.</p>
        {base.lot_number && base.unit_cost == null && <p className="text-warning-strong">Per il lotto {base.lot_number} manca almeno un prezzo. Il ricettario conserva l’ultimo costo noto.</p>}
        <div className="flex flex-wrap gap-3">
          <Link className="link inline-flex min-h-11 items-center font-semibold" href={`/production?base=${base.recipe_id}#semilavorati`}>Vai in produzione</Link>
          <Link className="link inline-flex min-h-11 items-center font-semibold" href={`/recipes/${base.recipe_id}`}>Apri ricetta</Link>
        </div>
      </section> : <IngredientEditForm
        key={`${ingredient.id}-${ingredient.isActive}`}
        ingredient={ingredient}
        suppliers={suppliers.map((s) => ({ id: s.id, name: s.name, email: s.email }))}
        currentQuantity={level?.currentQuantity ?? 0}
        hasLevel={level !== null}
        minThreshold={level?.minThreshold ?? null}
        expected={expected}
        canAdjust={session.role !== 'viewer'}
      />}

      <div className="mt-5" data-testid="ingredient-recent-movements">
        <ProductActivity
          ingredient={{ id: ingredient.id, name: ingredient.name, unit: ingredient.unit, isActive: ingredient.isActive }}
          cardHref={`/ingredients/${ingredient.id}`} searchParams={searchParams} canWrite={session.role !== 'viewer'}
          quantity={level?.currentQuantity ?? null} inCatalog history={ledger}>
          <ProductRecent recent={recent} unit={UNIT_SHORT[ingredient.unit]} href={`/ingredients/${ingredient.id}#movimenti`}
            at={new Date().toISOString()} />
        </ProductActivity>
      </div>

      {sheet && (
        <div className="mt-4">
          <AllergenForm kind="ingredient" id={ingredient.id} canEdit={session.role !== 'viewer'}
            value={sheet.values.declaration ?? null} read={sheet.reads.declaration} />
        </div>
      )}

      {/* V4 → ADR 007 — Provenienza: prezzo → ultimo evento del registro → fattura/ordine; storico dagli eventi. */}
      <section id="prezzo" className="mt-6 rounded-xl border border-border bg-surface-2 p-5" data-testid="ingredient-price-origin">
        <h2 className="text-sm font-semibold text-ink-muted">Prezzo e origine</h2>
        <p className="mt-2 text-sm text-ink">
          {ingredient.unitPrice !== null
            ? <>{formatUnitPrice(ingredient.unitPrice, ingredient.unit)} · prezzo corrente in anagrafica</>
            : 'Nessun prezzo in anagrafica'}
        </p>
        {origin ? (
          <PriceOriginLine origin={origin} className="mt-1" />
        ) : (
          <p className="mt-1 text-xs text-warning-strong">Origine del prezzo non disponibile · la lettura non è riuscita</p>
        )}
        <p className="mt-2 text-xs text-ink-muted">
          I costi delle ricette usano il prezzo corrente. Ogni cambio di prezzo resta registrato qui sotto con la sua origine.
        </p>

        <h3 className="mt-4 text-xs font-semibold text-ink-muted">Storico prezzi</h3>
        {history === null ? (
          <p className="mt-1 text-sm text-warning-strong" data-testid="price-history-unavailable">Storico non disponibile · il registro prezzi non si legge in questo momento</p>
        ) : history.length === 0 ? (
          <p className="mt-1 text-sm text-ink-muted" data-testid="price-history-empty">Nessun prezzo registrato.</p>
        ) : (
          <ul className="mt-1 divide-y divide-divider" data-testid="price-history">
            {history.map((h, i) => (
              <li key={h.id} className="flex items-start justify-between gap-3 py-2" data-testid="price-history-row" data-kind={h.origin.kind}>
                <div className="min-w-0">
                  <PriceOriginLine origin={h.origin} compact />
                  <span className="block text-xs text-ink-muted">
                    {new Date(h.recordedAt).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {i === 0 && ingredient.unitPrice !== null && ' · prezzo corrente'}
                    {h.unit !== ingredient.unit && ` · registrato in ${UNIT_SHORT[h.unit]}`}
                  </span>
                </div>
                <span className="shrink-0 font-mono tnum text-sm font-semibold text-ink">
                  {h.productUnitPrice !== null
                    ? formatUnitPrice(h.productUnitPrice, ingredient.unit)
                    : formatUnitPrice(h.unitPrice, h.unit)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {history !== null && history.length === 20 && (
          <p className="mt-1 text-xs text-ink-muted">Mostrati gli ultimi 20 prezzi.</p>
        )}
      </section>
    </div>
  );
}
