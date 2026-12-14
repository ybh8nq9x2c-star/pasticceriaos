'use client';

// =============================================================================
// <MobileChrome> — chrome di navigazione mobile (< lg), tre superfici:
//   • top bar 52px: titolo · coda personale · aiuto e scorte · simbolo della pasticceria
//   • bottom tab bar 56px: 4 destinazioni primarie + "Altro" (drawer); col testo del browser molto grande
//     (`tabwrap:`) le voci vanno a capo su più righe e l'altezza vera finisce in --tabbar-h (residuo 3)
//   • drawer "Altro": menu di servizio per la pasticceria, menu completo per il fornitore
// Stessa estetica chiara del desktop (superfici, token, Lucide). Nessun dato
// inventato: i badge mostrano solo conteggi reali ricevuti via props.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useNavigationPath } from './useNavigationPath';
import { ChevronDown, Menu, X, LogOut } from 'lucide-react';
import { signOutAction } from '@/modules/identity/actions';
import { BrandSymbol, LogoMark } from '@/components/shared/Logo';
import { NotificationBell } from '@/components/shared/NotificationBell';
import { ReadyBadge } from '@/components/today/ReadyBadge';
import { ThemeToggle } from '@/components/shared/ThemeToggle';
import { HelpLauncher } from '@/components/help/HelpLauncher';
import { Badge } from '@/components/ui/Badge';
import { ChannelChip } from '@/components/today/ChannelChip';
import type { ChannelAccess } from '@/modules/whatsapp/access';
import {
  CUSTOMER_CONTEXT_NAV, CUSTOMER_MOBILE_MENU, CUSTOMER_BOTTOM, CUSTOMER_DECISIONS, CUSTOMER_NOTICES,
  SUPPLIER_NAV, SUPPLIER_BOTTOM,
  isActivePath, activeNavItem, type NavItem, type NavSection,
} from './navConfig';
import { cn } from '@/lib/utils';
import { LinkPending } from '@/components/ui/LinkPending';
import { useDialogFocus } from '@/components/ui/useDialogFocus';

interface MobileChromeProps {
  variant: 'customer' | 'supplier';
  orgName: string;
  userEmail: string;
  lowStockCount?: number;
  /** Avvisi non letti, separati dalle proposte che si possono confermare. */
  activityUnread?: number;
  /** Canale dell'agente (solo pasticceria): una riga nel menu «Altro», non un banner. */
  channel?: ChannelAccess;
}

