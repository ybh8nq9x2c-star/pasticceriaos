// =============================================================================
// <StickyActionBar> — barra azione primaria SEMPRE visibile su mobile, ancorata
// SOPRA la bottom tab bar (--tabbar-h + safe-area: 56 px a 16 px, più alta se col testo grande va su due righe), statica su desktop (lg).
// Stesso linguaggio visivo del pattern receipts/import (glass + blur + divider).
// Presentational puro: funziona in Server e Client Component.
// =============================================================================

import { cn } from '@/lib/utils';

export function StickyActionBar({
  children,
  className,
  fixedOnMobile = false,
}: {
  children: React.ReactNode;
  className?: string;
  fixedOnMobile?: boolean;
}) {
  return (
    <div
      className={cn(
        // bottom = altezza tab bar mobile + notch; su lg torna nel flusso normale.
        'bottom-[calc(var(--tabbar-h,56px)+env(safe-area-inset-bottom))] lg:static lg:bottom-auto z-30',
        fixedOnMobile ? 'fixed inset-x-0 px-4 py-3 lg:px-0 lg:py-0' : 'sticky -mx-4 px-4 py-3 sm:mx-0 sm:px-0',
        'bg-glass backdrop-blur lg:bg-transparent lg:backdrop-blur-0',
        'border-t border-divider lg:border-0',
        className,
      )}
    >
      {children}
    </div>
  );
}
