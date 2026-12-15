'use client';

// =============================================================================
// <AppSidebar> — navigazione desktop (≥lg) per entrambi i workspace.
//   • lg (1024–1279px): rail compatta icone-only con tooltip nativo
//   • xl (≥1280px):     sidebar completa 240px con label e sezioni
// Voci e icone arrivano da navConfig (unica fonte di verità). Stato attivo
// (redesign D1): fondo neutro primary-light + testo ink 700 + icona nel colore del
// marchio (accent, unico segno di marchio oltre al logo). Mai border-left colorato.
// =============================================================================

import Link from 'next/link';
import { useNavigationPath } from './useNavigationPath';
import { ChevronDown, Menu } from 'lucide-react';
import { Logo, LogoMark } from '@/components/shared/Logo';
import { OrgBadge } from '@/components/layout/OrgBadge';
import { ChannelChip, channelCopy } from '@/components/today/ChannelChip';
import { ReadyBadge } from '@/components/today/ReadyBadge';
import type { ChannelAccess } from '@/modules/whatsapp/access';
import {
  CUSTOMER_NAV,
  CUSTOMER_DECISIONS,
  CUSTOMER_SERVICE_NAV,
  SUPPLIER_NAV,
  isActivePath,
  type NavSection,
} from './navConfig';
import { cn } from '@/lib/utils';
import { LinkPending } from '@/components/ui/LinkPending';

interface AppSidebarProps {
  variant?: 'customer' | 'supplier';
  orgName: string;
  userEmail: string;
  /** Alert reali (scorte sotto soglia) mostrati come badge su Magazzino. */
  lowStockCount?: number;
  /** Canale dell'agente (solo pasticceria): una riga discreta sopra l'organizzazione. */
  channel?: ChannelAccess;
}

export function AppSidebar({
  variant = 'customer',
  orgName,
  userEmail,
  lowStockCount = 0,
  channel,
}: AppSidebarProps) {
  const pathname = useNavigationPath();
  const sections: NavSection[] = variant === 'customer' ? CUSTOMER_NAV : SUPPLIER_NAV;
  const homeHref = variant === 'customer' ? '/dashboard' : '/supplier';
  const workspaceLabel = variant === 'customer' ? 'Pasticceria' : 'Fornitore';

  return (
    <aside
      aria-label="Navigazione principale"
      className="hidden lg:flex sticky top-0 h-screen w-[68px] xl:w-60 shrink-0 flex-col bg-surface border-r border-border"
    >
      {/* Logo */}
      <div className="flex items-center px-3 xl:px-5 h-14 shrink-0">
        <Link
          href={homeHref}
          aria-label="BakeryOs — vai alla dashboard"
          className="inline-flex items-center text-ink rounded-md justify-center coarse:min-h-[44px] coarse:min-w-[44px]"
        >
          <span className="xl:hidden text-accent"><LogoMark size={22} /></span>
          <span className="hidden xl:inline-flex"><Logo size={22} /></span>
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto px-2 xl:px-3 py-3">
        <nav aria-label={variant === 'customer' ? 'Destinazioni principali' : undefined}>
          <SidebarSections sections={sections} pathname={pathname} lowStockCount={lowStockCount} />
        </nav>
        {variant === 'customer' && (
          <nav aria-label="Menu di servizio" className="mt-4 border-t border-divider pt-3">
            <SidebarSections sections={CUSTOMER_SERVICE_NAV} pathname={pathname} lowStockCount={lowStockCount} />
          </nav>
        )}
      </div>

      {/* Canale + org badge */}
      <div className="p-2 xl:p-3 border-t border-divider shrink-0">
        {variant === 'customer' && channel && channelCopy(channel) && (
          <div className="mb-1">
            <div className="xl:hidden"><ChannelChip access={channel} variant="nav" collapsed /></div>
            <div className="hidden xl:block"><ChannelChip access={channel} variant="nav" /></div>
          </div>
        )}
        <div className="xl:hidden">
          <OrgBadge orgName={orgName} email={userEmail} workspaceLabel={workspaceLabel} collapsed />
        </div>
        <div className="hidden xl:block">
          <OrgBadge orgName={orgName} email={userEmail} workspaceLabel={workspaceLabel} />
        </div>
      </div>
    </aside>
  );
}

function SidebarSections({ sections, pathname, lowStockCount }: {
  sections: NavSection[];
  pathname: string;
  lowStockCount: number;
}) {
  return sections.map((section, index) => {
    const links = (
      <ul className="space-y-0.5">
        {section.items.map((item) => {
          const active = isActivePath(pathname, item.href);
          const Icon = item.icon;
          const showBadge = item.href === '/inventory' && lowStockCount > 0;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                title={item.label}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex items-center gap-2.5 h-10 coarse:h-11 px-3 rounded-lg text-sm transition-colors',
                  'justify-center xl:justify-start',
                  active
                    ? 'bg-primary-light text-ink font-bold'
                    : 'text-ink-muted hover:bg-surface-offset hover:text-ink',
                )}
              >
                <span className={cn('relative inline-flex shrink-0', active && 'text-accent')}>
                  <Icon size={18} aria-hidden="true" />
                  {showBadge && (
                    <span
                      aria-hidden="true"
                      className="xl:hidden absolute -top-1.5 -right-1.5 w-2 h-2 rounded-full bg-danger"
                    />
                  )}
                </span>
                {!active && <LinkPending />}
                <span className="sr-only xl:not-sr-only xl:truncate">{item.label}</span>
                {item === CUSTOMER_DECISIONS && (
                  <span className="absolute top-0 right-0 inline-flex xl:static xl:ml-auto">
                    <ReadyBadge />
                  </span>
                )}
                {showBadge && (
                  <span
                    aria-label={`${lowStockCount} ingredienti sotto soglia`}
                    className="hidden xl:inline-flex ml-auto items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-danger text-danger-fg text-xs font-bold leading-none"
                  >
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
        // La sezione si apre da sola quando la pagina corrente è una sua voce: la voce
        // accesa non resta nascosta dietro il titolo (es. il dettaglio di un ordine).
        <details key={section.title} className="group" open={section.items.some((i) => isActivePath(pathname, i.href)) || undefined}>
          <summary
            aria-label={section.title}
            title={section.title}
            className="flex h-10 coarse:h-11 cursor-pointer list-none items-center justify-center gap-2.5 rounded-lg px-3 text-sm text-ink-muted hover:bg-surface-offset hover:text-ink xl:justify-start [&::-webkit-details-marker]:hidden"
          >
            <Menu size={18} aria-hidden="true" className="shrink-0" />
            <span className="hidden xl:inline">{section.title}</span>
            <ChevronDown size={14} aria-hidden="true" className="ml-auto hidden group-open:rotate-180 xl:block" />
          </summary>
          {links}
        </details>
      );
    }

    return (
      <div key={section.title} className={cn(index > 0 && 'mt-5')}>
        <p className="hidden xl:block px-3 pb-1.5 text-xs text-ink-muted">
          {section.title}
        </p>
        {links}
      </div>
    );
  });
}
