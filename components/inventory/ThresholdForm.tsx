'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { formatQuantityFull } from '@/lib/units';
import { IDLE_STATE, UNIT_SHORT, type ActionState } from '@/lib/utils';
import type { UnitOfMeasure } from '@/lib/database.types';
import { updateThresholdAction } from '@/modules/inventory/actions';

export function ThresholdForm({ ingredientId, unit, threshold, canEdit }: {
  ingredientId: string; unit: UnitOfMeasure; threshold: number | null; canEdit: boolean;
}) {
  const [draft, setDraft] = useState<{ value: string; expected: number } | null>(null);
  const [result, save, pending] = useActionState(async (prev: ActionState, form: FormData) => {
    const response = await updateThresholdAction(prev, form);
    if (response.status === 'success') setDraft(null);
    return response;
  }, IDLE_STATE);
  const symbol = UNIT_SHORT[unit];
  const changed = draft && draft.expected !== threshold;
  return (
    <section id="soglia" className="mt-4 space-y-2 rounded-xl border border-border bg-surface-2 p-5">
      <h2 className="font-semibold">Riordino</h2>
      {threshold === null ? (
        <p>Puoi impostare la soglia minima dopo il primo movimento di magazzino.
          {canEdit && <> <a className="link" href="#rettifica">Registra la giacenza iniziale</a></>}
        </p>
      ) : <>
        <p className="text-sm text-ink-muted" id="threshold-help">
          {threshold === 0 ? 'Avviso di riordino disattivato.' :
            `Magazzino propone il riordino sotto ${formatQuantityFull(threshold)} ${symbol}.`}
          {canEdit && ' Imposta zero per disattivare l’avviso.'}
        </p>
        {canEdit && <form action={save} className="space-y-2">
          <input type="hidden" name="ingredientProductId" value={ingredientId} />
          <input type="hidden" name="expectedThreshold" value={draft?.expected ?? threshold} />
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-1 basis-36 text-sm font-medium">
              Soglia minima ({symbol})
              <input name="minThreshold" required inputMode="decimal" disabled={pending}
                aria-describedby="threshold-help" value={draft?.value ?? String(threshold).replace('.', ',')}
                onChange={event => setDraft({ value: event.target.value, expected: draft?.expected ?? threshold })}
                className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-base tnum" />
            </label>
            <Button type="submit" className="min-h-11" disabled={!draft || !!changed} loading={pending}>Salva soglia</Button>
          </div>
          {changed && <button className="link min-h-11" type="button" onClick={() => setDraft(null)}>Usa la soglia aggiornata</button>}
          {result.status === 'error' && <p role="alert" className="text-danger">{result.error}</p>}
          {result.status === 'success' && !draft && <p role="status">{result.message}</p>}
        </form>}
      </>}
    </section>
  );
}
