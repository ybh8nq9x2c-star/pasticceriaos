// =============================================================================
// <CloseDayCard> — il rito serale in UN posto (P0-A).
// Riceve i passi già calcolati da buildCloseDaySteps (puro, testato): ogni
// passo = titolo da mestiere + conseguenza pratica + un tap. Se non c'è nulla
// da chiudere, il chiamante non la monta proprio.
// =============================================================================

import Link from 'next/link';
import { Moon } from 'lucide-react';
import type { CloseDayStep } from '@/lib/close-day';
import { SourceStamp } from '@/components/ui/SourceStamp';
import type { SectionSource } from '@/lib/source-status';

export function CloseDayCard({ steps, source }: { steps: CloseDayStep[]; source?: SectionSource }) {
  // P8 (Chiusura P0): con una fonte giù i passi costruiti sui fallback vuoti non sono
  // «niente da chiudere»: la card resta e dice cosa non si è letto, con l'orario.
  const down = source !== undefined && source.state !== 'ok';
  if (steps.length === 0 && !down) return null;

  return (
    <section
      aria-label="Chiudi la giornata"
      data-testid="close-day-card"
      className="rounded-2xl border border-primary-soft bg-primary-light/40 overflow-hidden"
    >
      <div className="flex items-center gap-2.5 px-5 py-3.5 border-b border-primary-soft/60">
        <span className="w-8 h-8 rounded-full bg-primary-light flex items-center justify-center shrink-0">
          <Moon className="size-4 text-primary" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-sm font-bold text-ink">Chiudi la giornata</h2>
          <p className="text-xs text-ink-muted">
            {steps.length === 0
              ? 'Non posso dire se manca qualcosa: una fonte non ha risposto.'
              : <>{steps.length === 1 ? 'Manca una cosa' : `Mancano ${steps.length} cose`} perché i numeri di domani dicano la verità{down ? ' (almeno: una fonte non ha risposto)' : ''}.</>}
          </p>
          {source && <SourceStamp source={source} retryHref="/dashboard" section="chiudi-giornata" />}
        </div>
      </div>
      <ol className="divide-y divide-primary-soft/40">
        {steps.map((s, i) => (
          <li key={s.key}>
            <Link
              href={s.href}
              className="flex items-center gap-3 px-5 py-3 hover:bg-primary-light/60 transition-colors group"
            >
              <span
                aria-hidden="true"
                className="w-6 h-6 rounded-full bg-surface-2 border border-primary-soft flex items-center justify-center text-xs font-bold text-primary shrink-0"
              >
                {i + 1}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-ink">{s.title}</span>
                <span className="block text-xs text-ink-muted mt-0.5">{s.consequence}</span>
              </span>
              <span className="shrink-0 text-xs font-semibold text-primary group-hover:underline">
                {s.cta} →
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
