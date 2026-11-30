// =============================================================================
// <PassageReceipt> — V5: la stessa ricevuta dopo ogni passaggio chiave
// (ricevimento, prenotazione → piano, prenotazione → consegna, piano → esito,
// vendita). Chi ha confermato cosa, effetto, residuo, prossima azione.
// Modello: lib/passage-receipt.ts. Nessun hook: va bene in pagine server e
// dentro form client.
// =============================================================================

import Link from 'next/link';
import { CheckCircle2, AlertTriangle, Info, ArrowRight } from 'lucide-react';
import type { PassageReceiptModel } from '@/lib/passage-receipt';
import { cn } from '@/lib/utils';

const TONE = {
  success: { box: 'border-success-soft bg-success-light', title: 'text-success-strong', Icon: CheckCircle2 },
  warning: { box: 'border-warning-soft bg-warning-light', title: 'text-warning-strong', Icon: AlertTriangle },
  info: { box: 'border-border bg-info-light', title: 'text-info-strong', Icon: Info },
} as const;

const FACT_TONE = { ok: 'text-ink', warn: 'text-warning-strong', muted: 'text-ink-muted' } as const;

export function PassageReceipt({ model, className }: { model: PassageReceiptModel; className?: string }) {
  const t = TONE[model.tone];
  const NextLink = model.next?.href.startsWith('#') ? 'a' : Link;
  return (
    <section
      role="status"
      aria-label={model.title}
      data-testid="passage-receipt"
      data-kind={model.kind}
      className={cn('rounded-lg border px-4 py-3 text-sm animate-state-fade', t.box, className)}
    >
      <p className={cn('flex items-start gap-2 font-semibold', t.title)}>
        <t.Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>{model.title}</span>
      </p>
      {model.confirmedBy && <p className="mt-0.5 pl-6 text-xs text-ink-muted">{model.confirmedBy}</p>}

      <dl className="mt-2 space-y-1 pl-6">
        {model.facts.map((f, i) => (
          <div key={i} className="flex flex-wrap gap-x-2 text-xs">
            <dt className="font-semibold text-ink">{f.label}</dt>
            <dd className={FACT_TONE[f.tone ?? 'ok']}>{f.value}</dd>
          </div>
        ))}
        <div className="flex flex-wrap gap-x-2 text-xs" data-testid="passage-residual">
          <dt className="font-semibold text-ink">Residuo</dt>
          <dd className={model.residual ? 'text-warning-strong' : 'text-ink-muted'}>
            {model.residual ?? 'niente in sospeso'}
          </dd>
        </div>
      </dl>

      {(model.next || model.secondary.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pl-6">
          {model.next && (
            <NextLink
              href={model.next.href}
              data-testid="passage-next"
              className="inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-primary hover:underline"
            >
              {model.next.label} <ArrowRight size={14} aria-hidden="true" className="shrink-0" />
            </NextLink>
          )}
          {model.secondary.map((a) => (
            <Link key={a.href} href={a.href} className="inline-flex min-h-[44px] items-center text-xs font-semibold text-ink-muted hover:text-ink hover:underline">
              {a.label}
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
