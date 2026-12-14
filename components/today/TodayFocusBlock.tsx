'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, Clock3 } from 'lucide-react';
import { FACT_LABELS } from '@/lib/fact-state';
import { readDeviceResumeItems } from '@/lib/resume-queue';
import { includeDeviceDrafts, type TodayFocus } from '@/lib/today-focus';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { FocusArrival, type IncomingOrder } from '@/components/orders/IncomingOrders';

const primary = 'bg-primary text-primary-fg hover:bg-primary-hover';
const secondary = 'border border-border text-primary hover:bg-surface-offset';

/** Il riepilogo e l'elenco completo usano lo stesso ordinamento, incluse le bozze locali. */
export function TodayFocusBlock({ focus, orgId, userId, arrivals, highlight = true, className }: {
  focus: TodayFocus;
  orgId: string;
  userId: string;
  arrivals?: IncomingOrder[] | null;
  highlight?: boolean;
  className?: string;
}) {
  const [device, setDevice] = useState<{ count: number | null; at: string }>();
  const [expanded, setExpanded] = useState(false);
  const [received, setReceived] = useState('');
  useEffect(() => {
    function refresh() {
      const now = new Date();
      let count: number | null = null;
      try {
        count = readDeviceResumeItems(window.localStorage, orgId, userId, now).length;
      } catch {
        // Il browser può negare l'accesso all'archivio locale.
      }
      setDevice({ count, at: now.toISOString() });
    }
    refresh();
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [orgId, userId]);

  const model = device ? includeDeviceDrafts(focus, device.count, device.at) : focus;
  const tasks = model.urgent ? [model.urgent, ...model.others].filter(task => task.kind !== model.blocker?.kind) : [];
  return (
    <section id="attivita" aria-labelledby="focus-title" data-testid="today-focus"
      className={`scroll-mt-20 rounded-xl border border-border bg-surface-2 p-4 sm:p-5 ${className ?? ''}`}>
      <h2 id="focus-title" className="text-xl font-bold">Cosa devo fare adesso?</h2>
      {received && <p role="status" className="mt-2 font-semibold text-success-strong">{received}</p>}
      <ol id="turno-elenco" className="divide-y divide-divider">
        {(expanded ? tasks : tasks.slice(0, 1)).map((task, index) => {
          const className = `inline-flex max-sm:order-first min-h-11 max-w-full items-center justify-center rounded-lg px-4 py-2 text-center font-semibold ${index === 0 && highlight ? primary : secondary}`;
          return (
            <li key={task.kind} data-testid="home-task" data-kind={task.kind}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 last:pb-2">
              <div className="min-w-0 grow basis-52">
                <p className={`f0b-label flex items-center gap-1 font-bold ${task.verify ? 'text-warning-strong' : 'text-todo'}`}>
                  {task.kind === 'pickup' && <Clock3 size={16} aria-hidden="true" />}
                  {task.kind === 'pickup' ? 'Ritiri da verificare' : task.verify ? FACT_LABELS.to_verify : 'Da fare'}
                </p>
                <p className="break-words font-semibold">{task.text}</p>
              </div>
              {task.kind === 'delivery' && task.orderId && arrivals
                ? <FocusArrival orderId={task.orderId} orders={arrivals} label={task.label} className={className} onReceived={setReceived} />
                : <Link href={task.href} className={className}>{task.label}</Link>}
              {task.why && <p className="f0b-label basis-full break-words text-ink-muted">{task.why}</p>}
            </li>
          );
        })}
      </ol>
      {device && model.allClear && (
        <p className="py-2 text-ink-muted">Nessun’altra attività del turno. Controlla le decisioni in <Link className="link" href="/activity?coda=oggi">Da confermare</Link>.</p>
      )}
      {device && !tasks.length && model.blocker && (
        <p className="py-2 text-ink-muted">Prima verifica cosa manca per il piano.</p>
      )}
      {tasks.length > 1 && (
        <button type="button" className="flex min-h-11 w-full items-center justify-between gap-2 border-t border-divider py-2 text-left font-semibold"
          aria-controls="turno-elenco" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Riduci elenco' : `Tutte le attività del turno · ${tasks.length}`}
          <ChevronDown size={18} aria-hidden="true" className={expanded ? 'rotate-180' : undefined} />
        </button>
      )}
      <SourceStamp source={model.source} retryHref="/dashboard" section="prossima-cosa" />
    </section>
  );
}
