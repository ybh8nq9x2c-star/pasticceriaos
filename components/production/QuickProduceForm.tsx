'use client';

// =============================================================================
// <QuickProduceForm> — «Hai già sfornato? Registra la produzione», dentro Produzione.
// R4 (ADR 015): non è più una pagina a sé («Scarica per ricetta» è ritirata); è la
// sezione #registra di /production. Un gesto registra il fatto: infornate fatte e,
// se diversi dal previsto, i pezzi ottenuti.
//   * il consumo deriva dalle pesate o dalla ricetta. La resa è indipendente.
//   * a banco vanno i pezzi ottenuti (o la resa della ricetta se non li scrivi);
//   * chiave del comando: lo stesso invio ripetuto non consuma due volte;
//   * impronta della ricetta: se dosi o resa cambiano dopo che hai aperto la
//     sezione, la conferma si ferma e chiede di ricontrollare.
// =============================================================================

import { useEffect, useState, useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowDownToLine } from 'lucide-react';
import { quickProduceAction, type QuickProduceState } from '@/modules/production/actions';
import { newRequestKey } from '@/lib/device-draft';
import { producedHref } from '@/lib/production-links';
import { IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { UsageFields } from './UsageEditor';
import type { Alternative, RecipeVersions } from '@/modules/production/actual-usage';
import { formatQuantityFull } from '@/lib/units';

interface RecipeOpt {
  id: string;
  name: string;
  basePortions: number;
}
export interface SelectedRecipe {
  id: string;
  name: string;
  /** Pezzi caricati a banco per infornata (resa dichiarata o porzioni), come li calcola la RPC. */
  outputPerBatch: number;
  /** Impronta di dosi e resa vista adesso (092). */
  fingerprint: string | null;
  complete: boolean;
  snapshot: RecipeVersions;
  products: Alternative[];
  recent?: { doses: number; pieces: number | null }[];
}

function SubmitButton({ disabled, similar }: { disabled: boolean; similar: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={disabled || pending}
      data-testid="produced-submit"
      className="min-h-[44px] w-full py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 inline-flex items-center justify-center gap-2 transition-colors"
    >
      <ArrowDownToLine size={16} aria-hidden="true" />
      {pending ? 'Registrazione…' : similar ? 'Registra un’altra sfornata' : 'Registra produzione e aggiorna magazzino'}
    </button>
  );
}

export function QuickProduceForm({ recipes, selected, initialBatches, initialObtained, initialKey }: {
  recipes: RecipeOpt[]; selected: SelectedRecipe | null; initialBatches?: string; initialObtained?: string; initialKey?: string;
}) {
  const router = useRouter();
  const [state, formAction] = useActionState<QuickProduceState, FormData>(quickProduceAction, IDLE_STATE);
  const [batches, setBatches] = useState(initialBatches ?? '1');
  const [obtained, setObtained] = useState(initialObtained ?? '');
  // Una chiave per ogni produzione: resta la stessa se l'invio viene ripetuto (doppio tocco,
  // rete lenta), cambia dopo un esito riuscito, perché la produzione successiva è un altro fatto.
  const [requestKey, setRequestKey] = useState(() => initialKey ?? newRequestKey());
  useEffect(() => {
    if (state.status === 'success') {
      setRequestKey(newRequestKey());
      setObtained('');
    }
  }, [state]);

  const n = Number(batches);
  const expected = selected ? Number((n * selected.outputPerBatch).toFixed(8)) : 0;
  const obtainedTrim = obtained.trim();
  const obtainedInvalid = obtainedTrim !== '' && !/^\d{1,6}$/.test(obtainedTrim);
  const similar = !!selected?.recent?.some(r => r.doses === n && r.pieces === (obtainedTrim ? Number(obtainedTrim) : expected));
  const differs = obtainedTrim !== '' && !obtainedInvalid && Number(obtainedTrim) !== expected;

  return (
    <section id="registra" aria-labelledby="produced-title" data-testid="produced-section"
      className="scroll-mt-20 space-y-4 rounded-xl border border-primary-soft bg-surface-2 p-5">
      <div>
        <h2 id="produced-title" className="text-lg font-semibold text-ink">Hai già sfornato? Registra la produzione</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Controlla le dosi, i pezzi ottenuti e i consumi. La registrazione entra nel piano di oggi.
        </p>
      </div>

      <div>
        <label htmlFor="quick-produce-recipe" className="block text-sm font-medium text-ink mb-1.5">Ricetta prodotta</label>
        <select
          id="quick-produce-recipe"
          value={selected?.id ?? ''}
          onChange={(e) => {
            if (e.target.value) router.push(producedHref(e.target.value), { scroll: false });
          }}
          className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
        >
          <option value="">— Scegli una ricetta —</option>
          {recipes.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
      </div>

      {selected && !selected.complete ? (
        <p role="alert" className="rounded-lg bg-warning-light px-3 py-2 text-sm text-warning-strong">
          {selected.snapshot.current.lines.length ? 'Verifica gli ingredienti e le unità di misura.' : 'La ricetta non ha ingredienti registrati.'}{' '}
          <Link className="link inline-flex min-h-11 items-center" href={`/recipes/${selected.id}/edit`}>Correggi ricetta</Link>
        </p>
      ) : selected && !selected.fingerprint ? (
        <p role="alert">Non posso verificare la versione della ricetta. Ricarica la pagina.</p>
      ) : selected ? (
        <form action={formAction} className="space-y-4">
          <input type="hidden" name="recipeId" value={selected.id} />
          <input type="hidden" name="requestKey" value={requestKey} />
          <input type="hidden" name="expectedFingerprint" value={selected.fingerprint ?? ''} />

          <div className="flex flex-wrap gap-4">
            <div>
              <label htmlFor="quick-produce-batchCount" className="block text-sm font-medium text-ink mb-1.5">Dosi fatte</label>
              <input
                id="quick-produce-batchCount"
                name="batchCount" required
                type="number"
                min={0.0001}
                step={0.0001}
                inputMode="decimal"
                value={batches}
                onChange={(e) => setBatches(e.target.value)}
                className="h-12 w-32 rounded-xl border border-border px-3 text-sm text-center font-mono bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
              />
              <p className="mt-1 text-xs text-ink-muted">
                1 dose = {selected.outputPerBatch} pezzi · previsti <strong data-testid="produced-expected">{expected}</strong>
              </p>
            </div>
            <div>
              <label htmlFor="quick-produce-obtained" className="block text-sm font-medium text-ink mb-1.5">Pezzi ottenuti <span className="font-normal text-ink-muted">(se diversi)</span></label>
              <input
                id="quick-produce-obtained"
                name="actualOutput"
                inputMode="numeric"
                placeholder={String(expected)}
                value={obtained}
                onChange={(e) => setObtained(e.target.value)}
                aria-invalid={obtainedInvalid || undefined}
                data-testid="produced-obtained"
                className="h-12 w-32 rounded-xl border border-border px-3 text-sm text-center font-mono bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
              />
              <p className="mt-1 text-xs text-ink-muted">Vuoto = {expected} pezzi a banco.</p>
            </div>
          </div>

          {differs && (
            <p className="rounded-lg bg-warning-light px-3 py-2 text-sm text-warning-strong" role="status" data-testid="produced-yield-note">
              A banco vanno <strong>{obtainedTrim}</strong> pezzi invece di {expected}. Calcolo il consumo su {formatQuantityFull(n)} {n === 1 ? 'dose' : 'dosi'}.
              Se hai fatto più impasto, correggi le dosi anche con la virgola. Le pesate già indicate restano valide come totali.
            </p>
          )}
          {obtainedInvalid && (
            <p className="text-sm text-warning-strong" role="alert">Scrivi i pezzi ottenuti come numero intero, oppure lascia vuoto.</p>
          )}

          {/* Anteprima sola lettura di ciò che verrà scalato */}
          <div className="rounded-xl border border-divider overflow-hidden">
            <div className="px-3 py-2 bg-bg border-b border-divider text-xs font-semibold text-ink-muted">
              Quantità previste dalla ricetta
            </div>
            <ul className="divide-y divide-divider">
                {selected.snapshot.current.lines.map((i, idx) => (
                  <li key={idx} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="text-ink truncate">{i.name}</span>
                    <span className="font-mono text-ink shrink-0">{formatQuantityFull(i.quantity * n)} {UNIT_SHORT[i.unit]}</span>
                  </li>
                ))}
            </ul>
          </div>

          <UsageFields obtained={obtained} key={requestKey} row={{ ...selected.snapshot, total:n }} products={selected.products} />
          {state.status === 'error' && (
            <p role="alert" className="rounded-md bg-danger-light px-3 py-2 text-sm text-danger" data-testid="produced-error">
              {state.error} Verifica l’esito prima di riprovare.
            </p>
          )}
          {state.status === 'success' && (
            <p role="status" className="rounded-md bg-success-light px-3 py-2 text-sm text-success-strong" data-testid="produced-outcome">
              {state.message}{' '}
              {'planId' in state && state.planId ? (
                <Link href={`/production/${state.planId}`} className="font-semibold underline">Vedi il piano di oggi →</Link>
              ) : (
                <Link href="/inventory" className="font-semibold underline">Vai al magazzino →</Link>
              )}
            </p>
          )}

          {similar && <p className="rounded-lg bg-warning-light p-3 text-warning-strong" role="status">
            Negli ultimi 15 minuti hai già una sfornata con queste dosi e questi pezzi. Se è la stessa, controlla il piano prima di registrare.
          </p>}
          <SubmitButton similar={similar} disabled={selected.snapshot.current.lines.length === 0 || obtainedInvalid || !(n > 0)} />
          <p className="text-xs text-ink-muted text-center">
            Lo scarico usa le quantità dichiarate e, per i campi vuoti, la ricetta. Per i lotti lasciati in automatico si segue l’ordine di scadenza.
          </p>
        </form>
      ) : (
        <p className="text-sm text-ink-muted">Scegli una ricetta per vedere cosa verrà scalato e confermare.</p>
      )}
    </section>
  );
}
