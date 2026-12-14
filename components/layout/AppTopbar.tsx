'use client';

// =============================================================================
// <AppTopbar> — barra contestuale desktop (≥lg), 56px.
// Sinistra: breadcrumb testuale (sezione / pagina) dalla navConfig.
// Destra: notifiche (alert reali), tema, CTA contestuale del workspace; sulla home (/dashboard) chiude la barra
// il marchio BakeryOS completo, nella variante del tema.
// Su mobile è nascosta: la navigazione vive in <MobileChrome>.
// =============================================================================

import Link from 'next/link';
import { useNavigationPath } from './useNavigationPath';
import { Plus } from 'lucide-react';
import { NotificationBell } from '@/components/shared/NotificationBell';
import { ActivityLink } from '@/components/shared/ActivityLink';
import { ThemeToggle } from '@/components/shared/ThemeToggle';
import { HelpLauncher } from '@/components/help/HelpLauncher';
import { BrandLogo } from '@/components/shared/Logo';
import {
  CUSTOMER_CONTEXT_NAV,
  CUSTOMER_NOTICES,
  SUPPLIER_NAV,
  activeNavItem,
  sectionOf,
} from './navConfig';

interface AppTopbarProps {
  variant?: 'customer' | 'supplier';
  /** Conteggio alert reali (scorte sotto soglia) per la campanella. */
  lowStockCount?: number;
  /** Avvisi non letti, separati dalle proposte che si possono confermare. */
  activityUnread?: number;
}

export function AppTopbar({ variant = 'customer', lowStockCount = 0, activityUnread = 0 }: AppTopbarProps) {
  const pathname = useNavigationPath();
  const sections = variant === 'customer' ? CUSTOMER_CONTEXT_NAV : SUPPLIER_NAV;
  const item = activeNavItem(pathname, sections);
  const section = item ? sectionOf(item, sections) : null;
  // Anche «/»: dopo l'accesso la home resta mostrata a quell'indirizzo (redirect del middleware verso /dashboard).
  const isHome = variant === 'customer' && (pathname === '/dashboard' || pathname === '/');
  const label =
    item?.label ??
    (pathname.startsWith('/marketplace') ? 'Marketplace' : 'BakeryOs');

  return (
    <header className="hidden lg:flex sticky top-0 z-40 h-14 items-center justify-between gap-4 px-6 bg-glass backdrop-blur border-b border-divider">
      {/* Breadcrumb */}
      <nav aria-label="Percorso" className="min-w-0">
        <ol className="flex items-center gap-2 text-sm text-ink-muted">
          {section && (
            <>
              <li className="truncate">{section}</li>
              <li aria-hidden="true" className="text-ink-faint">/</li>
            </>
          )}
          <li aria-current="page" className="font-bold text-ink truncate">
            {label}
          </li>
        </ol>
      </nav>

      {/* Azioni */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Redesign D1: azione globale SECONDARIA (contorno). L'azione principale è quella della pagina. */}
        {variant === 'customer' && (
          <Link
            href="/orders/new"
            className="mr-1 inline-flex items-center gap-1.5 h-10 coarse:h-11 px-3 rounded-lg border border-border bg-surface-2 text-ink text-sm font-semibold hover:bg-surface-offset transition-colors"
          >
            <Plus size={16} aria-hidden="true" />
            Nuovo ordine
          </Link>
        )}
        {variant === 'customer' && <ActivityLink unread={activityUnread} active={item === CUSTOMER_NOTICES} />}
        <NotificationBell
          count={lowStockCount}
          href={variant === 'customer' ? '/inventory' : '/supplier/orders'}
          label={
            variant === 'customer'
              ? `${lowStockCount} ingredienti sotto soglia`
              : `${lowStockCount} ordini da evadere`
          }
        />
        {variant === 'customer' && <HelpLauncher className="inline-flex items-center justify-center w-10 h-10 coarse:w-11 coarse:h-11 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-offset transition-colors" />}
        <ThemeToggle />
        {isHome && <BrandLogo height={28} className="ml-3 pl-4 border-l border-divider" />}
      </div>
    </header>
  );
}
