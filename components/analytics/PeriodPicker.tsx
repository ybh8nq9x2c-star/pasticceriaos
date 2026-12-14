'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarDays } from 'lucide-react';
import Link from 'next/link';
import Form from 'next/form';
import { FormPending } from '@/components/ui/FormPending';
import { PERIOD_CHOICES, type AnalyticsPeriod } from '@/modules/sales/period';

export function LegacySales({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    const check = () => {
      if (location.hash === '#vendite' || location.hash === '#giorno') router.replace(href + '#vendite');
    };
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, [href, router]);
  return null;
}

export function PeriodPicker({
  period,
  today,
  view,
  target,
}: {
  period: AnalyticsPeriod;
  today: string;
  view: string;
  target: string;
}) {
  const [start, end] = [period.from, period.to].map((value) =>
    new Date(value + 'T12:00Z').toLocaleDateString('it-IT', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
      year: period.key === 'personalizzato' ? 'numeric' : undefined,
    }),
  );
  const targetParam = view === 'produzione' ? '&produci=' + target : '';
  return (
    <details className="group min-w-0">
      <summary className="inline-flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 text-[0.9375rem] font-semibold">
        <CalendarDays size={16} aria-hidden />{' '}
        <span data-testid="sales-period-label">
          {period.key === 'personalizzato' ? '' : period.label + ' · '}
          {start}
          {start !== end && ' – ' + end}
        </span>
      </summary>
      <div className="my-2 space-y-3 rounded-xl border border-border bg-surface-2 p-3">
        <nav aria-label="Periodo delle vendite" className="flex flex-wrap gap-2">
          {PERIOD_CHOICES.map((c) => (
            <Link
              key={c.key}
              href={'/analytics?vista=' + view + '&periodo=' + c.key + targetParam}
              data-testid={'sales-period-' + c.key}
              aria-current={c.key === period.key ? 'true' : undefined}
              className={
                'inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold ' +
                (c.key === period.key ? 'bg-primary text-primary-fg' : 'border border-border text-ink')
              }
            >
              {c.label}
            </Link>
          ))}
        </nav>
        <Form
          action="/analytics"
          className="flex flex-wrap items-end gap-3"
          data-testid="sales-period-form"
        >
          <input type="hidden" name="vista" value={view} />
          {view === 'produzione' && <input type="hidden" name="produci" value={target} />}
          {['dal', 'al'].map((key, i) => (
            <label key={key} className="min-w-0 text-xs font-semibold">
              {i ? 'Al' : 'Dal'}
              <input
                className="mt-1 block min-h-11 max-w-full rounded-lg border border-border bg-bg px-2 text-base"
                required
                type="date"
                name={key}
                max={today}
                defaultValue={i ? period.to : period.from}
              />
            </label>
          ))}
          <button className="relative min-h-11 rounded-lg bg-primary px-4 font-semibold text-primary-fg">
            Mostra <FormPending />
          </button>
        </Form>
        <p className="text-xs text-ink-muted">
          Fino a 366 giorni, ora italiana. Il periodo riguarda le vendite e i costi.
        </p>
      </div>
    </details>
  );
}
