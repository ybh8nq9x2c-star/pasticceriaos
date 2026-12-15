'use client';

// =============================================================================
// app/(main)/ingredients/new/NewIngredientForm.tsx
// Form creazione ingrediente. Fornitori e catalogo anti-doppione arrivano dal
// SERVER via props (P0-1): niente fetch client che degradano a liste mute.
// =============================================================================

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ReactivateIngredient } from '@/components/ingredients/ReactivateIngredient';
import { UNIT_LABELS, cn } from '@/lib/utils';
import { createIngredientAction } from '@/modules/catalog/actions';
import { normalizeName, suggestProducts, type CatalogProductRef } from '@/modules/goods-receipts/matching';
import { Button } from '@/components/ui/Button';
import { useIngredientForm } from '@/components/ingredients/useIngredientForm';
import { VatRateSelect } from '@/components/ui/VatRateSelect';
import { supplierLabel } from '@/lib/entity-label';

export interface SupplierOption { id: string; name: string; email?: string | null }

const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';
const optClass   = 'text-ink-muted font-normal text-xs';

const UNITS = [
  { value: 'g',       label: 'Grammi (g)' },
  { value: 'kg',      label: 'Chilogrammi (kg)' },
  { value: 'ml',      label: 'Millilitri (ml)' },
  { value: 'l',       label: 'Litri (l)' },
  { value: 'pz',      label: 'Pezzi (pz)' },
  { value: 'bustina', label: 'Bustine' },
  { value: 'foglio',  label: 'Fogli' },
] as const;

