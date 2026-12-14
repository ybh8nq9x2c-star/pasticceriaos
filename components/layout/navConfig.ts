// =============================================================================
// components/layout/navConfig.ts
// Single source of truth for navigation, shared by sidebar, topbar (breadcrumb)
// e bottom nav mobile. Icone: esclusivamente Lucide (design system).
// =============================================================================

import type { LucideIcon } from 'lucide-react';
import {
  Home,
  ChefHat,
  BookOpen,
  Truck,
  Warehouse,
  Wheat,
  BarChart3,
  Settings,
  LifeBuoy,
  Inbox,
  Package,
  PackageCheck,
  Users,
  KeyRound,
  Activity,
  Store,
} from 'lucide-react';

export type NavItem = { href: string; label: string; icon: LucideIcon };
export type NavSection = { title: string; items: NavItem[]; collapsible?: boolean };

// ── Customer workspace (route group `(main)`) ────────────────────────────────
// Reduction System (ADR 015): Analytics entra nella Console al posto di Setup; ricette e
// anagrafiche restano nel menu di servizio. Nessuna voce «Vendite» (lo storico e la lettura
// economica sono in Analytics) e nessuna «Scarica per ricetta» (si registra da Produzione).
const customerSetup = { href: '/recipes', label: 'Ricette e anagrafiche', icon: BookOpen };
const customerAnalytics = { href: '/analytics', label: 'Analytics', icon: BarChart3 };
const customerSettings = { href: '/settings', label: 'Impostazioni', icon: Settings };
const customerHelp = { href: '/help', label: 'Guida', icon: LifeBuoy };

export const CUSTOMER_DECISIONS = { href: '/activity?coda=oggi', label: 'Da confermare', icon: Inbox };
export const CUSTOMER_NOTICES = { href: '/activity', label: 'Avvisi', icon: Activity };
const orderDocuments = { href: '/activity?coda=operazioni', label: 'Ordini e documenti', icon: Package };

export const CUSTOMER_NAV: NavSection[] = [
  {
    title: 'Console',
    items: [
      { href: '/dashboard', label: 'Oggi', icon: Home },
      CUSTOMER_DECISIONS,
      { href: '/banco', label: 'Banco', icon: Store },
      customerAnalytics,
      customerSettings,
    ],
  },
];

// Reduction System R3: UNA voce «Magazzino» per scorte, ordini d'acquisto,
// ricevimenti, documenti e movimenti. Le viste interne (components/warehouse/
// WarehouseTabs) tengono distinti i fatti; qui si riunisce solo l'accesso.
// «Da confermare» sta nella Console: non si ripete qui.
const customerOperations: NavSection = {
  title: 'Operativo',
  collapsible: true,
  items: [
    { href: '/production', label: 'Produzione', icon: ChefHat },
    { href: '/inventory', label: 'Magazzino', icon: Warehouse },
    { href: '/ingredients', label: 'Ingredienti', icon: Wheat },
    { href: '/suppliers', label: 'Fornitori', icon: Truck },
  ],
};

/** Percorsi che appartengono all'area Magazzino pur non stando sotto /inventory. */
export const WAREHOUSE_PATHS = ['/orders', '/receipts', '/documents'] as const;

export const CUSTOMER_SERVICE_NAV: NavSection[] = [
  { title: 'Servizio', items: [customerHelp, customerSetup] },
  customerOperations,
];

export const CUSTOMER_MOBILE_MENU: NavSection[] = [
  {
    title: 'Servizio',
    items: [CUSTOMER_NOTICES, customerHelp, customerAnalytics, customerSetup, customerSettings],
  },
  customerOperations,
];

// Destinazioni con lo stesso pathname: solo la coda appartiene alla Console.
// Gli avvisi si aprono dalla barra desktop o da Altro. Il riepilogo ordini
// resta raggiungibile da Oggi, senza aggiungere una voce al menu operativo.
export const CUSTOMER_CONTEXT_NAV = [
  ...CUSTOMER_NAV,
  ...CUSTOMER_SERVICE_NAV,
  { title: 'Attività', items: [CUSTOMER_NOTICES, orderDocuments] },
];

