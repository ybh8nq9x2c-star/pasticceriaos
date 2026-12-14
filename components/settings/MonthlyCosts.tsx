'use client';

import { useActionState, useState } from 'react';
import { saveCosts } from '@/app/(main)/settings/costi/actions';
import { Button } from '@/components/ui/Button';
import { formatCurrency } from '@/lib/utils';
import { labels, overheads, parseAmount, splitBill, type Amounts, type Expense } from '@/modules/expenses/model';

const input =
  'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-bg px-3 text-base font-normal text-ink';
type Initial = { revision: number; estimated: boolean; regime: string | null; amounts: Amounts };

export function MonthlyCosts({
  month,
  initial,
  regime,
}: {
  month: string;
  initial?: Initial;
  regime: string | null;
}) {
  const [state, action, pending] = useActionState(saveCosts, { revision: initial?.revision ?? 0, saved: false });
  function field(key: Expense) {
    const cents = initial?.amounts[key];
    return (
      <label className="min-w-0 text-sm font-medium" key={key}>
        {labels[key]} (€)
        <input
          name={key}
          type="text"
          inputMode="decimal"
          pattern="[0-9]{1,9}([,.][0-9]{1,2})?"
          defaultValue={cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',')}
          placeholder={key === 'food' || key === 'waste' ? 'Calcolo automatico' : 'Da completare'}
          className={input}
          title="Importo in euro, senza separatore delle migliaia e con al massimo due decimali"
        />
      </label>
    );
  }
  return (
    <form action={action} className="space-y-5 rounded-xl border border-border bg-surface-2 p-4 sm:p-6">
      <input type="hidden" name="month" value={month} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="min-w-0 text-sm font-medium">
          Regime IVA del mese
          <select name="regime" className={input} defaultValue={(initial ? initial.regime : regime) ?? ''}>
            <option value="">Regime da confermare</option>
            <option value="ordinario">Ordinario</option>
            <option value="forfettario">Forfettario</option>
          </select>
        </label>
        <label className="min-w-0 text-sm font-medium">
          Stato dei costi
          <select
            name="status"
            className={input}
            defaultValue={initial?.estimated === false ? 'actual' : 'estimate'}
          >
            <option value="estimate">Stima</option>
            <option value="actual">Consuntivo</option>
          </select>
        </label>
      </div>
      <p className="text-sm text-ink-muted">
        Il regime indicato qui serve alle vendite prive di regime registrato. Inserisci il costo del mese esclusa
        l’IVA recuperabile. Per il personale basta il costo aziendale complessivo.
      </p>
      <fieldset className="space-y-2">
        <legend className="font-semibold">Spese operative</legend>
        <p className="text-sm text-ink-muted">
          Scrivi 0 se la voce non si applica. Un campo vuoto tiene in sospeso il risultato.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">{overheads.map(field)}</div>
      </fieldset>
      <fieldset className="space-y-2 border-t border-divider pt-2">
        <legend className="pr-3 font-semibold">Rettifiche facoltative</legend>
        <p className="text-sm text-ink-muted">
          Lascia vuoto per usare le stime da ricette e movimenti. Un importo sostituisce la stima dell’intero mese.
          Separa le materie prime dei prodotti venduti dagli scarti. Escludi gli acquisti rimasti in magazzino.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('food')}
          {field('waste')}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} size="lg">
          {pending ? 'Salvataggio…' : 'Salva costi'}
        </Button>
        <p role="status" className="text-sm">
          {state.error ?? (state.saved ? 'Costi salvati · versione ' + state.revision : '')}
        </p>
      </div>
    </form>
  );
}

export function BillCalculator() {
  const [lines, setLines] = useState<ReturnType<typeof splitBill>>([]);
  const [message, setMessage] = useState('');
  return (
    <details className="rounded-xl border border-border bg-surface-2 px-4">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Ripartisci una bolletta tra più mesi
      </summary>
      <p className="text-sm text-ink-muted">
        Il calcolo usa i giorni di competenza, estremi inclusi. Riporta ogni quota una volta sola nel mese
        indicato.
      </p>
      <form
        className="grid gap-3 py-3 sm:grid-cols-3"
        onChange={() => {
          setLines([]);
          setMessage('');
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          try {
            const amount = parseAmount(String(f.get('amount')));
            if (amount === null) throw new Error('Indica l’importo.');
            setLines(splitBill(amount, String(f.get('from')), String(f.get('to'))));
          } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Controlla i valori.');
          }
        }}
      >
        <label className="min-w-0 text-sm">
          Costo totale (€)
          <input required inputMode="decimal" name="amount" className={input} />
        </label>
        <label className="min-w-0 text-sm">
          Dal
          <input required type="date" name="from" className={input} />
        </label>
        <label className="min-w-0 text-sm">
          Al
          <input required type="date" name="to" className={input} />
        </label>
        <Button type="submit" variant="secondary" size="lg">
          Calcola quote
        </Button>
      </form>
      <div role="status" className="pb-3 text-sm">
        {message}
        {lines.map((row) => (
          <p key={row.month} className="flex flex-wrap justify-between gap-2 py-1">
            <span className="capitalize">
              {new Date(row.month + '-01T12:00Z').toLocaleDateString('it-IT', {
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
              })}{' '}
              · {row.days} giorni
            </span>
            <strong className="tnum">{formatCurrency(row.cents / 100)} €</strong>
          </p>
        ))}
      </div>
    </details>
  );
}
