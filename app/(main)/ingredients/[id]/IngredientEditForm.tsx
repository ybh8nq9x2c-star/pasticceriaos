'use client';

// =============================================================================
// app/(main)/ingredients/[id]/IngredientEditForm.tsx
// Modifica ingrediente + rettifica stock. Tutti i dati (ingrediente, fornitori,
// giacenza, permessi) arrivano dal SERVER via props (P0-1).
// =============================================================================

import { useEffect, useState, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { IDLE_STATE, UNIT_LABELS } from '@/lib/utils';
import { updateIngredientAction, deactivateIngredientAction } from '@/modules/catalog/actions';
import { VatRateSelect } from '@/components/ui/VatRateSelect';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { StockAdjustPanel } from '@/components/inventory/StockAdjustPanel';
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
  expected,
  canAdjust,
}: {
  ingredient: IngredientProduct;
  suppliers: SupplierOption[];
  currentQuantity: number;
  hasLevel: boolean;
  expected: ExpectedStock | null;
  canAdjust: boolean;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);

  const [state, formAction] = useActionState(
    (prev: typeof IDLE_STATE, formData: FormData) =>
      updateIngredientAction(ingredient.id, prev, formData),
    IDLE_STATE,
  );

  useEffect(() => {
    if (state.status === 'success') router.push('/ingredients');
  }, [state, router]);

  async function handleDeactivate() {
    const res = await deactivateIngredientAction(ingredient.id);
    if (res.status === 'success') router.push('/ingredients');
  }

  return (
    <>
      <form action={formAction}>
        <fieldset disabled={!canAdjust} className="min-w-0 space-y-6">
          {!canAdjust && <legend className="text-sm text-ink-muted">Scheda in sola lettura</legend>}
        {state.status === 'error' && (
          <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}
          </div>
        )}

        <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
          <div className="grid grid-cols-2 gap-4">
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
                defaultValue={ingredient.name}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="ingredient-edit-unit" className={labelClass}>
                Unità <span className="text-danger">*</span>
              </label>
              <select id="ingredient-edit-unit" name="unit" disabled={hasLevel} defaultValue={ingredient.unit} className={fieldClass}>
                {UNITS.map((u) => (
                  <option key={u} value={u}>{UNIT_LABELS[u]}</option>
                ))}
              </select>
              {hasLevel && (
                <>
                  <input type="hidden" name="unit" value={ingredient.unit} />
                  <p className="mt-1 text-xs text-ink-muted">L’unità resta quella dei movimenti di magazzino.</p>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="ingredient-edit-sku" className={labelClass}>
                SKU / Codice <span className={optClass}>(opz.)</span>
              </label>
              <input
                id="ingredient-edit-sku"
                name="sku"
                type="text"
                maxLength={100}
                defaultValue={ingredient.sku ?? ''}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="ingredient-edit-unitPrice" className={labelClass}>
                Prezzo unitario (€) <span className={optClass}>(opz.)</span>
              </label>
              <input
                id="ingredient-edit-unitPrice"
                name="unitPrice"
                type="number"
                step="any"
                min="0"
                defaultValue={ingredient.unitPrice ?? ''}
                className={fieldClass}
              />
              {/* ADR 007: cambiarlo registra un evento «inserito a mano»; il precedente resta nello storico. */}
              <p className="mt-1 text-xs text-ink-muted">Se lo cambi, risulterà «inserito a mano»; il prezzo di prima resta nello storico.</p>
            </div>
          </div>

          <div>
            <label htmlFor="ingredient-edit-vatRate" className={labelClass}>
              Aliquota IVA d’acquisto <span className={optClass}>(opz. — il prezzo resta IVA esclusa)</span>
            </label>
            <VatRateSelect id="ingredient-edit-vatRate" defaultValue={ingredient.vatRate} className={fieldClass} testId="ingredient-vat-rate" />
          </div>

          <div>
            <label htmlFor="ingredient-edit-supplierId" className={labelClass}>
              Fornitore <span className={optClass}>(opz.)</span>
            </label>
            <select
              id="ingredient-edit-supplierId"
              name="supplierId"
              defaultValue={ingredient.supplierId ?? ''}
              className={fieldClass}
            >
              <option value="">— Nessun fornitore —</option>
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
              maxLength={2000}
              defaultValue={ingredient.notes ?? ''}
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
          <SubmitButton
            pendingLabel="Salvataggio…"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            Salva modifiche
          </SubmitButton>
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

      {canAdjust && ingredient.isActive && (
        <div className="mt-8 border border-danger-soft rounded-xl p-5">
          <h3 className="text-sm font-semibold text-danger mb-1">Disattiva ingrediente</h3>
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
