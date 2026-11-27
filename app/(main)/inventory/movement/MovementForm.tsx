'use client';

// =============================================================================
// app/(main)/inventory/movement/MovementForm.tsx
// Movimento manuale di magazzino MATERIE PRIME. Gli ingredienti arrivano dal
// SERVER via props (P0-1). Per l'invenduto dei PRODOTTI FINITI c'è il flusso
// dedicato sulla dashboard (dominio separato: mai mischiare i due ledger).
// =============================================================================

import { useEffect, useState, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { recordMovementAction } from '@/modules/inventory/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { HelpInlineHint } from '@/components/help/HelpInlineHint';

export interface IngredientOption { id: string; name: string; unit: string }

const MOVEMENT_TYPES = [
  { value: 'purchase_receipt', label: 'Acquisto ricevuto' },
  { value: 'waste',             label: 'Scarico / Scarto' },
  { value: 'manual_adjustment', label: 'Rettifica manuale' },
  { value: 'initial_stock',     label: 'Stock iniziale' },
] as const;

const fieldClass = 'w-full rounded-xl border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-ring focus:border-primary bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';

export function MovementForm({ ingredients }: { ingredients: IngredientOption[] }) {
  const router = useRouter();
  const [movType, setMovType] = useState('purchase_receipt');
  const [state, formAction] = useActionState(recordMovementAction, IDLE_STATE);

  useEffect(() => {
    if (state.status === 'success') router.push('/inventory');
  }, [state, router]);

  return (
    <form action={formAction} className="space-y-6">
      {state.status === 'error' && (
        <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
          {state.error}
        </div>
      )}

      <div className="bg-surface-2 rounded-2xl border border-border p-6 space-y-5">
        <div>
          <label htmlFor="movement-movementType" className={labelClass}>
            Tipo movimento <span className="text-danger">*</span>
          </label>
          <select
            id="movement-movementType"
            name="movementType"
            value={movType}
            onChange={(e) => setMovType(e.target.value)}
            className={fieldClass}
          >
            {MOVEMENT_TYPES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
          {movType === 'purchase_receipt' && (
            <HelpInlineHint tone="warning" className="mt-1.5">
              Per una consegna vera del fornitore usa <Link href="/receipts/new" className="underline font-semibold">Ricevimenti</Link>:
              registra lotti, scadenza e collega l’ordine. Qui è solo per correzioni fuori ciclo.
            </HelpInlineHint>
          )}
        </div>

        <div>
          <label htmlFor="movement-ingredientProductId" className={labelClass}>
            Ingrediente <span className="text-danger">*</span>
          </label>
          <select id="movement-ingredientProductId" name="ingredientProductId" required className={fieldClass}>
            <option value="">Seleziona ingrediente…</option>
            {ingredients.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} ({i.unit})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="movement-quantityDelta" className={labelClass}>
              Quantità <span className="text-danger">*</span>
            </label>
            <input
              id="movement-quantityDelta"
              name="quantityDelta"
              type="number"
              step="0.001"
              required
              placeholder="0.00"
              className={`${fieldClass} font-mono`}
            />
          </div>
          <div>
            <label htmlFor="movement-unit" className={labelClass}>
              Unità <span className="text-danger">*</span>
            </label>
            <select id="movement-unit" name="unit" className={fieldClass}>
              {['g','kg','ml','l','pz','bustina','foglio'].map((u) => (
                <option key={u} value={u}>{u}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="movement-notes" className={labelClass}>
            Note
            {movType === 'manual_adjustment'
              ? <span className="text-danger"> *</span>
              : <span className="text-ink-muted font-normal text-xs"> (opz.)</span>
            }
          </label>
          <textarea
            id="movement-notes"
            name="notes"
            rows={2}
            maxLength={500}
            required={movType === 'manual_adjustment'}
            placeholder={movType === 'manual_adjustment' ? 'Motivo della rettifica (obbligatorio)' : ''}
            className={`${fieldClass} resize-none`}
          />
        </div>
      </div>

      <div className="flex gap-3">
        <Link
          href="/inventory"
          className="flex-1 py-3 text-center rounded-xl border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
        >
          Annulla
        </Link>
        <SubmitButton
          pendingLabel="Registrazione…"
          className="flex-1 py-3 bg-primary text-primary-fg rounded-xl text-sm font-semibold hover:bg-primary-hover transition-colors"
        >
          Registra movimento
        </SubmitButton>
      </div>
    </form>
  );
}
