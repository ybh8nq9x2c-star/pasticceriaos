// =============================================================================
// components/shared/Logo.tsx
// Marchio BakeryOs: "B" geometrica costruita da due archi sovrapposti (sezione
// di sfoglia). Monocromatico, usa currentColor: funziona da 20px a 120px e su
// qualsiasi superficie chiara/scura. Unico SVG custom consentito nell'app.
// Il marchio definitivo (BrandLogo, BrandLogoMono, BrandSymbol) usa i file del kit in public/brand.
// =============================================================================

import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

// -----------------------------------------------------------------------------
// Marchio BakeryOS definitivo (kit in public/brand, tracciati originali intatti).
// I file si servono così come sono: niente SVG duplicati nel bundle. `Logo` e `LogoMark` qui sotto restano
// per i chiamanti che non sono passati al nuovo marchio.
//   bakeryos.svg               marchio completo per fondi chiari
//   bakeryos-scuro.svg         marchio completo per fondi scuri
//   bakeryos-simbolo.svg       simbolo isolato
//   bakeryos-monocromatico.svg marchio a un colore
// Tema: [data-theme="dark"] su <html>, già impostato prima del primo paint → la variante `dark:` non lampeggia.
// -----------------------------------------------------------------------------

const BRAND_RATIO = 440 / 96; // viewBox del marchio completo

/** Il file SVG fa da maschera: la forma è quella del kit, il colore è `currentColor` (classe `text-*`). */
function maskStyle(src: string, width: number, height: number): CSSProperties {
  const url = `url(${src})`;
  return {
    width,
    height,
    WebkitMaskImage: url,
    maskImage: url,
    WebkitMaskSize: 'contain',
    maskSize: 'contain',
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
    maskPosition: 'center',
  };
}

/** Marchio completo BakeryOS a colori: variante chiara o scura secondo il tema. */
export function BrandLogo({ height = 28, className }: { height?: number; className?: string }) {
  const width = Math.round(height * BRAND_RATIO);
  return (
    <span className={cn('inline-flex shrink-0', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- SVG statico del kit, l'optimizer immagini è spento */}
      <img src="/brand/bakeryos.svg" alt="BakeryOS" width={width} height={height} className="block dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element -- come sopra, variante per il tema scuro */}
      <img src="/brand/bakeryos-scuro.svg" alt="BakeryOS" width={width} height={height} className="hidden dark:block" />
    </span>
  );
}

/** Marchio completo a un colore: prende il colore di primo piano della superficie su cui sta. */
export function BrandLogoMono({ height = 28, className }: { height?: number; className?: string }) {
  return (
    <span
      role="img"
      aria-label="BakeryOS"
      className={cn('inline-block shrink-0 bg-current', className)}
      style={maskStyle('/brand/bakeryos-monocromatico.svg', Math.round(height * BRAND_RATIO), height)}
    />
  );
}

/** Simbolo isolato BakeryOS, decorativo: l'etichetta la dà il link o il bottone che lo contiene. */
export function BrandSymbol({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block shrink-0 bg-current text-brand-mark', className)}
      style={maskStyle('/brand/bakeryos-simbolo.svg', size, size)}
    />
  );
}

export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      {/* Stelo */}
      <path d="M9 5v22" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      {/* Lobo superiore */}
      <path
        d="M9 5h7.5a6 6 0 0 1 0 12H9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Lobo inferiore, più ampio — la "sfoglia" che cresce */}
      <path
        d="M9 17h9.5a5 5 0 0 1 0 10H9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({
  size = 24,
  withWordmark = true,
  className,
}: {
  size?: number;
  withWordmark?: boolean;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-ink', className)}>
      {/* Il segno è l'unico elemento nel colore del marchio (accent); la scritta resta antracite. */}
      <LogoMark size={size} className="text-accent" />
      {withWordmark && (
        <span className="font-semibold tracking-tight leading-none" style={{ fontSize: Math.max(14, size * 0.66) }}>
          BakeryOs
        </span>
      )}
    </span>
  );
}
