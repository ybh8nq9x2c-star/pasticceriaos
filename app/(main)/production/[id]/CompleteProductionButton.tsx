'use client';

// =============================================================================
// <CompleteProductionButton> — il gesto contabile più importante del sistema.
// V5: prima del sì il dialog mostra il PREFLIGHT (modules/production/preflight,
// stesse regole della RPC 066): consumi per ingrediente con unità, lotti FEFO
// che verranno usati, lotti scaduti non usati, righe che richiedono una scelta.
// Il bottone dice la scelta («Conferma con N righe saltate»): stesso numero di
// tocchi (T4). Un errore dell'action resta NEL dialog, accanto al comando
// (ConfirmDialog non si chiude se onConfirm restituisce false).
// =============================================================================

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { PreflightSummary } from '@/components/production/PreflightSummary';
import { completePlanAction } from '@/modules/production/actions';
import type { PreflightResult } from '@/modules/production/preflight';

export function completeLabel(preflight: PreflightResult | null): string {
  if (!preflight) return 'Sì, ho prodotto questo';
  const skipped = preflight.exceptions.filter((e) => e.kind === 'unit_incompatible' || e.kind === 'ingredient_unreadable').length;
  if (skipped > 0) return `Conferma con ${skipped} rig${skipped === 1 ? 'a saltata' : 'he saltate'}`;
  const short = preflight.exceptions.filter((e) => e.kind === 'insufficient_stock').length;
  if (short > 0) return 'Conferma anche sotto zero';
  return 'Sì, ho prodotto questo';
}

export function CompleteProductionButton({
  planId,
  recipeCount,
  totalPortions,
  ingredientCount,
  shortageCount,
  preflight,
  className,
}: {
  planId: string;
  recipeCount: number;
  totalPortions: number;
  ingredientCount: number | null;
  shortageCount: number;
  /** null = anteprima non disponibile (lettura fallita): lo si dice, non si inventa. */
  preflight: PreflightResult | null;
  className?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm(): Promise<boolean> {
    setError(null);
    const res = await completePlanAction(planId);
    if (res.status === 'error') {
      setError(res.error);
      return false; // il dialog resta aperto con l'esito accanto al comando
    }
    router.refresh();
    return true;
  }

  const pieces = preflight?.totals.pieces ?? totalPortions;
  const ingredients = preflight?.totals.ingredients ?? ingredientCount;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        data-testid="complete-production"
        className={
          className ??
          'w-full py-3 bg-primary text-primary-fg rounded-xl text-sm font-semibold hover:bg-primary-hover transition-colors'
        }
      >
        Conferma produzione eseguita
      </button>

      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Confermi la produzione?"
        confirmLabel={completeLabel(preflight)}
        confirmVariant="primary"
        onConfirm={confirm}
        size="md"
      >
        <div className="f0b-page space-y-3 break-words text-sm">
          <p className="text-ink">
            Metti a banco <strong>{pieces} pezz{pieces === 1 ? 'o' : 'i'}</strong> ({recipeCount} ricett
            {recipeCount === 1 ? 'a' : 'e'}) e scali{' '}
            {ingredients === null ? 'gli ingredienti usati' : <strong>{ingredients} ingredient{ingredients === 1 ? 'e' : 'i'}</strong>}
            {' '}dal magazzino.
          </p>
          {preflight ? (
            <div className="max-h-[50vh] overflow-y-auto pr-1">
              <PreflightSummary result={preflight} />
            </div>
          ) : (
            <>
              <p className="rounded-lg bg-surface-offset px-3 py-2 text-xs text-ink-muted" role="status">
                Anteprima dei consumi non disponibile in questo momento: la conferma funziona lo stesso, e l&apos;esito
                dirà cosa è stato scaricato.
              </p>
              {shortageCount > 0 && (
                <p className="rounded-lg bg-warning-light px-3 py-2 text-xs text-warning-strong">
                  Attenzione: per {shortageCount} ingredient{shortageCount === 1 ? 'e' : 'i'} la scorta registrata non basta.
                </p>
              )}
            </>
          )}
          <p className="text-xs text-ink-muted">
            Se le infornate reali sono diverse dal piano, prima correggi le quantità nel piano, poi conferma. Finché non
            confermi, il magazzino non sa cosa hai usato né cosa hai prodotto.
          </p>
          {error && (
            <p role="alert" className="rounded-lg bg-danger-light px-3 py-2 text-xs text-danger-hover" data-testid="complete-production-error">
              {error} Il magazzino non è cambiato: correggi e riprova da qui.
            </p>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}