export function NewIngredientForm({
  suppliers,
  catalog,
  inactive,
}: {
  suppliers: SupplierOption[];
  catalog: CatalogProductRef[];
  inactive: Pick<CatalogProductRef, 'id' | 'name' | 'unit'>[];
}) {
  const router = useRouter();
  const { state, pending, onSubmit, errorRef } = useIngredientForm(createIngredientAction);
  const [supplierId, setSupplierId] = useState('');
  const [name, setName] = useState('');

  // Anti-doppione: suggerimenti per nome simile (logica pura riusata dal matcher).
  const suggestions = useMemo(
    () => (name.trim().length >= 2 ? suggestProducts(catalog, name, 4) : []),
    [catalog, name],
  );
  const exactDuplicate = suggestions.find((s) => s.matchedBy === 'name');
  // Il vincolo di unicità del nome comprende anche le schede disattivate.
  const archived = useMemo(() => {
    const query = normalizeName(name);
    return query ? inactive.filter((item) => normalizeName(item.name) === query) : [];
  }, [inactive, name]);

  return (
    <div className="bg-surface-2 rounded-xl border border-border p-6">
      <form method="post" onSubmit={onSubmit} className="space-y-5">
        {state.status === 'error' && (
          <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}
          </div>
        )}
        {state.status === 'success' && (
          <div className="rounded-xl bg-success-light border border-success-soft p-3 text-sm text-success-strong">
            {state.message}
          </div>
        )}

        <div>
          <label htmlFor="ingredient-new-name" className={labelClass}>
            Nome <span className="text-danger">*</span>
          </label>
          <input
            id="ingredient-new-name"
            name="name"
            type="text"
            required
            maxLength={200}
            placeholder="es. Farina 00"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={fieldClass}
            autoComplete="off"
            aria-describedby={archived.length ? 'ingredient-inactive-match' : undefined}
          />
          {archived.length > 0 && (
            <div id="ingredient-inactive-match" className="mt-2 space-y-2 rounded-xl bg-warning-light p-3" aria-live="polite">
              <p className="text-sm text-warning-strong">
                Questo nome è già in uso. Riattiva la scheda disattivata per conservarne lo storico oppure scegli un altro nome.
              </p>
              {archived.map((item) => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                  <Link href={`/ingredients/${item.id}`} className="link inline-flex min-h-11 items-center text-sm font-semibold [overflow-wrap:anywhere]">
                    {item.name} ({UNIT_LABELS[item.unit]})
                  </Link>
                  <ReactivateIngredient
                    ingredientId={item.id}
                    name={item.name}
                    onSuccess={(id) => router.replace(`/ingredients/${id}`)}
                  />
                </div>
              ))}
            </div>
          )}
          {suggestions.length > 0 && (
            <div className="mt-2 rounded-xl bg-warning-light p-3">
              <p className="text-xs font-semibold text-warning-strong mb-2">
                {exactDuplicate
                  ? 'Esiste già un ingrediente attivo con questo nome.'
                  : 'Forse intendi uno di questi ingredienti?'}
              </p>
              <ul className="space-y-1.5">
                {suggestions.map((s) => (
                  <li key={s.product.id} className="flex items-center justify-between gap-2">
                    <span className="text-sm text-ink truncate">
                      {s.product.name}{' '}
                      <span className="text-xs text-ink-muted">({UNIT_LABELS[s.product.unit]})</span>
                    </span>
                    <Link
                      href={`/ingredients/${s.product.id}`}
                      className="shrink-0 text-xs font-semibold text-primary link"
                    >
                      Usa questo →
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="ingredient-new-unit" className={labelClass}>
              Unità di misura <span className="text-danger">*</span>
            </label>
            <select id="ingredient-new-unit" name="unit" required className={fieldClass}>
              <option value="">Seleziona…</option>
              {UNITS.map((u) => (
                <option key={u.value} value={u.value}>{u.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ingredient-new-sku" className={labelClass}>
              SKU <span className={optClass}>(opz.)</span>
            </label>
            <input
              id="ingredient-new-sku"
              name="sku"
              type="text"
              maxLength={50}
              placeholder="es. FAR001"
              className={fieldClass}
            />
          </div>
        </div>

        <div>
          <label htmlFor="ingredient-new-unitPrice" className={labelClass}>
            Prezzo per unità (€) <span className={optClass}>(opz.)</span>
          </label>
          <input
            id="ingredient-new-unitPrice"
            name="unitPrice"
            type="text"
            inputMode="decimal"
            placeholder="es. 1,25"
            className={fieldClass}
          />
        </div>

        <div>
          <label htmlFor="ingredient-new-vatRate" className={labelClass}>
            Aliquota IVA d’acquisto <span className={optClass}>(opz. — il prezzo resta IVA esclusa)</span>
          </label>
          <VatRateSelect id="ingredient-new-vatRate" defaultValue={null} className={fieldClass} testId="ingredient-vat-rate" />
        </div>

        <div>
          <label htmlFor="ingredient-new-supplierId" className={labelClass}>
            Fornitore <span className={optClass}>(opz. — necessario per il riordino automatico)</span>
          </label>
          <select
            id="ingredient-new-supplierId"
            name="supplierId"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className={fieldClass}
          >
            <option value="">— Nessun fornitore —</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>{supplierLabel(s)}</option>
            ))}
          </select>
          <p
            className={cn(
              'mt-1.5 flex items-start gap-1.5 text-xs text-warning-strong',
              supplierId !== '' && 'invisible',
            )}
            aria-hidden={supplierId !== ''}
          >
            <span aria-hidden="true">⚠</span>
            <span>
              Senza fornitore questo ingrediente <strong>non comparirà</strong> nei suggerimenti di
              riordino automatico. Puoi assegnarlo anche dopo, dalla lista ingredienti.
            </span>
          </p>
        </div>

        <div>
          <label htmlFor="ingredient-new-notes" className={labelClass}>
            Note <span className={optClass}>(opz.)</span>
          </label>
          <textarea
            id="ingredient-new-notes"
            name="notes"
            rows={2}
            maxLength={1000}
            placeholder="Eventuali note sull'ingrediente…"
            className={`${fieldClass} resize-none`}
          />
        </div>

        <div className="flex gap-3 pt-1">
          <Link
            href="/ingredients"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
          >
            Annulla
          </Link>
          <Button type="submit" loading={pending}
            disabled={archived.length > 0}
            className="min-h-11 flex-1 !whitespace-normal"
          >
            {pending ? 'Salvataggio…' : 'Salva ingrediente'}
          </Button>
        </div>
      </form>
    </div>
  );
}
