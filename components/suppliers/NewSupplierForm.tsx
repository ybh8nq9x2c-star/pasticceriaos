'use client';

// =============================================================================
// components/suppliers/NewSupplierForm.tsx — form del nuovo fornitore.
// 100: aperto da una pratica DDT (`/suppliers/new?pratica=…`) arriva con i dati LETTI sul documento già
// compilati (modificabili) e, salvando, collega il fornitore alla pratica e torna lì.
// =============================================================================

import { useActionState } from 'react';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { createSupplierAction } from '@/modules/catalog/actions';
import { addPracticeSupplierAction } from '@/modules/goods-receipts/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';
const optClass   = 'text-ink-muted font-normal text-xs';

export interface PracticeContext {
  receiptId: string;
  ddt: string;
  defaults: { name: string; email: string; phone: string; notes: string };
  /** Dati che il DDT non riporta: si scrivono a mano (l'email è obbligatoria nell'anagrafica). */
  missing: string[];
}

export function NewSupplierForm({ practice }: { practice: PracticeContext | null }) {
  const [state, formAction] = useActionState(practice ? addPracticeSupplierAction : createSupplierAction, IDLE_STATE);
  const back = practice ? `/receipts/${practice.receiptId}#pratica` : '/suppliers';
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-xl mx-auto">
      <div className="mb-6">
        <Link href={back} className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← {practice ? `Pratica ${practice.ddt}` : 'Fornitori'}
        </Link>
        <h1 className="text-3xl font-bold text-ink mt-3">Nuovo fornitore</h1>
        {practice && (
          <p className="mt-2 text-sm text-ink-muted" data-testid="supplier-from-practice">
            Dati letti sul {practice.ddt}: controllali e salva. Il fornitore viene collegato alla pratica e torni alla riga in corso.
            {practice.missing.length > 0 && ` Sul DDT non c'è: ${practice.missing.join(', ')}.`}
          </p>
        )}
      </div>

      <div className="bg-surface-2 rounded-xl border border-border p-6">
        <form action={formAction} className="space-y-5">
          {practice && <input type="hidden" name="receiptId" value={practice.receiptId} />}
          {state.status === 'error' && (
            <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">{state.error}</div>
          )}
          {state.status === 'success' && (
            <div className="rounded-xl bg-success-light border border-success-soft p-3 text-sm text-success-strong">{state.message}</div>
          )}

          <div>
            <label htmlFor="supplier-new-name" className={labelClass}>Nome <span className="text-danger">*</span></label>
            <input id="supplier-new-name" name="name" type="text" required maxLength={200} defaultValue={practice?.defaults.name}
              placeholder="es. Farine e Cereali Srl" className={fieldClass} />
          </div>

          <div>
            <label htmlFor="supplier-new-email" className={labelClass}>Email <span className="text-danger">*</span></label>
            <input id="supplier-new-email" name="email" type="email" required defaultValue={practice?.defaults.email}
              placeholder="ordini@fornitore.it" className={fieldClass} />
          </div>

          <div>
            <label htmlFor="supplier-new-phone" className={labelClass}>Telefono <span className={optClass}>(opz.)</span></label>
            <input id="supplier-new-phone" name="phone" type="tel" maxLength={50} defaultValue={practice?.defaults.phone}
              placeholder="+39 02 1234567" className={fieldClass} />
          </div>

          <div>
            <label htmlFor="supplier-new-notes" className={labelClass}>Note <span className={optClass}>(opz.)</span></label>
            <textarea id="supplier-new-notes" name="notes" rows={3} maxLength={1000} defaultValue={practice?.defaults.notes}
              placeholder="Eventuali note sul fornitore…" className={`${fieldClass} resize-none`} />
          </div>

          <div className="flex gap-3 pt-1">
            <Link href={back}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors">
              Annulla
            </Link>
            <SubmitButton pendingLabel="Salvataggio…"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors">
              {practice ? 'Salva e collega alla pratica' : 'Salva fornitore'}
            </SubmitButton>
          </div>
        </form>
      </div>
    </div>
  );
}
