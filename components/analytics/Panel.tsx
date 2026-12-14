import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, type SourceRead } from '@/lib/source-status';

export const card =
  'min-w-0 space-y-3 rounded-2xl border border-border bg-surface-2 p-4 sm:p-5 [overflow-wrap:anywhere]';
export const note = 'text-sm text-ink-muted';
export const heading = 'text-xl font-bold tracking-tight text-ink';
export function Panel({
  read,
  section,
  href,
  children,
}: {
  read: SourceRead;
  section: string;
  href: string;
  children: ReactNode;
}) {
  return (
    <section className={card} data-testid={'analytics-' + section}>
      {children}
      <footer className="flex flex-wrap items-baseline gap-x-2 text-xs text-ink-muted">
        {read.ok && <span>{read.label} ·</span>}
        <SourceStamp source={sectionSource([read])} retryHref={href} section={section} />
      </footer>
    </section>
  );
}
export function Jump({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="flex min-h-11 items-center justify-between gap-2 border-t border-divider pt-2 text-sm font-semibold text-primary hover:underline"
    >
      {children}
      <ArrowRight size={18} aria-hidden className="shrink-0" />
    </Link>
  );
}
