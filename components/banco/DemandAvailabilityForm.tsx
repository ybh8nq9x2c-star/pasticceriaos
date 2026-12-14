'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { addDays } from '@/lib/business-calendar';
import { recordAvailabilityAction } from '@/modules/sales/demand-actions';

const labels: Record<string, string> = {
  available: 'Presente per tutto il turno', stockout: 'Esaurito durante il turno', planned: 'Previsto per tutto il turno',
  closed: 'Negozio chiuso', not_offered: 'Fuori assortimento', special: 'Festa, promozione o altra eccezione',
};
const field = 'block w-full min-w-0 min-h-[44px] rounded-lg border border-border bg-surface-2 px-2 text-sm text-ink';
type Props = {
  today: string;
  initialKey: string;
  recipes: { id: string; name: string }[];
  recorded: Record<string, string>;
};

export function DemandAvailabilityForm({ today, initialKey, recipes, recorded }: Props) {
  const [state, submit, pending] = useActionState(recordAvailabilityAction, { key: initialKey });
  const [day, setDay] = useState(today);
  const [mode, setMode] = useState('available');
  const [intervals, setIntervals] = useState(1);
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({ key: initialKey, ids: [] });
  const selected = selection.key === state.key ? selection.ids : [];
  const updateSelection = (ids: string[]) => setSelection({ key: state.key, ids });
  const visible = recipes.filter(r => r.name.toLowerCase().includes(filter.toLowerCase().trim()));
  const visibleIds = new Set(visible.map(r => r.id));
  const otherIds = selected.filter(id => !visibleIds.has(id));
  const allVisible = visible.length > 0 && selected.length - otherIds.length === visible.length;
  const future = day > today;
  return (
    <form action={submit} className="min-w-0 space-y-3">
      <label className="block text-sm">Giorno
        <input type="date" name="day" required className={field} min={addDays(today, -7)} max={addDays(today, 31)}
          value={day} onChange={event => {
            const next = event.target.value;
            setDay(next);
            updateSelection([]);
            setIntervals(1);
            setMode(next > today ? 'planned' : 'available');
          }} />
      </label>
      <label className="block text-sm">Disponibilità
        <select name="state" className={field} value={mode} onChange={event => setMode(event.target.value)}>
          {Object.entries(labels).filter(([key]) => day > today ? !['available', 'stockout'].includes(key) : key !== 'planned')
            .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {mode === 'stockout' && (
        <fieldset className="space-y-2" key={day + "-orari"}>
          <legend className="text-sm">Lascia il reintegro vuoto se il prodotto è rimasto esaurito.</legend>
          {Array.from({ length: intervals }, (_, i) => (
            <div className="grid gap-2 sm:grid-cols-2" key={i}>
              <label className="text-sm">Finito alle <input required name="from" type="time" className={field} /></label>
              <label className="text-sm">Di nuovo al banco alle <input name="to" type="time" required={i < intervals - 1} className={field} /></label>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {intervals < 12 && <Button variant="secondary" onClick={() => setIntervals(intervals + 1)}>Altro intervallo</Button>}
            {intervals > 1 && <Button variant="ghost" onClick={() => setIntervals(intervals - 1)}>Togli l’ultimo</Button>}
          </div>
        </fieldset>
      )}
      <fieldset key={day} className="min-w-0 space-y-2">
        <legend className="text-sm font-semibold">Prodotti a cui applicare la scelta</legend>
        {recipes.length > 10 && <input type="search" aria-label="Cerca prodotto" placeholder="Cerca prodotto" value={filter}
          onChange={e => setFilter(e.target.value)} className={field} />}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm" aria-live="polite">Selezionati {selected.length}{otherIds.length > 0 && ` (di cui ${otherIds.length} fuori dal filtro)`}</span>
          {visible.length > 1 && <Button variant="ghost" disabled={visible.length + otherIds.length > 500}
            onClick={() => updateSelection(allVisible ? otherIds : [...otherIds, ...visibleIds])}>
            {allVisible ? 'Deseleziona i visibili' : 'Seleziona i visibili'}
          </Button>}
        </div>
        {selected.map(id => <input type="hidden" key={id} name="recipe" value={id} />)}
        <div className="max-h-64 overflow-y-auto divide-y divide-divider">
          {visible.map(r => {
            const last = recorded[day + ':' + r.id];
            return (
              <label key={r.id} className="flex min-h-[44px] items-center gap-3 px-1 py-1 text-sm">
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={selected.includes(r.id)}
                  onChange={e => updateSelection(e.target.checked ? [...selected, r.id] : selected.filter(id => id !== r.id))} />
                <span className="min-w-0 break-words">{r.name}
                  {last && <span className="block text-xs text-ink-muted">{labels[last]}</span>}
                </span>
              </label>
            );
          })}
          {!visible.length && <p className="text-sm">Nessun prodotto trovato.</p>}
        </div>
      </fieldset>
      {mode === 'available' && (
        <label className="flex min-h-[44px] items-center gap-3 text-sm">
          <input type="checkbox" required className="h-5 w-5 shrink-0" />
          Il turno è finito e tutte le vendite dei prodotti scelti sono state registrate.
        </label>
      )}
      <p className="text-xs text-ink-muted">Se correggi una scelta, il calcolo usa l’ultima registrazione.</p>
      {selected.length > 500 && <p className="text-sm text-warning-strong">Scegli al massimo 500 prodotti alla volta.</p>}
      <Button type="submit" variant="secondary" disabled={!selected.length || selected.length > 500}
        loading={pending}>{future ? 'Salva assortimento' : 'Registra disponibilità'}</Button>
      <p role="status" className={state.success ? 'text-sm' : 'text-sm text-warning-strong'}>{state.message}</p>
    </form>
  );
}
