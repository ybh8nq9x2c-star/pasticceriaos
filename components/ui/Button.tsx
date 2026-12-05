// =============================================================================
// <Button> e <ButtonLink> — CTA. Niente gradient, niente scale on hover,
// niente ombre colorate. Loading = spinner inline + disabled.
// Redesign D1: primary = antracite (azione), mai il colore del marchio né di uno stato.
// Una sola primary per zona; le altre azioni sono secondary o ghost.
// =============================================================================

import Link from 'next/link';
import { cn } from '@/lib/utils';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-primary text-primary-fg hover:bg-primary-hover border border-transparent',
  secondary:
    'bg-surface-2 text-ink border border-border hover:bg-surface-offset hover:border-[color:var(--color-primary-soft)]',
  ghost:
    'bg-transparent text-ink-muted border border-transparent hover:bg-surface-offset hover:text-ink',
  danger:
    'bg-danger text-danger-fg hover:bg-danger-hover border border-transparent',
};

// UX-11: su touch (coarse) minimo 44px per tutte le taglie, 48px per lg
// (azioni ripetute in laboratorio). Desktop invariato.
const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 coarse:h-11 px-3 text-sm gap-1.5',
  md: 'h-10 coarse:h-11 px-4 text-sm gap-2',
  lg: 'h-11 coarse:h-12 px-5 text-base gap-2',
};

// Residuo 3: col testo del browser molto grande (`bigtext:`) l'etichetta va a capo dentro il pulsante, che cresce
// in altezza (almeno 44 px) e non supera la larghezza del contenitore, invece di uscire dallo schermo o tagliarsi.
const BASE =
  'inline-flex items-center justify-center rounded-lg font-semibold select-none ' +
  'transition-colors duration-150 ease-smooth ' +
  'disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap ' +
  'bigtext:whitespace-normal bigtext:h-auto bigtext:min-h-[44px] bigtext:py-2 bigtext:text-center bigtext:max-w-full ' +
  // l'icona va su una riga sua se accanto non c'è posto per la parola più lunga; spezzare la parola è l'ultima risorsa
  'bigtext:flex-wrap bigtext:[overflow-wrap:anywhere]';

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cn('animate-spin h-4 w-4', className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
    </svg>
  );
}

type ButtonProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  fullWidth = false,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(BASE, VARIANTS[variant], SIZES[size], fullWidth && 'w-full', className)}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

type ButtonLinkProps = {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
} & Omit<React.ComponentPropsWithoutRef<typeof Link>, 'href'>;

export function ButtonLink({
  href,
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  className,
  children,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link
      href={href}
      className={cn(BASE, VARIANTS[variant], SIZES[size], fullWidth && 'w-full', className)}
      {...rest}
    >
      {children}
    </Link>
  );
}
