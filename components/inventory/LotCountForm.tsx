'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { newRequestKey } from '@/lib/device-draft';
import { formatQuantityFull } from '@/lib/units';
import { IDLE_STATE, UNIT_SHORT, type ActionState } from '@/lib/utils';
import { reconcileLotsAction } from '@/modules/inventory/actions';
import type { LotReviewRow } from '@/modules/inventory/schemas';

export function LotCountForm({ row, today, canEdit }: { row: LotReviewRow; today: string; canEdit: boolean }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(row.lots.length === 0);
  const [requestKey, setRequestKey] = useState(newRequestKey);
  const [state, submit, pending] = useActionState(async (previous: ActionState, form: FormData): Promise<ActionState> => {
    form.set('requestKey', requestKey);
    try {
      const response = await reconcileLotsAction(previous, form);
      if (response.status === 'success') {
        setRequestKey(newRequestKey());
        setValues({});
        setAdding(false);
      }
      return response;
    } catch {
      return { status: 'error', error: 'Esito non disponibile. Riprova con gli stessi dati o rileggi i lotti.' };
    }
  }, IDLE_STATE);
  const field = (name: string) => ({
    name, value: values[name] ?? '',
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValues((old) => ({ ...old, [name]: event.target.value })),
  });
  const editable = canEdit && !row.isPreparation && row.balance >= 0 && !row.incompatible
    && (row.balance > 0 || row.lots.length > 0);
  const showAdd = row.balance > 0 && row.lots.every((lot) => lot.unit === row.unit);

  return (
    <form action={submit}>
      <input type="hidden" name="product" value={row.id} />
      <input type="hidden" name="expected" value={row.balance} />
      <fieldset disabled={pending} className="min-w-0 space-y-4">
        <legend className="text-lg font-semibold">Residui per lotto</legend>
        {editable && <p className="text-sm text-ink-muted">
          Conta ogni lotto, inclusi quelli scaduti. Scrivi 0 per un lotto esaurito.
          Il conteggio aggiorna solo i residui. La giacenza e i prelievi passati restano invariati.
        </p>}
        {row.lots.length === 0 && <p>Nessun lotto aperto.</p>}
        {row.lots.map((lot) => {
          const label = lot.lot || 'Senza numero';
          const unit = UNIT_SHORT[lot.unit];
          const expiry = lot.expiry.split('-').reverse().join('/');
          return (
            <div key={lot.id} className="grid gap-3 border-t border-divider pt-3 sm:grid-cols-[1fr_12rem]">
              <div className="min-w-0 break-words">
                <p className="font-semibold">{label} · <span className={lot.expiry < today ? 'text-danger' : 'text-ink'}>
                  {lot.expiry < today ? 'Scaduto il' : 'Scadenza'} {expiry}
                </span></p>
                <p className="text-sm tnum">Residuo {formatQuantityFull(lot.remaining)} {unit}</p>
                <p className="text-xs text-ink-muted">
                  Ricevuti {formatQuantityFull(lot.received)} {unit} il {new Date(lot.receivedAt).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}
                </p>
              </div>
              {editable && <>
                <input type="hidden" name="batchId" value={lot.id} />
                <input type="hidden" name={`expected-${lot.id}`} value={lot.remaining} />
                <Input label={`Contato (${unit})`} aria-label={`Contato per ${label} del ${expiry} in ${unit}`}
                  inputMode="decimal" required {...field(`counted-${lot.id}`)} />
              </>}
            </div>
          );
        })}
        {editable && <>
          {showAdd && row.lots.length > 0 && (
            <label className="flex min-h-[44px] items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={adding} onChange={(e) => setAdding(e.target.checked)} />
              Ho trovato un lotto che manca nell’elenco
            </label>
          )}
          {showAdd && (row.lots.length === 0 || adding) && (
            <div className="space-y-3">
              <p className="text-sm text-ink-muted">
                Leggi numero e scadenza sull’etichetta. Indica solo la quantità già compresa nella giacenza.
                Se la merce è appena arrivata, apri «Da ricevere» in Ordini.
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <Input label="Numero del lotto" required maxLength={100} {...field('lot')} />
                <Input label="Scadenza" type="date" required {...field('expiry')} />
                <Input label={`Quantità (${UNIT_SHORT[row.unit]})`} inputMode="decimal" required {...field('quantity')} />
              </div>
            </div>
          )}
          <Input label="Motivo del conteggio" maxLength={500} required {...field('reason')} />
          <Button type="submit" loading={pending}>Conferma i residui</Button>
        </>}
        {state.status === 'error' && <p role="alert" className="text-danger">
          {state.error} <a className="link" href={`/inventory/lotti?ingrediente=${row.id}`}>Rileggi i lotti</a>
        </p>}
        {state.status === 'success' && <p role="status" className="text-success-strong">{state.message}</p>}
      </fieldset>
    </form>
  );
}