// Destinazioni primarie bottom nav mobile (la quinta è il drawer "Altro").
// R3: i ricevimenti sono una vista di Magazzino, quindi la barra non li ripete:
// Oggi · Produzione · Banco · Magazzino. Una sola voce accesa per pagina.
export const CUSTOMER_BOTTOM: NavItem[] = [
  { href: '/dashboard',  label: 'Oggi',       icon: Home },
  { href: '/production', label: 'Produzione', icon: ChefHat },
  { href: '/banco',      label: 'Banco',      icon: Store },
  { href: '/inventory',  label: 'Magazzino',  icon: Warehouse },
];

// ── Supplier workspace (`/supplier`) ─────────────────────────────────────────
export const SUPPLIER_NAV: NavSection[] = [
  {
    title: 'Operativo',
    items: [
      { href: '/supplier',           label: 'Dashboard',         icon: Home },
      { href: '/supplier/orders',    label: 'Ordini ricevuti',   icon: Inbox },
      { href: '/supplier/receipts',  label: 'Ricevimenti',       icon: PackageCheck },
      { href: '/supplier/catalog',   label: 'Catalogo & listino', icon: Package },
      { href: '/supplier/customers', label: 'Clienti bakery',    icon: Users },
      { href: '/supplier/analytics', label: 'Analytics',         icon: BarChart3 },
    ],
  },
  {
    title: 'Sistema',
    items: [
      { href: '/supplier/keys',     label: 'Chiavi di accesso', icon: KeyRound },
      { href: '/supplier/settings', label: 'Impostazioni',      icon: Settings },
    ],
  },
];

export const SUPPLIER_BOTTOM: NavItem[] = [
  { href: '/supplier',           label: 'Home',     icon: Home },
  { href: '/supplier/orders',    label: 'Ordini',   icon: Inbox },
  { href: '/supplier/catalog',   label: 'Catalogo', icon: Package },
  { href: '/supplier/analytics', label: 'Analytics', icon: BarChart3 },
];

/** Solo la vista di /activity dipende dalla query. Un link a una proposta rimane
 * nella coda e un valore sconosciuto o ripetuto apre gli avvisi come nella pagina. */
export function navigationPath(pathname: string, search: Pick<URLSearchParams, 'getAll'>): string {
  if (pathname !== CUSTOMER_NOTICES.href) return pathname;
  const views = search.getAll('coda');
  if (views.length === 1 && views[0] === 'oggi') return CUSTOMER_DECISIONS.href;
  if (views.length === 1 && views[0] === 'operazioni') return orderDocuments.href;
  return CUSTOMER_NOTICES.href;
}

/** Longest-prefix active match (shared by every nav surface). */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === '/supplier') return pathname === href; // home: exact match only
  // Lo storico delle vendite, gli scontrini e la cassa (/sales/…) si leggono in Analytics.
  if (href === '/analytics' && (pathname === '/sales' || pathname.startsWith('/sales/'))) return true;
  // Ordini d'acquisto, ricevimenti e documenti sono viste dell'area Magazzino.
  if (href === '/inventory' && WAREHOUSE_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))) return true;
  // Prenotazioni e ritiri (/customers) si raggiungono dal Banco.
  if (href === '/banco' && (pathname === '/customers' || pathname.startsWith('/customers/'))) return true;
  return pathname === href || pathname.startsWith(href + '/');
}

/** Voce nav attiva più specifica per il pathname corrente. */
export function activeNavItem(pathname: string, sections: NavSection[]): NavItem | null {
  const all = sections.flatMap((s) => s.items);
  return (
    all
      .filter((i) => isActivePath(pathname, i.href))
      .sort((a, b) => b.href.length - a.href.length)[0] ?? null
  );
}

/** Sezione di appartenenza di una voce (per il breadcrumb). */
export function sectionOf(item: NavItem, sections: NavSection[]): string | null {
  return sections.find((s) => s.items.includes(item))?.title ?? null;
}
