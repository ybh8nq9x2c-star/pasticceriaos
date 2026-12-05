// =============================================================================
// <StockSearchForm> — «Quanto ho adesso?» (V3, PB-04/PB-06, T12).
// Form GET verso /inventory/cerca: funziona senza JavaScript, la ricerca è
// lato server (Zod + client di sessione + RLS). Lo stesso campo sta in
// Magazzino, in Oggi e in Vendite, così la domanda è a un tocco ovunque.
// =============================================================================

import Link from 'next/link';
import { Search, CalendarDays } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FormPending } from '@/components/ui/FormPending';

export function StockSearchForm({
  defaultValue,
  autoFocus = false,
  showPickupsLink = true,
  className,
}: {
  defaultValue?: string;
  autoFocus?: boolean;
  /** Mostra la scorciatoia «Ritiri per giorno» accanto al campo. */
  showPickupsLink?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-2 sm:flex-row sm:items-center', className)}>
      <form action="/inventory/cerca" method="get" role="search" className="flex flex-1 gap-2" data-testid="stock-search">
        <label htmlFor="stock-search-q" className="sr-only">
          Cerca prodotto, ricetta o lotto
        </label>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
          <input
            id="stock-search-q"
            name="q"
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            defaultValue={defaultValue}
            autoFocus={autoFocus}
            minLength={2}
            maxLength={60}
            required
            placeholder="Quanto ho? Burro, Sacher, lotto…"
            className="h-11 w-full rounded-xl border border-border bg-surface-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus/30"
          />
        </div>
        <button
          type="submit"
          className="relative inline-flex items-center justify-center h-11 shrink-0 rounded-lg border border-border bg-surface-2 px-4 text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
        >
          Cerca
          <FormPending />
        </button>
      </form>
      {showPickupsLink && (
        <Link
          href="/inventory/ritiri"
          className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-2 px-4 text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
        >
          <CalendarDays className="size-4" aria-hidden="true" /> Ritiri per giorno
        </Link>
      )}
    </div>
  );
}
