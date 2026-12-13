'use client';

// =============================================================================
// <CompleteProductionButton> — il gesto contabile più importante del sistema.
// V5: prima del sì il dialog mostra il PREFLIGHT (modules/production/preflight,
// stesse regole della RPC 066): consumi per ingrediente con unità, lotti FEFO
// che verranno usati, lotti scaduti non usati, righe che richiedono una scelta.
// La pagina mostra il comando solo per ricette senza righe da correggere.
// Un errore dell'action resta NEL dialog, accanto al comando
// (ConfirmDialog non si chiude se onConfirm restituisce false).
// R4 (092): la conferma porta una chiave stabile (un secondo invio restituisce
// l'esito già registrato, non un secondo consumo) e, se la resa è stata diversa,
// i pezzi ottenuti per ricetta. La resa è indipendente dai consumi dichiarati.
// =============================================================================

import { useState } from 'react';
import { UsageEditor, StockPreview } from '@/components/production/UsageEditor';
import { usageFor, type UsageDraft, type Alternative } from '@/modules/production/actual-usage';
import { useRouter } from 'next/navigation';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { PreflightSummary } from '@/components/production/PreflightSummary';
import { completePlanAction } from '@/modules/production/actions';
import { newRequestKey } from '@/lib/device-draft';
import type { PreflightResult } from '@/modules/production/preflight';

export function completeLabel(preflight: PreflightResult | null): string {
  if (!preflight) return 'Sì, ho prodotto questo';
  const short = preflight.exceptions.filter((e) => e.kind === 'insufficient_stock').length;
  if (short > 0) return 'Conferma anche sotto zero';
  return 'Sì, ho prodotto questo';
}

export function CompleteProductionButton({
  planId,
  recipeCount,
  totalPortions,
  products,
  preflight,
  className,
}: {
  planId: string;
  recipeCount: number;
  totalPortions: number;
  products: Alternative[];
  preflight: PreflightResult;
  className?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Una chiave per questa conferma: resta la stessa se il tocco viene ripetuto.
  const [requestKey] = useState(() => newRequestKey());
  /** Pezzi ottenuti scritti dall'operatore, per ricetta. Vuoto = la resa della ricetta. */
  const [obtained, setObtained] = useState<Record<string, string>>({});
  const [drafts,setDrafts] = useState<Record<string,UsageDraft>>({});
  const pending = (preflight.versions ?? []).filter(v => v.total > v.posted);
  const declarations = pending.map(v => usageFor(v, drafts[v.current.recipeId], products));
  const customized = declarations.some(d => d.usage.lines.length || d.choice.fingerprint !== d.usage.seen);
  const rows = declarations.map(({ choice, usage }) => ({
    recipeId:choice.recipeId, recipeName:choice.name, quantity:choice.output * usage.batches,
  }));
  const missingYield = declarations.some(d => d.reduced && !obtained[d.choice.recipeId]?.trim());
  const invalidObtained = rows.some((r) => {
    const raw = (obtained[r.recipeId] ?? '').trim();
    return raw !== '' && !/^\d{1,6}$/.test(raw);
  });

  async function confirm(): Promise<boolean> {
    setError(null);
    const invalid = declarations.find(d => d.error);
    if (invalid) {
      setError(invalid.error);
      return false;
    }
    if (missingYield) {
      setError('Indica quanti pezzi hai ottenuto per le dosi parziali.');
      return false;
    }
    if (invalidObtained) {
      setError('Scrivi i pezzi ottenuti come numero intero, oppure lascia vuoto.');
      return false;
    }
    const actuals = rows
      .map((r) => ({ recipeId: r.recipeId, raw: (obtained[r.recipeId] ?? '').trim(), expected: r.quantity }))
      .filter((r) => r.raw !== '' && Number(r.raw) !== r.expected)
      .map((r) => ({ recipeId: r.recipeId, actualOutput: Number(r.raw) }));
    const res = await completePlanAction(planId, { requestKey, actuals, usage:declarations.map(d => d.usage) });
    if (res.status === 'error') {
      setError(res.error);
      return false; // il dialog resta aperto con l'esito accanto al comando
    }
    router.refresh();
    return true;
  }

  const pieces = preflight.versions ? rows.reduce((sum,row) => sum + (obtained[row.recipeId]?.trim() && !invalidObtained
    ? Number(obtained[row.recipeId]) : row.quantity),0) : totalPortions;
  const ingredients = preflight.totals.ingredients;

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
        confirmLabel={customized ? 'Conferma i consumi indicati' : completeLabel(preflight)}
        confirmVariant="primary"
        onConfirm={confirm}
        size="md"
      >
        <div className="f0b-page space-y-3 break-words text-sm">
          <p className="text-ink">
            Metti a banco <strong>{pieces} pezz{pieces === 1 ? 'o' : 'i'}</strong> · {recipeCount} ricett{recipeCount === 1 ? 'a' : 'e'} nel piano.
            {!customized && <> Scali {ingredients} ingredienti dal magazzino.</>}
          </p>
          {pending.some(row => !row.planned) && <p className="text-warning-strong">
            Per le righe precedenti al salvataggio delle versioni è disponibile solo la ricetta attuale.
          </p>}
          {pending.map(row => {
            const id = row.current.recipeId;
            return <UsageEditor key={id} row={row} products={products} draft={drafts[id] ?? {}}
              change={draft => setDrafts(all => ({...all,[id]:draft}))} />;
          })}
          {!customized ? (
            <div className="max-h-[50vh] overflow-y-auto pr-1">
              <PreflightSummary result={{...preflight, totals:{...preflight.totals,pieces},
                output:preflight.output.map(o => ({...o,quantity:obtained[o.recipeId]?.trim() && !invalidObtained
                  ? Number(obtained[o.recipeId]) : o.quantity}))}} />
            </div>
          ) : <div className="rounded-lg bg-surface-offset p-3">
            <strong>Scarico con le modifiche</strong>
            <StockPreview declarations={declarations} products={products} />
            <p className="mt-2 text-xs text-warning-strong">Per le righe senza lotto indicato si usano prima i lotti in scadenza. Le materie prime possono andare sotto zero.</p>
          </div>}
          {rows.length > 0 && (
            <details open={missingYield || undefined} className="rounded-lg border border-border px-3 py-2" data-testid="complete-production-yield">
              <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-semibold text-ink">
                Hai ottenuto un numero di pezzi diverso?
              </summary>
              <div className="space-y-2 pb-1">
                <p className="text-xs text-ink-muted">
                  Scrivi i pezzi ottenuti. Per cambiare le quantità scaricate modifica anche i consumi.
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
            Se hai cambiato la quantità di impasto, registra prima le dosi fatte, anche con la virgola. Le pesate sono sempre totali.
          </p>
          {error && (
            <p role="alert" className="rounded-lg bg-danger-light px-3 py-2 text-xs text-danger-hover" data-testid="complete-production-error">
              {error} Verifica l’esito prima di riprovare.
            </p>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}
