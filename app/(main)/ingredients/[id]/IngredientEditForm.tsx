'use client';

// =============================================================================
// app/(main)/ingredients/[id]/IngredientEditForm.tsx
// Modifica ingrediente + rettifica stock. Tutti i dati (ingrediente, fornitori,
// giacenza, permessi) arrivano dal SERVER via props (P0-1).
// =============================================================================

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { UNIT_LABELS, UNIT_SHORT } from '@/lib/utils';
import { hasPriceEdit, ingredientEditFields, ingredientPricePreview } from '@/modules/catalog/ingredient-edit';
import { updateIngredientAction, deactivateIngredientAction } from '@/modules/catalog/actions';
import { VatRateSelect } from '@/components/ui/VatRateSelect';
import { Button } from '@/components/ui/Button';
import { useIngredientForm } from '@/components/ingredients/useIngredientForm';
import { StockAdjustPanel } from '@/components/inventory/StockAdjustPanel';
import { ThresholdForm } from '@/components/inventory/ThresholdForm';
import type { IngredientProduct } from '@/modules/catalog/types';
import type { UnitOfMeasure } from '@/lib/database.types';
import type { ExpectedStock } from '@/lib/fact-state';

const UNITS: UnitOfMeasure[] = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'];
export interface SupplierOption { id: string; name: string; email?: string | null }

const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';
const optClass   = 'text-ink-muted font-normal text-xs';

