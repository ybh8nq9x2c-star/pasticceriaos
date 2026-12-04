'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2 } from 'lucide-react';
import { FACT_LABELS } from '@/lib/fact-state';
import { readDeviceResumeItems } from '@/lib/resume-queue';
import { includeDeviceDrafts, TODAY_QUEUE, type TodayFocus } from '@/lib/today-focus';
import { SourceStamp } from '@/components/ui/SourceStamp';

/** Sulla home: poche attività, le più urgenti. Il resto è a un tocco, nella coda. */
const HOME_TASKS = 3;

const taskPrimary = 'inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover';
const taskSecondary = 'inline-flex min-h-[44px] items-center rounded-lg border border-border bg-surface-2 px-4 py-2 font-semibold text-ink hover:border-[color:var(--color-primary-soft)] hover:bg-surface-offset';

export function TodayFocusBlock({ focus, orgId, userId, queue = false, className, coveredByQueue = [] }: {
  focus: TodayFocus;
  orgId: string;
  userId: string;
  /** Coda completa (Attività · oggi). Sulla home il blocco che ferma il piano sta sopra il piano, non qui. */
  queue?: boolean;
  /** R5: cause già mostrate dalla coda per cause sulla stessa pagina: qui non si ripetono. */
  coveredByQueue?: readonly string[];
  className?: string;
}) {
  const [device, setDevice] = useState<{ count: number | null; at: string }>();
  useEffect(() => {
    const now = new Date();
    let count: number | null = null;
    try {
      count = readDeviceResumeItems(window.localStorage, orgId, userId, now).length;
    } catch {
      // Il browser può negare l'accesso all'archivio locale.
    }
    setDevice({ count, at: now.toISOString() });
  }, [orgId, userId]);

  const model = device ? includeDeviceDrafts(focus, device.count, device.at) : focus;
  const all = model.urgent ? [model.urgent, ...model.others] : [];
  const uncovered = all.filter((task) => !(task.covers && coveredByQueue.includes(task.covers)));
  const hidden = all.length - uncovered.length;
  const listed = queue ? uncovered : uncovered.filter((task) => task !== model.blocker);
  const tasks = queue ? listed : listed.slice(0, HOME_TASKS);
  const more = listed.length - tasks.length;
  const retryHref = queue ? (tasks.length < 5 ? '/activity?coda=oggi' : undefined) : '/dashboard';
  return (
    <section id={queue ? 'coda' : undefined} aria-labelledby="focus-title" data-testid="today-focus" className={`scroll-mt-16 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5 ${className ?? ''}`}>
      <h2 id="focus-title" className="text-xl font-bold">{queue ? 'Cose da fare oggi' : 'Cosa devo fare adesso?'}</h2>
      {tasks.length > 0 && (
        <ol className="divide-y divide-divider">
          {tasks.map((task, index) => (
            <li key={task.kind} data-testid="home-task" data-kind={task.kind} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 grow basis-56">
                <p className={task.verify ? 'f0b-label font-bold text-warning-strong' : 'f0b-label font-bold text-todo'}>
                  {task.verify ? FACT_LABELS.to_verify : 'Da fare'}
                </p>
                <p className="hidden break-words font-semibold sm:block">{task.text}</p>
                {task.why && <p className="f0b-label hidden text-ink-muted sm:block">{task.why}</p>}
              </div>
              {/* Redesign D2: al massimo un pulsante pieno per schermata. Nella home i compiti sono contornati
                  (il pieno è del blocco «piano fermo» o di «Prepara il piano»); nella coda è pieno il primo. */}
              <Link href={task.href} className={queue && index === 0 ? taskPrimary : taskSecondary}>{task.label}</Link>
              {/* Sul telefono l'azione (che nomina già la cosa) viene prima dei dettagli: resta nel primo schermo. */}
              <div className="basis-full sm:hidden">
                <p className="break-words font-semibold">{task.text}</p>
                {task.why && <p className="f0b-label text-ink-muted">{task.why}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {queue && hidden > 0 && tasks.length === 0 && (
        <p data-testid="focus-covered" className="text-ink-muted">Nient’altro per oggi oltre alle eccezioni qui sopra.</p>
      )}
      {device && model.allClear && (
        <p className="flex items-center gap-2 font-semibold text-success-strong">
          <CheckCircle2 size={22} aria-hidden="true" /> Tutto sotto controllo
        </p>
      )}
      {device && !queue && !model.allClear && tasks.length === 0 && model.blocker && (
        <p className="text-ink-muted">Nient’altro in coda: prima va risolto ciò che ferma il piano.</p>
      )}
      {!queue && more > 0 && (
        <Link href={TODAY_QUEUE} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
          {more === 1 ? 'e 1 altra cosa' : `e ${more} altre cose`}
        </Link>
      )}
      <SourceStamp source={model.source} retryHref={retryHref} section="prossima-cosa" />
    </section>
  );
}
