// =============================================================================
// <ExpectedStockFacts> — «Atteso» e «Da verificare» accanto alla scorta (V1).
// `expected` null = lettura degli ordini aperti non riuscita: lo diciamo,
// invece di mostrare un falso zero. Fonte: solo gli ordini d'acquisto
// (`purchase_orders`); gli ordini condivisi del marketplace diventano un ordine
// d'acquisto alla consegna, quindi prima non sono contati (residuo V3).
// =============================================================================

import Link from 'next/link';
import {
  expectedStockFact,
  unconfirmedExpectedFact,
  type ExpectedStock,
} from '@/lib/fact-state';
import { FactTag, QuantityFact } from '@/components/ui/QuantityFact';

export function ExpectedStockFacts({
  expected,
  unit,
  align = 'end',
}: {
  expected: ExpectedStock | null;
  unit: string;
  align?: 'start' | 'end';
}) {
  if (!expected) return <span className="text-xs text-ink-muted">Atteso non disponibile</span>;
  const exp = expectedStockFact(expected);
  const check = unconfirmedExpectedFact(expected);
  if (!exp && !check) return <span className="text-xs text-ink-muted">Nessun ordine d&apos;acquisto aperto</span>;
  return (
    <div className={`flex flex-col gap-1 ${align === 'end' ? 'items-end' : 'items-start'}`}>
      {exp && <QuantityFact quantity={expected.quantity} unit={unit} fact={exp} size="sm" align={align} />}
      {check && (
        <Link href="/orders" className="inline-flex min-h-[44px] items-center hover:underline">
          <FactTag fact={check} />
        </Link>
      )}
    </div>
  );
}
