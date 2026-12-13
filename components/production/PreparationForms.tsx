'use client';

import { UsageFields } from './UsageEditor';
import type { RecipeVersions, Alternative } from '@/modules/production/actual-usage';
import { useActionState, useEffect, useState } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { newRequestKey } from '@/lib/device-draft';
import { addDays } from '@/lib/business-calendar';
import { formatQuantityFull } from '@/lib/units';
import { configurePreparationAction, makePreparationAction } from '@/modules/production/preparation-actions';
import type { Base } from '@/modules/production/preparation-repository';

const field = 'mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-2 text-base';
const button = 'min-h-11 rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg disabled:opacity-60';

function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <p role="alert" className="text-danger">{state.error}</p>;
  if (state.status === 'success') return <p role="status" className="text-success-strong">{state.message}</p>;
  return null;
}

type Config = Pick<Base, 'unit' | 'yield_per_batch' | 'expiry_days'>;

export function ConfigureBase({ recipeId, base }: { recipeId: string; base?: Config }) {
  const [state, submit, pending] = useActionState(configurePreparationAction, IDLE_STATE);
  const [unit, setUnit] = useState(base?.unit ?? 'kg');
  return (
    <details className="rounded-xl border border-border bg-surface-2 px-4" data-testid="configure-preparation">
      <summary className="cursor-pointer py-3 font-semibold">{base ? 'Modifica resa e scadenza del semilavorato' : 'Usa la ricetta anche come semilavorato'}</summary>
      <form action={submit} className="space-y-3 pb-4">
        <p>Potrai preparare questa base in Produzione e sceglierla come ingrediente di altre ricette. La vendita a pezzi resta separata.</p>
        <input type="hidden" name="recipeId" value={recipeId} />
        <div className="grid gap-3 sm:grid-cols-3">
          <label>Resa per dose
            <input name="yieldPerBatch" type="number" inputMode="decimal" min={unit === 'pz' ? 1 : '0.0001'} step={unit === 'pz' ? 1 : '0.0001'} max="999999.9999"
              defaultValue={base?.yield_per_batch} required className={field} />
          </label>
          <label>Unità di magazzino
            <select className={field} name="unit" value={unit} onChange={e => setUnit(e.target.value as Config['unit'])}>
              {(base ? [base.unit] : ['kg','g','l','ml','pz']).map(u => <option key={u}>{u}</option>)}
            </select>
          </label>
          <label>Giorni alla scadenza
            <input name="expiryDays" type="number" inputMode="numeric" min="0" max="3650" required
              defaultValue={base?.expiry_days} className={field} />
          </label>
        </div>
        <p className="text-sm text-ink-muted">Dopo il salvataggio l’unità resta fissa. Usa la durata stabilita dal laboratorio. Con 0 il lotto scade il giorno stesso. Le modifiche valgono solo per i prossimi lotti.</p>
        <button disabled={pending} className={button}>{pending ? 'Salvataggio…' : 'Salva semilavorato'}</button>
        <Result state={state} />
      </form>
    </details>
  );
}

export function MakeBase({ recipeId, base, expected, today, initialDoses, snapshot, products }: {
  snapshot: RecipeVersions; products: Alternative[];
  recipeId: string; base: Config; expected: string; today: string; initialDoses: number;
}) {
  const [state, submit, pending] = useActionState(makePreparationAction, IDLE_STATE);
  const [key, setKey] = useState(() => newRequestKey());
  const [doses, setDoses] = useState(String(initialDoses));
  const [actual, setActual] = useState('');
  const planned = Math.round(base.yield_per_batch * Number(doses) * 10000) / 10000;
  const quantity = actual || String(planned);
  useEffect(() => {
    if (state.status === 'success') {
      setKey(newRequestKey());
      setDoses('1');
      setActual('');
    }
  }, [state]);
  return (
    <form action={submit} className="space-y-3" data-testid="make-preparation">
      <input type="hidden" name="recipeId" value={recipeId} />
      <input type="hidden" name="expected" value={expected} />
      <input type="hidden" name="requestKey" value={key} />
      <input type="hidden" name="actual" value={quantity} />
      <div className="grid grid-cols-2 gap-3">
        <label>Dosi preparate
          <input name="doses" type="number" min="0.0001" step="0.0001" max="100000" required inputMode="decimal"
            className={field} value={doses} onChange={e => setDoses(e.target.value)} />
        </label>
        <label>Resa effettiva ({base.unit})
          <input type="number" inputMode="decimal" min={base.unit === 'pz' ? 1 : '0.0001'} max="999999.9999" step={base.unit === 'pz' ? 1 : '0.0001'}
            placeholder={String(planned)} value={actual} className={field} onChange={e => setActual(e.target.value)} />
        </label>
      </div>
      <UsageFields obtained={actual} key={key} row={{...snapshot,total:Number(doses)}} products={products} />
      <p className="text-sm">Uso i consumi indicati e la ricetta per i campi vuoti. Il nuovo lotto scade il {addDays(today, base.expiry_days).split('-').reverse().join('/')}.</p>
      <button disabled={pending || !doses} className={button}>
        {pending ? 'Registrazione…' : `Carica ${formatQuantityFull(Number(quantity))} ${base.unit} in magazzino`}
      </button>
      <Result state={state} />
    </form>
  );
}
