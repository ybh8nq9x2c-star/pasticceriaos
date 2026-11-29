'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2 } from 'lucide-react';
import { FACT_LABELS } from '@/lib/fact-state';
import { readDeviceResumeItems } from '@/lib/resume-queue';
import { includeDeviceDrafts, TODAY_QUEUE, type TodayFocus } from '@/lib/today-focus';
import { SourceStamp } from '@/components/ui/SourceStamp';

export function TodayFocusBlock({ focus, orgId, userId, queue = false }: {
  focus: TodayFocus;
  orgId: string;
  userId: string;
  queue?: boolean;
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
  const { urgent, others } = model;
  const tasks = urgent ? (queue ? [urgent, ...others] : [urgent]) : [];
  const retryHref = queue ? (tasks.length < 5 ? '/activity?coda=oggi' : undefined) : (others.length ? undefined : '/dashboard');
  return (
    <section id={queue ? 'coda' : undefined} aria-labelledby="focus-title" data-testid="today-focus" className="scroll-mt-16 space-y-3 rounded-xl border border-border bg-surface-2 p-5">
      <h2 id="focus-title" className="text-2xl font-bold">{queue ? 'Cose da fare oggi' : 'Cosa devo fare adesso?'}</h2>
      {tasks.length > 0 && (
        <ul className="divide-y divide-divider">
          {tasks.map((task) => (
            <li key={task.kind} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <div className="min-w-0 grow basis-64">
                <p className={task.verify ? 'f0b-label font-bold text-warning-strong' : 'f0b-label font-bold text-primary'}>
                  {task.verify ? FACT_LABELS.to_verify : 'Da fare'}
                </p>
                <p className="break-words text-lg font-semibold">{task.text}</p>
              </div>
              <Link href={task.href} className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover">{task.label}</Link>
            </li>
          ))}
        </ul>
      )}
      {device && model.allClear && (
        <p className="flex items-center gap-2 text-lg font-semibold text-success-strong">
          <CheckCircle2 size={22} aria-hidden="true" /> Tutto sotto controllo
        </p>
      )}
      <SourceStamp source={model.source} retryHref={retryHref} section="prossima-cosa" />
      {!queue && others.length > 0 && (
        <Link href={TODAY_QUEUE} className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">
          {others.length === 1 ? 'e 1 altra cosa' : `e ${others.length} altre cose`}
        </Link>
      )}
    </section>
  );
}
