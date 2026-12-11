'use client';

// =============================================================================
// <VatRegimeField> — scelta del regime IVA, condivisa da registrazione e
// impostazioni. Le opzioni seguono la forma giuridica (una società ha solo
// l'ordinario) e sotto si legge cosa cambia nei conti. Le regole sono in
// modules/identity/fiscal-regime.ts; lo schema e il vincolo DB 104 le ricontrollano.
// =============================================================================

import {
  VAT_REGIMES,
  VAT_REGIME_HINTS,
  VAT_REGIME_LABELS,
  allowedVatRegimes,
  fiscalPolicy,
  normalizeVatRegime,
} from '@/modules/identity/fiscal-regime';
import { normalizeLegalForm } from '@/modules/identity/vat';

export function VatRegimeField({
  idPrefix,
  legalForm,
  value,
  onChange,
}: {
  idPrefix: string;
  legalForm: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const form = normalizeLegalForm(legalForm);
  const allowed = allowedVatRegimes(form);
  const regime = normalizeVatRegime(value);
  // Una scelta non più ammessa (forma cambiata in società) non si invia: vale l'ordinario.
  const selected = regime && allowed.includes(regime) ? regime : null;
  const policy = fiscalPolicy(selected, form);
  const onlyOrdinario = allowed.length === 1;

  return (
    <fieldset>
      <legend className="block text-sm font-medium text-ink mb-1.5">Regime IVA</legend>
      <input type="hidden" name="vatRegime" value={selected ?? (onlyOrdinario ? 'ordinario' : '')} />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup">
        {VAT_REGIMES.map((r) => {
          const disabled = !allowed.includes(r);
          const checked = selected === r || (onlyOrdinario && r === 'ordinario');
          return (
            <label
              key={r}
              htmlFor={`${idPrefix}-vatRegime-${r}`}
              className={`flex min-h-[44px] cursor-pointer gap-2 rounded-lg border px-3 py-2.5 text-sm ${
                checked ? 'border-focus bg-surface-2' : 'border-border'
              } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
            >
              <input
                id={`${idPrefix}-vatRegime-${r}`}
                type="radio"
                name={`${idPrefix}-vatRegime-choice`}
                value={r}
                checked={checked}
                disabled={disabled}
                onChange={() => onChange(r)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium text-ink">{VAT_REGIME_LABELS[r]}</span>
                <span className="block text-xs text-ink-muted">{VAT_REGIME_HINTS[r]}</span>
              </span>
            </label>
          );
        })}
      </div>
      <p className="mt-1.5 text-xs text-ink-muted" data-testid={`${idPrefix}-vat-policy`}>
        {onlyOrdinario ? 'Una società è in regime ordinario. ' : ''}
        {policy.summary} Se hai dubbi sul tuo regime, chiedi al commercialista.
      </p>
    </fieldset>
  );
}
