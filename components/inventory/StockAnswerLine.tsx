// =============================================================================
// <StockAnswerLine> — la risposta in una riga (V3): quantità + unità + stato,
// poi «aggiornato … · da <fonte> del …». Nei tre stati onesti senza numero
// (da inizializzare, non disponibile) mostra l'etichetta al posto della cifra:
// mai un falso zero. «Zero registrato» mostra 0 con la sua etichetta.
// =============================================================================

import { QuantityFact } from '@/components/ui/QuantityFact';
import { lastMovementSource, type LastMovementInfo, type StockAnswer } from '@/modules/inventory/answer';
import { cn } from '@/lib/utils';

const NO_NUMBER_TONE: Record<'not_initialized' | 'unavailable', string> = {
  not_initialized: 'text-info-strong',
  unavailable: 'text-warning-strong',
};

export function StockAnswerValue({
  answer,
  unit,
  size = 'md',
  align = 'end',
}: {
  answer: StockAnswer;
  unit: string;
  size?: 'sm' | 'md' | 'lg' | 'display';
  align?: 'start' | 'end';
}) {
  if (answer.quantity === null) {
    const tone = NO_NUMBER_TONE[answer.state as 'not_initialized' | 'unavailable'] ?? 'text-ink-muted';
    return (
      <span
        className={cn('text-sm font-semibold', tone, align === 'end' ? 'text-right' : 'text-left')}
        data-answer-state={answer.state}
      >
        {answer.label}
      </span>
    );
  }
  if (answer.state === 'zero_recorded') {
    return (
      <span data-answer-state={answer.state}>
        <QuantityFact
          quantity={0}
          unit={unit}
          size={size}
          align={align}
          fact={{ state: 'recorded', label: answer.label, detail: answer.detail }}
          showDetail={false}
        />
      </span>
    );
  }
  return (
    <span data-answer-state={answer.state}>
      <QuantityFact
        quantity={answer.quantity}
        unit={unit}
        size={size}
        align={align}
        fact={answer.fact}
        danger={answer.quantity < 0}
        showDetail={false}
      />
    </span>
  );
}

/** «aggiornato oggi alle 07:43 · da ricevimento del 25/11», oppure il motivo dello stato. */
export function StockAnswerSource({
  answer,
  lastMovement,
  now,
  className,
}: {
  answer: StockAnswer;
  lastMovement: LastMovementInfo | null;
  now: Date;
  className?: string;
}) {
  const src = answer.state === 'unavailable' ? null : lastMovementSource(lastMovement, now);
  return (
    <p className={cn('text-xs text-ink-muted', className)}>
      {src ? (
        <>
          {src.updated} · {src.source}
        </>
      ) : (
        answer.detail
      )}
    </p>
  );
}
