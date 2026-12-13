'use client';

// =============================================================================
// app/(main)/recipes/new/NewRecipeForm.tsx
// Form creazione ricetta. Gli ingredienti disponibili arrivano dal SERVER via
// props (P0-1): niente fetch client che degrada a tendina muta.
// =============================================================================

import { useState, useActionState } from 'react';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { createRecipeAction } from '@/modules/catalog/actions';
import { VatRateSelect } from '@/components/ui/VatRateSelect';
import { SubmitButton } from '@/components/ui/SubmitButton';

const UNITS = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'] as const;

interface IngredientRow {
  key: number;
  ingredientProductId: string;
  quantity: string;
  unit: string;
}

export interface IngredientOption {
  id: string;
  name: string;
  unit: string;
}

let keyCounter = 0;

// Stile condiviso per campi
const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';

export function NewRecipeForm({ ingredientOptions, sellPriceHint }: { ingredientOptions: IngredientOption[]; sellPriceHint: string }) {
  const [state, formAction] = useActionState(createRecipeAction, IDLE_STATE);
  const [rows, setRows] = useState<IngredientRow[]>([
    { key: ++keyCounter, ingredientProductId: '', quantity: '', unit: 'g' },
  ]);

  function addRow() {
    setRows((prev) => [
      ...prev,
      { key: ++keyCounter, ingredientProductId: '', quantity: '', unit: 'g' },
    ]);
  }

  function removeRow(key: number) {
    setRows((prev) => prev.filter((r) => r.key !== key));
  }

  function updateRow(key: number, field: keyof IngredientRow, value: string) {
    const product = field === 'ingredientProductId' ? ingredientOptions.find(i => i.id === value) : null;
    setRows(prev => prev.map(row => {
      if (row.key !== key) return row;
      if (product) return { ...row, ingredientProductId: product.id, unit: product.unit, quantity: '' };
      return { ...row, [field]: value };
    }));
  }

  function handleSubmit(formData: FormData) {
    const ingredients = rows.map((r, idx) => ({
      ingredientProductId: r.ingredientProductId,
      quantity:            r.quantity,
      unit:                r.unit,
      sortOrder:           idx,
    }));
    formData.set('ingredients', JSON.stringify(ingredients));
    formAction(formData);
  }

  return (
    <form action={handleSubmit} className="space-y-6">
        {state.status === 'error' && (
          <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}
          </div>
        )}

        {/* Dati ricetta */}
        <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
          <h2 className="text-base font-bold text-ink">Dettagli ricetta</h2>

          <div className="grid grid-cols-6 gap-4">
            <div className="col-span-1">
              <label htmlFor="recipe-new-emoji" className={labelClass}>Emoji</label>
              <input
                id="recipe-new-emoji"
                name="emoji"
                type="text"
                maxLength={10}
                placeholder="🎂"
                className={`${fieldClass} text-center`}
              />
            </div>
            <div className="col-span-5">
              <label htmlFor="recipe-new-name" className={labelClass}>
                Nome <span className="text-danger">*</span>
              </label>
              <input
                id="recipe-new-name"
                name="name"
                type="text"
                required
                maxLength={200}
                placeholder="es. Torta Margherita"
                className={fieldClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="recipe-new-category" className={labelClass}>
                Categoria <span className="text-ink-muted font-normal text-xs">(opz.)</span>
              </label>
              <input
                id="recipe-new-category"
                name="category"
                type="text"
                maxLength={100}
                placeholder="es. Torte, Croissant…"
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="recipe-new-basePortions" className={labelClass}>
                Porzioni base <span className="text-danger">*</span>
              </label>
              <input
                id="recipe-new-basePortions"
                name="basePortions"
                type="number"
                required
                min={1}
                defaultValue={1}
                className={fieldClass}
              />
            </div>
          </div>

          <div>
            <label htmlFor="recipe-new-sellPricePerPortion" className={labelClass}>
              Prezzo di vendita per porzione (€){' '}
              <span className="text-ink-muted font-normal text-xs">({sellPriceHint} · opz. — abilita il margine nel food cost)</span>
            </label>
            <input
              id="recipe-new-sellPricePerPortion"
              name="sellPricePerPortion"
              type="number"
              step="0.01"
              min={0}
              placeholder="es. 4,50"
              className={fieldClass}
            />
          </div>

          <div>
            <label htmlFor="recipe-new-vatRate" className={labelClass}>
              Aliquota IVA di vendita{' '}
              <span className="text-ink-muted font-normal text-xs">(opz. — in regime ordinario serve per il margine)</span>
            </label>
            <VatRateSelect id="recipe-new-vatRate" defaultValue={null} className={fieldClass} testId="recipe-vat-rate" />
          </div>

          <div>
            <label htmlFor="recipe-new-notes" className={labelClass}>
              Note <span className="text-ink-muted font-normal text-xs">(opz.)</span>
            </label>
            <textarea
              id="recipe-new-notes"
              name="notes"
              rows={2}
              maxLength={2000}
              className={`${fieldClass} resize-none`}
            />
          </div>
        </div>

        {/* Ingredienti */}
        <div className="bg-surface-2 rounded-xl border border-border p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-ink">
              Ingredienti <span className="text-danger">*</span>
            </h2>
            <button
              type="button"
              onClick={addRow}
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
            >
              + Aggiungi riga
            </button>
          </div>

          <div className="space-y-3">
            {rows.map((row, idx) => (
              <div key={row.key} className="flex gap-2 items-center">
                <span className="text-xs text-ink-muted w-5 text-center font-mono">{idx + 1}</span>

                <select
                  aria-label={`Ingrediente riga ${idx + 1}`}
                  value={row.ingredientProductId}
                  onChange={(e) => updateRow(row.key, 'ingredientProductId', e.target.value)}
                  className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring bg-surface-2"
                >
                  <option value="">Seleziona ingrediente…</option>
                  {ingredientOptions.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>

                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Qtà"
                  aria-label={`Quantità riga ${idx + 1}`}
                  value={row.quantity}
                  onChange={(e) => updateRow(row.key, 'quantity', e.target.value)}
                  className="min-h-[44px] w-20 rounded-lg border border-border px-3 py-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
                />

                <select
                  aria-label={`Unità riga ${idx + 1}`}
                  value={row.unit}
                  onChange={(e) => updateRow(row.key, 'unit', e.target.value)}
                  className="min-h-[44px] w-24 rounded-lg border border-border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring bg-surface-2"
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>

                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeRow(row.key)}
                    className="text-ink-muted hover:text-danger transition-colors text-lg leading-none"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          {ingredientOptions.length === 0 && (
            <p className="mt-4 text-xs text-primary-hover bg-primary-light border border-primary-soft rounded-xl p-3">
              Nessun ingrediente disponibile.{' '}
              <Link href="/ingredients/new" className="underline font-semibold">
                Aggiungi ingredienti
              </Link>{' '}
              prima di creare una ricetta.
            </p>
          )}
        </div>

        <div className="flex gap-3">
          <Link
            href="/recipes"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
          >
            Annulla
          </Link>
          <SubmitButton
            pendingLabel="Salvataggio…"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            Salva ricetta
          </SubmitButton>
        </div>
      </form>
  );
}
