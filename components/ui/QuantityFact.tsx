// =============================================================================
// <QuantityFact> — gruppo visivo stabile «quantità + unità + stato» (V1, PB-09).
//
// - numero per intero (formatQuantityFull): una misura di 0,0004 kg non si legge «0»;
// - numero monospaziato con cifre tabellari, allineato a destra per default:
//   in una colonna le cifre si leggono in verticale;
// - unità breve (kg, pz…) sempre attaccata al numero, mai a capo da sola;
// - stato SEMPRE come testo (Registrato / Atteso / Da verificare, più il
//   motivo), il colore lo rinforza soltanto.
// L'azione resta al chiamante, sulla stessa riga (vedi <QuantityRow>).
// =============================================================================

import type { ReactNode } from 'react';
import type { FactLabel, FactState } from '@/lib/fact-state';
import { cn } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';

// Varianti "-strong": testo informativo ≥4,5:1 sulle superfici dei due temi (UX-24).
const FACT_TEXT: Record<FactState, string> = {
  recorded: 'text-success-strong',
  expected: 'text-info-strong',
  to_verify: 'text-warning-strong',
};

const FACT_DOT: Record<FactState, string> = {
  recorded: 'bg-success',
  expected: 'bg-info',
  to_verify: 'bg-warning',
};

/**
 * Numero leggibile in italiano, fino a 3 decimali, senza zeri inutili: pezzi, porzioni, conteggi,
 * percentuali. Le misure (materie prime, movimenti, lotti, ricevimenti) vanno per intero con
 * `formatQuantityFull` di lib/units, come fa <QuantityFact>.
 */
export function formatQuantity(n: number): string {
  return n.toLocaleString('it-IT', { maximumFractionDigits: 3 });
}

/** Stato testuale (etichetta · motivo) con pallino di rinforzo. */
export function FactTag({
  fact,
  showDetail = true,
  className,
}: {
  fact: FactLabel;
  showDetail?: boolean;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', FACT_TEXT[fact.state], className)}>
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', FACT_DOT[fact.state])} />
      <span>
        {fact.label}
        {showDetail && fact.detail ? <span className="font-normal"> · {fact.detail}</span> : null}
      </span>
    </span>
  );
}

export function QuantityFact({
  quantity,
  unit,
  fact,
  caption,
  danger = false,
  size = 'md',
  align = 'end',
  showDetail = true,
  className,
}: {
  quantity: number;
  /** Unità breve (UNIT_SHORT). */
  unit: string;
  fact?: FactLabel | null;
  /** Etichetta sopra il numero (es. «Atteso», «Ricevuto»). */
  caption?: string;
  /** Numero in rosso (es. sotto zero): lo stato testuale resta obbligatorio. */
  danger?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'display';
  align?: 'start' | 'end';
  showDetail?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'inline-flex min-w-0 flex-col gap-0.5',
        align === 'end' ? 'items-end text-right' : 'items-start text-left',
        className,
      )}
    >
      {caption && <span className="text-xs text-ink-muted">{caption}</span>}
      <span className={size === 'display' ? 'max-w-full break-words' : 'whitespace-nowrap'}>
        <span
          className={cn(
            'font-mono tnum font-semibold',
            size === 'sm' && 'text-sm',
            size === 'md' && 'text-md',
            size === 'lg' && 'text-xl',
            size === 'display' && 'text-3xl [overflow-wrap:anywhere]',
            danger ? (size === 'display' ? 'text-warning-strong' : 'text-danger') : 'text-ink',
          )}
        >
          {formatQuantityFull(quantity)}
        </span>
        <span className="ml-1 text-xs text-ink-muted">{unit}</span>
      </span>
      {fact && <FactTag fact={fact} showDetail={showDetail} />}
    </div>
  );
}

/**
 * Riga «oggetto | quantità | azione»: nome a sinistra (si accorcia), gruppo
 * quantità a destra con larghezza stabile, azione in coda sulla stessa riga.
 * Sotto `sm` l'azione va a capo a tutta larghezza solo se `stackAction`.
 */
export function QuantityRow({
  children,
  quantity,
  action,
  stackAction = false,
  className,
}: {
  children: ReactNode;
  quantity: ReactNode;
  action?: ReactNode;
  stackAction?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-3',
        stackAction && 'flex-wrap sm:flex-nowrap',
        className,
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <div className="flex shrink-0 flex-col items-end gap-1">{quantity}</div>
      {action && (
        <div className={cn('shrink-0 self-center', stackAction && 'basis-full sm:basis-auto')}>{action}</div>
      )}
    </div>
  );
}
