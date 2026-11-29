import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { FACT_LABELS, type FactLabel } from '@/lib/fact-state';
import { sectionSource } from '@/lib/source-status';
import { TodayFocusBlock } from '@/components/today/TodayFocusBlock';
import { readTodayFocus } from './read-today-focus';

export const metadata: Metadata = { title: 'Come va' };
export const dynamic = 'force-dynamic';

const action = 'inline-flex min-h-[44px] items-center rounded-lg px-4 py-2 font-semibold';

const recorded: FactLabel = { state: 'recorded', label: FACT_LABELS.recorded, detail: '' };
const toVerify: FactLabel = { state: 'to_verify', label: FACT_LABELS.to_verify, detail: '' };

export default async function TodayPage() {
  const { focus, orgName, orgId, userId, counter, counterRead } = await readTodayFocus();
  const totals = counter?.reduce(
    (sum, row) => ({
      sold: sum.sold + row.soldQty,
      waste: sum.waste + row.wastedQty,
      remaining: sum.remaining + row.remainingTheoretical,
      hasNegative: sum.hasNegative || row.remainingTheoretical < 0,
    }),
    { sold: 0, waste: 0, remaining: 0, hasNegative: false },
  );
  const figures = totals && [
    { label: 'Venduti', value: totals.sold, fact: recorded },
    { label: 'Invenduti', value: totals.waste, fact: recorded },
    { label: 'Rimasti', value: totals.remaining, fact: totals.hasNegative ? toVerify : recorded },
  ];

  return (
    <div className="f0b-page mx-auto max-w-4xl space-y-4 px-4 py-5 sm:px-6 lg:px-8">
      <header className="cream-heading rounded-xl px-5 py-5">
        <h1 className="text-3xl font-bold">Come va</h1>
        <p className="break-words">Buongiorno, {orgName}</p>
      </header>

      <TodayFocusBlock focus={focus} orgId={orgId} userId={userId} />

      <section aria-labelledby="performance-title" data-testid="today-performance" className="space-y-3 rounded-xl border border-border bg-surface-2 p-5">
        <h2 id="performance-title" className="text-2xl font-bold">Come sta andando</h2>
        {figures && (
          <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-3">
            {figures.map(({ label, value, fact }) => (
              <QuantityFact key={label} caption={label} quantity={value} unit="pz" fact={fact} align="start" size="display" />
            ))}
          </div>
        )}
        <p className="f0b-label text-ink-muted">Registro del banco di oggi{figures ? ' · Invenduti: scarti registrati. Rimasti: saldo da contare a fine turno.' : ''}</p>
        <SourceStamp source={sectionSource([counterRead])} section="banco-riepilogo" />
      </section>

      <details data-testid="today-more" className="group rounded-xl border border-border bg-surface-2 px-5">
        <summary className="flex min-h-[48px] list-none items-center justify-between gap-3 py-3 text-lg font-bold [&::-webkit-details-marker]:hidden">
          Tutto il resto
          <ChevronDown size={20} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <ul className="divide-y divide-divider border-t border-divider pb-2">
          <li><Link href="/activity?coda=operazioni" className={`${action} text-primary hover:underline`}>Ordini e documenti</Link></li>
          <li><Link href="/inventory" className={`${action} text-primary hover:underline`}>Scorte dettagliate</Link></li>
          <li><Link href="/activity" className={`${action} text-primary hover:underline`}>Attività</Link></li>
        </ul>
      </details>

      <p className="f0b-label px-1 text-ink-muted">Su WhatsApp mi scrivi per: prenotazioni · scorte · produzione · riepilogo (in preparazione).</p>
    </div>
  );
}
