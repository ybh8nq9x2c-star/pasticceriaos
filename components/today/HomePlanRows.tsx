'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

/** Le righe arrivano già pronte dal server. Solo l'apertura dell'elenco è locale. */
export function HomePlanRows({ planId, count, children }: {
  planId: string;
  count: number;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      {count > 0 ? (
        <ul
          id="home-plan-recipes"
          className={cn(
            'divide-y divide-divider border-b border-divider',
            !expanded && '[&>li:nth-child(n+4)]:hidden max-lg:[&>li:not(:first-child)]:hidden',
          )}
        >
          {children}
        </ul>
      ) : <p className="text-ink-muted">Il piano di oggi non ha ancora ricette.</p>}

      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <Link href={`/production/${planId}`} data-testid="home-plan-open" className="link inline-flex min-h-11 items-center gap-1 font-semibold text-primary">
          Apri il piano <ChevronRight size={18} aria-hidden="true" />
        </Link>
        {count > 1 && (
          <Button
            variant="ghost"
            size="sm"
            className={cn('min-h-11 !whitespace-normal !px-1', count <= 3 && 'lg:hidden')}
            data-testid="home-plan-expand"
            aria-expanded={expanded}
            aria-controls="home-plan-recipes"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Riduci elenco' : `Tutte le ${count} ricette`}
            <ChevronDown size={18} aria-hidden="true" className={expanded ? 'rotate-180' : undefined} />
          </Button>
        )}
      </div>
    </>
  );
}
