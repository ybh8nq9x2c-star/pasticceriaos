// =============================================================================
// <PreflightSummary> — V5: cosa farà «Conferma produzione», PRIMA del tap
// (principio 8: le eccezioni emergono prima dell'effetto). Dati da
// modules/production/preflight.ts (stesse regole della RPC 066). Nessun hook:
// si usa dentro il dialog client e nelle pagine server. Le quantità degli
// ingredienti si scrivono per intero (formatQuantityFull, fino a 7 decimali):
// 0,4 g di un ingrediente in kg si leggono «0,0004 kg», mai «0 kg».
// =============================================================================

import Link from 'next/link';
import { AlertTriangle, PackageMinus, PackagePlus } from 'lucide-react';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { FACT_LABELS } from '@/lib/fact-state';
import { formatQuantityFull } from '@/lib/units';
import { hasIncompleteRecipe, type PreflightResult } from '@/modules/production/preflight';

const dateIt = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' });

export function PreflightExceptions({ result }: { result: PreflightResult }) {
  const ex = result.exceptions;
  const expired = result.consumption.filter((c) => c.expiredLotsSkipped.length > 0);
  if (ex.length === 0 && expired.length === 0) return null;
  return (
    <div className="rounded-lg border border-warning-soft bg-warning-light px-3 py-2 text-xs text-ink space-y-1.5" data-testid="preflight-exceptions">
      <p className="flex items-center gap-1.5 font-semibold text-warning-strong">
        <AlertTriangle size={14} aria-hidden="true" />
        {hasIncompleteRecipe(result) ? 'Correggi le ricette prima di confermare la produzione' : 'Da verificare prima della conferma'}
      </p>
      <ul className="space-y-1">
        {ex.map((e, i) => {
          if (e.kind === 'no_ingredients') {
            return (
              <li key={`v${i}`}>
                <strong>{e.recipeName}</strong> non ha ingredienti registrati.{' '}
                <Link href={`/recipes/${e.recipeId}/edit`} className="inline-flex min-h-11 items-center font-semibold text-primary link">
                  Aggiungi gli ingredienti
                </Link>
              </li>
            );
          }
          if (e.kind === 'unit_incompatible') {
            return (
              <li key={`u${i}`}>
                <strong>{e.recipeName} · {e.ingredientName}</strong> richiede {formatQuantityFull(e.quantity)} {e.recipeUnit}.
                L’unità è incompatibile con quella di magazzino ({e.stockUnit}).{' '}
                <Link href={`/recipes/${e.recipeId}/edit`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
                  Correggi ricetta →
                </Link>
              </li>
            );
          }
          if (e.kind === 'ingredient_unreadable') {
            return (
              <li key={`r${i}`}>
                <strong>{e.recipeName}</strong> contiene un ingrediente o una quantità che non posso verificare.{' '}
                <Link href={`/recipes/${e.recipeId}/edit`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
                  Correggi ricetta →
                </Link>
              </li>
            );
          }
          if (e.kind === 'insufficient_stock') {
            return (
              <li key={`s${i}`}>
                <strong>{e.ingredientName}</strong>: servono {formatQuantityFull(e.required)} {e.unit},{' '}
                {e.stock === null ? 'nessun saldo registrato' : `registrati ${formatQuantityFull(e.stock)} ${e.unit}`} → il saldo
                andrà a −{formatQuantityFull(e.shortage)} {e.unit}. Se è arrivata merce non registrata, registra prima il ricevimento.
              </li>
            );
          }
          return null;
        })}
        {expired.map((c) =>
          c.expiredLotsSkipped.map((l, j) => (
            <li key={`${c.ingredientProductId}-${j}`} data-testid="preflight-expired-lot">
              <strong>{c.ingredientName}</strong>: lotto scaduto non usato · {l.lotNumber ?? 'senza n.'} (scad. {dateIt(l.expiryDate)},
              residuo {formatQuantityFull(l.quantityRemaining)} {l.unit}). Se è da buttare, registra lo scarto.
            </li>
          )),
        )}
      </ul>
    </div>
  );
}

export function PreflightSummary({ result }: { result: PreflightResult }) {
  return (
    <div className="space-y-3 text-sm" data-testid="production-preflight">
      <PreflightExceptions result={result} />

      <section aria-label="Consumi previsti">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-muted">
          <PackageMinus size={14} aria-hidden="true" /> Scala dal magazzino · {result.consumption.length} ingredient{result.consumption.length === 1 ? 'e' : 'i'}
        </p>
        {result.consumption.length === 0 ? (
          <p className="mt-1 text-xs text-ink-muted">Nessun ingrediente da scaricare.</p>
        ) : (
          <ul className="mt-1 divide-y divide-divider rounded-lg border border-border">
            {result.consumption.map((c) => (
              <li key={c.ingredientProductId} className="px-3 py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{c.ingredientName}</span>
                  <span className="shrink-0 font-mono tabular-nums text-ink">
                    −{formatQuantityFull(c.quantity)} {c.unit}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-ink-muted">
                  {c.stock === null ? 'Nessun saldo registrato' : `${FACT_LABELS.recorded} ${formatQuantityFull(c.stock)} ${c.unit}`} → dopo{' '}
                  <span className={c.stockAfter < 0 ? 'font-semibold text-danger-hover' : ''}>
                    {formatQuantityFull(c.stockAfter)} {c.unit}
                  </span>
                </p>
                {(c.lots.length > 0 || c.untrackedQuantity > 0) && (
                  <p className="mt-0.5 text-xs text-ink-muted" data-testid="preflight-lots">
                    {c.lots.length > 0 && (
                      <>Lotti: {c.lots.map((l) => `${l.lotNumber ?? 'senza n.'} (scad. ${dateIt(l.expiryDate)}) ${formatQuantityFull(l.quantity)} ${l.unit}`).join(' · ')}</>
                    )}
                    {c.lots.length > 0 && c.untrackedQuantity > 0 && ' · '}
                    {c.untrackedQuantity > 0 && <>{formatQuantityFull(c.untrackedQuantity)} {c.unit} senza lotto</>}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Prodotti a banco">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-muted">
          <PackagePlus size={14} aria-hidden="true" /> Mette a banco · {formatQuantity(result.totals.pieces)} pz
        </p>
        <ul className="mt-1 text-xs text-ink space-y-0.5">
          {result.output.map((o) => (
            <li key={o.recipeId}>
              {o.recipeName}: {formatQuantity(o.quantity)} pz
              {!o.ingredientsComplete && <span className="text-warning-strong"> · consumo ingredienti incompleto</span>}
            </li>
          ))}
        </ul>
        {result.alreadyPosted.length > 0 && (
          <p className="mt-1 text-xs text-ink-muted">
            Già registrate da produzione rapida (non si riscaricano):{' '}
            {result.alreadyPosted.map((a) => `${a.recipeName} ${a.batches} ${a.batches === 1 ? 'dose' : 'dosi'}`).join(', ')}.
          </p>
        )}
      </section>
    </div>
  );
}
