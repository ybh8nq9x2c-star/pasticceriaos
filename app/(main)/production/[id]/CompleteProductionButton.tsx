'use client';

// =============================================================================
// <CompleteProductionButton> — il gesto contabile più importante del sistema.
// V5: prima del sì il dialog mostra il PREFLIGHT (modules/production/preflight,
// stesse regole della RPC 066): consumi per ingrediente con unità, lotti FEFO
// che verranno usati, lotti scaduti non usati, righe che richiedono una scelta.
// Il bottone dice la scelta («Conferma con N righe saltate»): stesso numero di
// tocchi (T4). Un errore dell'action resta NEL dialog, accanto al comando
// (ConfirmDialog non si chiude se onConfirm restituisce false).
// R4 (092): la conferma porta una chiave stabile (un secondo invio restituisce
// l'esito già registrato, non un secondo consumo) e, se la resa è stata diversa,
// i pezzi OTTENUTI per ricetta. Gli ingredienti restano quelli della ricetta per
// le infornate intere: nessuna riduzione proporzionale.
// =============================================================================

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { PreflightSummary } from '@/components/production/PreflightSummary';
import { completePlanAction } from '@/modules/production/actions';
import { newRequestKey } from '@/lib/device-draft';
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
  // Una chiave per questa conferma: resta la stessa se il tocco viene ripetuto.
  const [requestKey] = useState(() => newRequestKey());
  /** Pezzi ottenuti scritti dall'operatore, per ricetta. Vuoto = la resa della ricetta. */
  const [obtained, setObtained] = useState<Record<string, string>>({});
  const rows = preflight?.output ?? [];
  const invalidObtained = rows.some((r) => {
    const raw = (obtained[r.recipeId] ?? '').trim();
    return raw !== '' && !/^\d{1,6}$/.test(raw);
  });

  async function confirm(): Promise<boolean> {
    setError(null);
    if (invalidObtained) {
      setError('Scrivi i pezzi ottenuti come numero intero, oppure lascia vuoto.');
      return false;
    }
    const actuals = rows
      .map((r) => ({ recipeId: r.recipeId, raw: (obtained[r.recipeId] ?? '').trim(), expected: r.quantity }))
      .filter((r) => r.raw !== '' && Number(r.raw) !== r.expected)
      .map((r) => ({ recipeId: r.recipeId, actualOutput: Number(r.raw) }));
    const res = await completePlanAction(planId, { requestKey, actuals });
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
          'inline-flex items-center justify-center gap-2 min-h-[44px] w-full py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors'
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
          {rows.length > 0 && (
            <details className="rounded-lg border border-border px-3 py-2" data-testid="complete-production-yield">
              <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-semibold text-ink">
                Hai ottenuto un numero di pezzi diverso?
              </summary>
              <div className="space-y-2 pb-1">
                <p className="text-xs text-ink-muted">
                  Scrivi i pezzi usciti davvero: a banco vanno quelli. Gli ingredienti restano quelli della ricetta per le
                  infornate fatte: non li riduco in proporzione.
                </p>
                {rows.map((r) => (
                  <label key={r.recipeId} className="flex items-center justify-between gap-3 text-sm text-ink">
                    <span className="min-w-0 break-words">{r.recipeName} <span className="text-xs text-ink-muted">· previsti {r.quantity}</span></span>
                    <input
                      inputMode="numeric"
                      placeholder={String(r.quantity)}
                      value={obtained[r.recipeId] ?? ''}
                      onChange={(e) => setObtained((cur) => ({ ...cur, [r.recipeId]: e.target.value }))}
                      aria-label={`Pezzi ottenuti di ${r.recipeName}`}
                      data-testid="complete-production-obtained"
                      className="h-11 w-24 shrink-0 rounded-lg border border-border bg-surface-2 px-2 text-right font-mono tnum"
                    />
                  </label>
                ))}
              </div>
            </details>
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