export function MobileChrome({ variant, orgName, userEmail, lowStockCount = 0, activityUnread = 0, channel }: MobileChromeProps) {
  const pathname = useNavigationPath();
  const [open, setOpen] = useState(false);
  // Residuo 3: l'altezza della riga delle voci (senza safe area) in --tabbar-h, letta dalle barre appiccicate e
  // dal margine in fondo alle pagine. 56 px a 16 px (come il valore di partenza in globals.css); di più quando
  // col testo grande le voci vanno a capo; nessun valore quando la barra è nascosta (da lg).
  const tabRowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = tabRowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const apply = () => {
      const h = row.getBoundingClientRect().height;
      if (h > 0) root.style.setProperty('--tabbar-h', `${Math.round(h)}px`);
      else root.style.removeProperty('--tabbar-h');
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(row);
    return () => { ro.disconnect(); root.style.removeProperty('--tabbar-h'); };
  }, []);
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);

  const sections: NavSection[] = variant === 'customer' ? CUSTOMER_MOBILE_MENU : SUPPLIER_NAV;
  const context = variant === 'customer' ? CUSTOMER_CONTEXT_NAV : SUPPLIER_NAV;
  const bottom: NavItem[] = variant === 'customer' ? CUSTOMER_BOTTOM : SUPPLIER_BOTTOM;
  const title = activeNavItem(pathname, context)?.label
    ?? (pathname.startsWith('/marketplace') ? 'Marketplace' : 'BakeryOs');

  // La coda resta accanto agli stessi comandi anche passando da una pagina all'altra.
  const queueActive = isActivePath(pathname, CUSTOMER_DECISIONS.href);
  const compactTitle = variant === 'customer' && (queueActive || pathname === '/dashboard' || pathname === '/');
  const QueueIcon = CUSTOMER_DECISIONS.icon;
  const homeLink = (
    <Link
      href={variant === 'customer' ? '/dashboard' : '/supplier'}
      aria-label="BakeryOs — vai alla dashboard"
      className="inline-flex items-center justify-center w-11 h-11 rounded-lg shrink-0"
    >
      <BrandSymbol size={24} />
    </Link>
  );

  // Chiudi il drawer al cambio rotta (dopo un tap di navigazione).
  useEffect(() => { setOpen(false); }, [pathname]);

  // Tab resta nel menu; alla chiusura il fuoco torna ad «Altro». Prima dell'effetto sotto (fuoco iniziale).
  useDialogFocus(drawerRef, open);

  // Esc chiude; scroll body bloccato; focus iniziale sul bottone di chiusura.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false); }
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <>
      {/* ── Top bar mobile ─────────────────────────────────────────────────── */}
      <header className="lg:hidden sticky top-0 z-40 bg-surface border-b border-border safe-area-pt">
        {/* Su Oggi e Da confermare il titolo è già nel contenuto. Il collegamento
            rimane nella stessa posizione. Con testo grande le azioni vanno a capo. */}
        <div className={cn(
          'flex items-center px-3',
          variant === 'customer' ? 'min-h-[52px] gap-1 tabwrap:flex-wrap tabwrap:px-2' : 'gap-2 h-[52px] bigtext:h-auto bigtext:min-h-[52px]',
        )}>
          {variant === 'supplier' && homeLink}
          <h2 className={cn(
            'flex-1 min-w-0 text-md font-bold leading-tight text-ink bigtext:sr-only',
            compactTitle ? 'sr-only' : 'line-clamp-2',
            variant === 'customer' && 'tabwrap:sr-only',
          )}>{title}</h2>
          {variant === 'supplier' && <span aria-hidden="true" className="hidden flex-1 bigtext:block" />}
          {variant === 'customer' && (
            <Link
              data-testid="mobile-decisions-link"
              href={CUSTOMER_DECISIONS.href}
              aria-current={queueActive ? 'page' : undefined}
              className={cn(
                'relative inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border px-2 text-sm font-bold text-ink',
                compactTitle ? 'mr-auto' : 'tabwrap:mr-auto',
                queueActive ? 'border-transparent bg-primary-light' : 'border-border hover:bg-surface-offset',
              )}
            >
              <QueueIcon size={18} aria-hidden="true" className={cn('shrink-0', !compactTitle && 'hidden sm:block', queueActive && 'text-accent')} />
              <span className="min-w-0 break-words">{CUSTOMER_DECISIONS.label}</span>
              <ReadyBadge />
              <LinkPending />
            </Link>
          )}
          {variant === 'customer' && <HelpLauncher className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-ink-muted hover:text-ink active:bg-surface-offset transition-colors shrink-0" />}
          <NotificationBell
            count={variant === 'customer' ? lowStockCount : 0}
            href={variant === 'customer' ? '/inventory' : '/supplier/orders'}
            label={`${lowStockCount} ingredienti sotto soglia`}
            className="w-11 h-11 shrink-0"
          />
          {variant === 'customer' && homeLink}
        </div>
      </header>

      {/* ── Drawer "Altro" ─────────────────────────────────────────────────── */}
      {open && (
        <div className="lg:hidden fixed inset-0 z-50">
          <button
            type="button"
            aria-label="Chiudi il menu"
            onClick={() => setOpen(false)}
            className="absolute inset-0 bg-black/40"
          />
          <nav
            ref={drawerRef}
            id="mobile-drawer"
            aria-label={variant === 'customer' ? 'Menu di servizio' : 'Menu completo'}
            className="absolute inset-x-0 bottom-0 max-h-[85dvh] flex flex-col rounded-t-xl bg-surface border-t border-border shadow-lg pb-safe"
            style={{ animation: 'bk-sheet-in 220ms cubic-bezier(0.16,1,0.3,1) both' }}
          >
            <div className="flex items-center justify-between pl-4 pr-2 pt-3 pb-2">
              <span className="inline-flex items-center gap-2 text-ink">
                <LogoMark size={20} />
                <span className="text-md font-semibold">BakeryOs</span>
              </span>
              <div className="flex items-center gap-1">
                <ThemeToggle className="w-11 h-11" />
                <button
                  ref={closeRef}
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Chiudi il menu"
                  className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-ink-muted hover:bg-surface-offset"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-3 pb-2">
              {sections.map((section) => {
                const links = (
                  <ul>
                    {section.items.map((item) => {
                      const active = isActivePath(pathname, item.href);
                      const Icon = item.icon;
                      return (
                        <li key={item.href}>
                          <Link
                            href={item.href}
                            onClick={variant === 'customer' ? () => setOpen(false) : undefined}
                            aria-current={active ? 'page' : undefined}
                            className={cn(
                              'flex items-center gap-3 min-h-[44px] px-3 rounded-lg text-md',
                              active
                                ? 'bg-primary-light text-ink font-bold'
                                : 'text-ink hover:bg-surface-offset',
                            )}
                          >
                            <Icon size={18} aria-hidden="true" className={cn('shrink-0', active && 'text-accent')} />
                            <span className="truncate">{item.label}</span>
                            {item === CUSTOMER_NOTICES && activityUnread > 0 && (
                              <span className="ml-auto inline-flex items-center rounded-full bg-primary px-2 text-xs font-bold text-primary-fg">
                                {activityUnread} da leggere
                              </span>
                            )}
                            {item.href === '/inventory' && lowStockCount > 0 && (
                              <span className="ml-auto inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-danger text-danger-fg text-xs font-bold">
                                {lowStockCount > 99 ? '99+' : lowStockCount}
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                );

                if (section.collapsible) {
                  return (
                    <details key={section.title} className="group mb-2">
                      <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between rounded-md px-3 text-md font-medium text-ink hover:bg-surface-offset [&::-webkit-details-marker]:hidden">
                        {section.title}
                        <ChevronDown size={18} aria-hidden="true" className="group-open:rotate-180" />
                      </summary>
                      {links}
                    </details>
                  );
                }

                return (
                  <div key={section.title} className="mb-2">
                    <p className="px-3 pt-2 pb-1 text-xs text-ink-muted">
                      {section.title}
                    </p>
                    {links}
                  </div>
                );
              })}
            </div>

            {variant === 'customer' && channel && (
              <div className="px-2 py-1 border-t border-divider">
                <ChannelChip access={channel} variant="nav" />
              </div>
            )}

            <div className="flex items-center gap-3 px-4 py-3 border-t border-divider">
              <span
                aria-hidden="true"
                className="flex items-center justify-center w-9 h-9 rounded-lg bg-primary-light text-ink text-sm font-bold shrink-0"
              >
                {(orgName.trim().charAt(0) || '?').toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-ink break-words line-clamp-2">{orgName}</span>
                <span className="flex items-center gap-2 mt-0.5">
                  <Badge variant="primary" size="sm">
                    {variant === 'customer' ? 'Pasticceria' : 'Fornitore'}
                  </Badge>
                  <span className="text-xs text-ink-muted truncate">{userEmail}</span>
                </span>
              </span>
              <form action={signOutAction}>
                <button
                  type="submit"
                  aria-label="Esci dall'account"
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-border text-sm font-semibold text-ink-muted hover:text-danger hover:bg-danger-light transition-colors"
                >
                  <LogOut size={14} aria-hidden="true" />
                  Esci
                </button>
              </form>
            </div>
          </nav>
        </div>
      )}

      {/* ── Bottom tab bar ─────────────────────────────────────────────────── */}
      <nav
        aria-label="Navigazione rapida"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-surface border-t border-border pb-safe"
      >
        {/* Colonne uguali finché le etichette ci stanno; quando lo schermo è stretto rispetto al testo (`tabwrap:`)
            le voci, larghe quanto la loro etichetta intera con l'icona accanto (righe da 44 px invece di 56),
            riempiono le righe e vanno a capo invece di sovrapporsi o tagliarsi. */}
        <div
          ref={tabRowRef}
          className="grid tabwrap:flex tabwrap:flex-wrap"
          style={{ gridTemplateColumns: `repeat(${bottom.length + 1}, minmax(0, 1fr))` }}
        >
          {bottom.map((item) => {
            const active = isActivePath(pathname, item.href);
            const Icon = item.icon;
            const showBadge = item.href === '/inventory' && lowStockCount > 0;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex flex-col items-center justify-center gap-1 min-h-[56px] text-xs tabwrap:flex-[1_1_auto] tabwrap:min-w-max tabwrap:flex-row tabwrap:gap-1.5 tabwrap:min-h-[44px] tabwrap:px-1.5',
                  active ? 'text-ink font-bold' : 'text-ink-muted',
                )}
              >
                <span className={cn('relative inline-flex', showBadge && 'tabwrap:mr-2')}>
                  <Icon size={22} aria-hidden="true" />
                  {showBadge && (
                    <span
                      aria-label={`${lowStockCount} alert`}
                      className="absolute -top-1 -right-2 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-danger text-danger-fg text-xs font-bold leading-none"
                    >
                      {lowStockCount > 9 ? '9+' : lowStockCount}
                    </span>
                  )}
                </span>
                {/* Etichette in rem (text-xs della voce): 14 px a 16 px come prima, poi crescono col testo del browser (niente più tetto). */}
                <span className="leading-none">{item.label}</span>
                {active && (
                  <span aria-hidden="true" className="absolute top-0 h-0.5 w-8 rounded-full bg-accent" />
                )}
                {!active && <LinkPending />}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={variant === 'customer' ? 'Apri il menu di servizio' : 'Apri il menu completo'}
            aria-expanded={open}
            aria-controls="mobile-drawer"
            className="flex flex-col items-center justify-center gap-1 min-h-[56px] text-xs text-ink-muted tabwrap:flex-[1_1_auto] tabwrap:min-w-max tabwrap:flex-row tabwrap:gap-1.5 tabwrap:min-h-[44px] tabwrap:px-1.5"
          >
            <Menu size={22} aria-hidden="true" />
            <span className="leading-none">Altro</span>
          </button>
        </div>
      </nav>
    </>
  );
}
