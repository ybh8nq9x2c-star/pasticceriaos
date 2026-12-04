// =============================================================================
// <Badge> — stato entità. Pill in tondo (niente maiuscolo), xs grassetto, niente ombre.
// Il testo dice lo stato; il colore lo rinforza soltanto.
// =============================================================================

import { cn } from '@/lib/utils';

export type BadgeVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'primary';

// Testo nelle varianti "-strong": garantisce WCAG AA (≥4.5:1) sul fondo tinta.
const VARIANTS: Record<BadgeVariant, string> = {
  success: 'bg-success-light text-success-strong',
  warning: 'bg-warning-light text-warning-strong',
  danger:  'bg-danger-light text-danger-hover',
  info:    'bg-info-light text-info-strong',
  neutral: 'bg-surface-offset text-ink-muted',
  primary: 'bg-primary-light text-ink',
};

const SIZES = {
  sm: 'px-2 py-px text-xs',
  md: 'px-2.5 py-0.5 text-xs',
} as const;

export function Badge({
  children,
  variant = 'neutral',
  size = 'md',
  className,
}: {
  children: React.ReactNode;
  variant?: BadgeVariant;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <span
      className={cn(
        // residuo 3: col testo molto grande il badge va a capo invece di uscire dal contenitore
        'inline-flex items-center rounded-full font-semibold whitespace-nowrap animate-state-fade',
        'bigtext:whitespace-normal bigtext:max-w-full bigtext:[overflow-wrap:anywhere]',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    >
      {children}
    </span>
  );
}