export function IngredientEditForm({
  ingredient,
  suppliers,
  currentQuantity,
  hasLevel,
  minThreshold,
  expected,
  canAdjust,
}: {
  ingredient: IngredientProduct;
  suppliers: SupplierOption[];
  currentQuantity: number;
  hasLevel: boolean;
  minThreshold: number | null;
  expected: ExpectedStock | null;
  canAdjust: boolean;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [deactivationError, setDeactivationError] = useState('');
  // Un refresh di magazzino non deve sostituire la versione su cui si sta scrivendo.
  const [original] = useState(ingredient);
  const [unit, setUnit] = useState(original.unit);
  const [priceDraft, setPriceDraft] = useState<string | null>(null);
  const preview = ingredientPricePreview(original, unit);
  const price = priceDraft ?? preview;
  const priceEdited = hasPriceEdit(preview, price);
  const currentSupplierMissing = original.supplierId && !suppliers.some(s => s.id === original.supplierId);

  const { state, pending, onSubmit, errorRef } = useIngredientForm((prev, formData) =>
    updateIngredientAction(original.id, prev, ingredientEditFields(original, formData)),
  );

  useEffect(() => {
    if (state.status === 'success') router.push('/ingredients');
  }, [state, router]);

  async function handleDeactivate() {
    setDeactivationError('');
    const res = await deactivateIngredientAction(ingredient.id);
    if (res.status === 'success') router.push('/ingredients');
    if (res.status === 'error') setDeactivationError(res.error);
  }

  return (
    <>
      <form method="post" onSubmit={onSubmit}>
        <fieldset disabled={!canAdjust} className="min-w-0 space-y-6">
          {!canAdjust && <legend className="text-sm text-ink-muted">Scheda in sola lettura</legend>}
        {state.status === 'error' && (
          <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}
            {state.code === 'ingredient_changed' && (
              <button type="button" className="block min-h-11 font-semibold underline" onClick={() => window.location.reload()}>
                Ricarica scheda
              </button>
            )}
          </div>
        )}

        <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="ingredient-edit-name" className={labelClass}>
                Nome <span className="text-danger">*</span>
              </label>
              <input
                id="ingredient-edit-name"
                name="name"
                type="text"
                required
                maxLength={200}
                defaultValue={original.name}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="ingredient-edit-unit" className={labelClass}>
                Unità <span className="text-danger">*</span>
              </label>
              <select id="ingredient-edit-unit" name="unit" disabled={hasLevel || priceEdited}
                value={unit} onChange={event => {
                  setUnit(event.target.value as UnitOfMeasure);
                  setPriceDraft(null);
                }} className={fieldClass}>
                {UNITS.map((u) => (
                  <option key={u} value={u}>{UNIT_LABELS[u]}</option>
                ))}
              </select>
              {(hasLevel || priceEdited) && <input type="hidden" name="unit" value={unit} />}
              {hasLevel && <p className="mt-1 text-xs text-ink-muted">L’unità resta quella dei movimenti di magazzino.</p>}
              {!hasLevel && priceEdited && <p className="mt-1 text-xs text-ink-muted">Per cambiare unità, prima ripristina il prezzo.</p>}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="ingredient-edit-sku" className={labelClass}>
                SKU / Codice <span className={optClass}>(opz.)</span>
              </label>
              <input
                id="ingredient-edit-sku"
                name="sku"
                type="text"
                maxLength={50}
                defaultValue={original.sku ?? ''}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="ingredient-edit-unitPrice" className={labelClass}>
                Prezzo (€/{UNIT_SHORT[unit]}) {original.unitPrice === null && <span className={optClass}>(opz.)</span>}
              </label>
              <input
                id="ingredient-edit-unitPrice"
                name="unitPrice"
                type="text"
                inputMode="decimal"
                required={original.unitPrice !== null}
                value={price}
                onChange={event => setPriceDraft(event.target.value)}
                aria-describedby="ingredient-price-help"
                className={fieldClass}
              />
              <p id="ingredient-price-help" aria-live="polite" className="mt-1 text-xs text-ink-muted">
                {priceEdited
                  ? 'Il nuovo prezzo verrà registrato come «inserito a mano».'
                  : unit !== original.unit && original.unitPrice !== null
                    ? preview ? `Prezzo convertito in €/${UNIT_SHORT[unit]}. L’origine resta invariata.` : 'Inserisci il prezzo per la nuova unità di misura.'
                    : 'Il prezzo precedente resta nello storico.'}
              </p>
              {priceEdited && <button type="button" className="min-h-11 text-sm font-semibold underline" onClick={() => setPriceDraft(null)}>
                Ripristina prezzo
              </button>}
            </div>
          </div>

          <div>
            <label htmlFor="ingredient-edit-vatRate" className={labelClass}>
              Aliquota IVA d’acquisto <span className={optClass}>(opz. — il prezzo resta IVA esclusa)</span>
            </label>
            <VatRateSelect id="ingredient-edit-vatRate" defaultValue={original.vatRate} className={fieldClass} testId="ingredient-vat-rate" />
          </div>

          <div>
            <label htmlFor="ingredient-edit-supplierId" className={labelClass}>
              Fornitore <span className={optClass}>(opz.)</span>
            </label>
            <select
              id="ingredient-edit-supplierId"
              name="supplierId"
              defaultValue={original.supplierId ?? ''}
              className={fieldClass}
            >
              <option value="">— Nessun fornitore —</option>
              {currentSupplierMissing && <option value={original.supplierId!} disabled>
                {original.supplierName ?? 'Fornitore attuale'} (disattivato)
              </option>}
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.email ? `${s.name} — ${s.email}` : s.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ingredient-edit-notes" className={labelClass}>
              Note <span className={optClass}>(opz.)</span>
            </label>
            <textarea
              id="ingredient-edit-notes"
              name="notes"
              rows={2}
              maxLength={1000}
              defaultValue={original.notes ?? ''}
              className={`${fieldClass} resize-none`}
            />
          </div>
        </div>

        {canAdjust && <div className="flex gap-3">
          <Link
            href="/ingredients"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
          >
            Annulla
          </Link>
          <Button type="submit" loading={pending}
            className="min-h-11 flex-1 !whitespace-normal"
          >
            {pending ? 'Salvataggio…' : 'Salva modifiche'}
          </Button>
        </div>}
        </fieldset>
      </form>

      {/* Ancora #rettifica: gli alert magazzino linkano qui (alert → correzione). */}
      <div id="rettifica" className="scroll-mt-8">
        <StockAdjustPanel
          ingredientId={ingredient.id}
          ingredientName={ingredient.name}
          unit={ingredient.unit}
          initialQuantity={currentQuantity}
          hasLevel={hasLevel}
          expected={expected}
          canAdjust={canAdjust}
        />
      </div>

      {ingredient.isActive && (
        <ThresholdForm ingredientId={ingredient.id} unit={ingredient.unit} threshold={minThreshold} canEdit={canAdjust} />
      )}
      {canAdjust && ingredient.isActive && (
        <div className="mt-8 border border-danger-soft rounded-xl p-5">
          <h3 className="text-sm font-semibold text-danger mb-1">Disattiva ingrediente</h3>
          {deactivationError && <p role="alert" className="mb-2 text-sm text-danger">{deactivationError}</p>}
          <p className="text-xs text-ink-muted mb-4">
            L&apos;ingrediente verrà escluso da nuove ricette e ordini.
          </p>
          {!confirming ? (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="inline-flex min-h-[44px] items-center px-4 py-2 text-sm font-semibold text-danger border border-danger-soft rounded-lg hover:bg-danger-light transition-colors"
            >
              Disattiva
            </button>
          ) : (
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-ink border border-border rounded-lg hover:bg-surface-offset transition-colors"
              >
                Annulla
              </button>
              <button
                type="button"
                onClick={handleDeactivate}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-danger-fg bg-danger rounded-lg hover:bg-danger-hover transition-colors"
              >
                Conferma disattivazione
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
