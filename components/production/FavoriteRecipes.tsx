'use client';

import Link from 'next/link';
import { useActionState, useEffect, useRef, useState } from 'react';
import { newRequestKey } from '@/lib/device-draft';
import { IDLE_STATE } from '@/lib/utils';
import { quickProduceAction, saveFavoritesAction } from '@/modules/production/actions';

type Recipe = { id: string; name: string };
type Favorite = Recipe & { output: number; fingerprint: string | null; complete: boolean | null };

function FavoriteForm({ recipe, manual }: { recipe: Favorite; manual: boolean }) {
  const [state, submit, pending] = useActionState(quickProduceAction, IDLE_STATE);
  const [key, setKey] = useState(() => newRequestKey());
  const [batches, setBatches] = useState('1');
  const [actual, setActual] = useState('');
  useEffect(() => {
    if (state.status === 'success') {
      setKey(newRequestKey());
      setBatches('1');
      setActual('');
    }
  }, [state]);
  const expected = Number((recipe.output * Number(batches)).toFixed(8));
  return (
    <form action={submit} className="space-y-3 rounded-xl border border-border p-3" data-testid="favorite-recipe">
      <h3 className="font-bold">{recipe.name}</h3>
      {recipe.complete === false ? (
        <p role="alert" className="text-sm text-warning-strong">
          Prima di registrare la produzione, verifica gli ingredienti e le unità di misura.{' '}
          <Link className="link inline-flex min-h-11 items-center" href={`/recipes/${recipe.id}/edit`}>Correggi ricetta</Link>
        </p>
      ) : recipe.complete && recipe.fingerprint ? <>
        <input type="hidden" name="requestKey" value={key} />
        <input type="hidden" name="expectedFingerprint" value={recipe.fingerprint} />
        <input type="hidden" name="recipeId" value={recipe.id} />
        <div className="grid grid-cols-2 gap-3 text-sm">
          <label>Dosi fatte
            <input name="batchCount" type="number" inputMode="decimal" min="0.0001" step="0.0001" required
              value={batches} onChange={e => setBatches(e.target.value)} disabled={pending}
              className="mt-1 block min-h-11 w-full rounded-lg border border-border bg-surface px-2 text-base" />
          </label>
          <label>Pezzi ottenuti
            <input name="actualOutput" type="number" inputMode="decimal" min="0" max="1000000" step="0.001"
              placeholder={String(expected)} value={actual} onChange={e => setActual(e.target.value)} disabled={pending}
              className="mt-1 block min-h-11 w-full rounded-lg border border-border bg-surface px-2 text-base" />
          </label>
        </div>
        <Link className="link inline-flex min-h-11 items-center text-sm" href={`/production?registra=1&recipe=${recipe.id}&dosi=${batches}&ottenuti=${actual}&invio=${key}#registra`}>Modifica i consumi effettivi</Link>
        <p className="text-sm text-ink-muted">La conferma scarica gli ingredienti per {batches.replace('.', ',') || 0} {batches === '1' ? 'dose' : 'dosi'}.</p>
        {actual && Number(actual) > expected && <p className="text-sm text-warning-strong" role="status">
          Se hai fatto più impasto, correggi le dosi. Puoi indicare anche mezza dose.
        </p>}
        <button type="submit" disabled={pending || !batches} className="min-h-11 w-full rounded-lg bg-primary px-3 font-semibold text-primary-fg disabled:opacity-60">
          {pending ? 'Registrazione…' : `Conferma produzione · ${actual || expected} pz`}
        </button>
      </> : <p role="alert">Ricetta non disponibile. Ricarica la pagina per riprovare.</p>}
      {state.status === 'error' && <p role="alert" className="text-danger">{state.error}</p>}
      {state.status === 'success' && (
        <div role="status" className="text-sm" data-testid="favorite-result">
          <p>{state.message}</p>
          <Link className="inline-flex min-h-11 items-center font-semibold text-primary"
            href={manual ? `/banco?pezzo=${recipe.id}` : '/banco'}>
            {manual ? 'Prepara vendita di 1 pezzo' : 'Vai al banco'}
          </Link>
        </div>
      )}
    </form>
  );
}

export function FavoriteRecipes({ recipes, favorites, manual }: {
  recipes: Recipe[]; favorites: Favorite[]; manual: boolean;
}) {
  const [state, save, pending] = useActionState(saveFavoritesAction, IDLE_STATE);
  const editor = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (state.status === 'success' && editor.current) editor.current.open = false;
  }, [state]);
  return (
    <section className="mb-5 space-y-3 rounded-xl border border-border bg-surface-2 p-4">
      <h2 className="text-lg font-bold">Ricette preferite</h2>
      <details ref={editor}>
        <summary className="cursor-pointer py-3 font-semibold text-primary">{favorites.length ? 'Modifica preferite' : 'Scegli le ricette preferite'}</summary>
        <form action={save} key={favorites.map(f => f.id).join(',')}>
          <p className="text-sm text-ink-muted">Scegli fino a 4 ricette per il tuo profilo su questo browser.</p>
          <div className="max-h-60 overflow-y-auto">
            {recipes.map(r => <label key={r.id} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" name="recipe" value={r.id} defaultChecked={favorites.some(f => f.id === r.id)} />{r.name}
            </label>)}
          </div>
          <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-primary px-4 font-semibold text-primary-fg">Salva preferite</button>
          {state.status === 'error' && <p role="alert">{state.error}</p>}
        </form>
      </details>
      <div className="grid gap-3 sm:grid-cols-2">
        {favorites.map(r => <FavoriteForm key={r.id} recipe={r} manual={manual} />)}
      </div>
    </section>
  );
}
