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
  ShoppingCart,
  FileText,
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
  Receipt,
  Activity,
  Store,
  Factory,
  History,
} from 'lucide-react';

export type NavItem = { href: string; label: string; icon: LucideIcon };
export type NavSection = { title: string; items: NavItem[]; collapsible?: boolean };

// ── Customer workspace (route group `(main)`) ────────────────────────────────
const customerSetup = { href: '/recipes', label: 'Setup', icon: BookOpen };
const customerSettings = { href: '/settings', label: 'Impostazioni', icon: Settings };
const customerHelp = { href: '/help', label: 'Guida', icon: LifeBuoy };

export const CUSTOMER_NAV: NavSection[] = [
  {
    title: 'Console',
    items: [
      { href: '/dashboard', label: 'Come va', icon: Home },
      { href: '/activity', label: 'Da confermare', icon: Activity },
      { href: '/banco', label: 'Banco', icon: Store },
      customerSetup,
      customerSettings,
    ],
  },
];

const customerOperations: NavSection = {
  title: 'Operativo',
  collapsible: true,
  items: [
    { href: '/production', label: 'Produzione', icon: ChefHat },
    { href: '/production/quick', label: 'Scarica per ricetta', icon: Factory },
    { href: '/sales', label: 'Vendite', icon: Receipt },
    { href: '/orders', label: 'Ordini', icon: ShoppingCart },
    { href: '/receipts', label: 'Ricevimenti', icon: PackageCheck },
    { href: '/documents', label: 'Documenti', icon: FileText },
    { href: '/inventory', label: 'Magazzino', icon: Warehouse },
    { href: '/inventory/movements', label: 'Movimenti', icon: History },
    { href: '/ingredients', label: 'Ingredienti', icon: Wheat },
    { href: '/suppliers', label: 'Fornitori', icon: Truck },
    { href: '/analytics', label: 'Analytics', icon: BarChart3 },
    { href: '/activity', label: 'Attività', icon: Activity },
  ],
};

export const CUSTOMER_SERVICE_NAV: NavSection[] = [
  { title: 'Servizio', items: [customerHelp] },
  customerOperations,
];

export const CUSTOMER_MOBILE_MENU: NavSection[] = [
  {
    title: 'Servizio',
    items: [customerHelp, customerSetup, customerSettings],
  },
  customerOperations,
];

// In caso di URL condiviso (Attività), il percorso usa la voce della console.
export const CUSTOMER_CONTEXT_NAV = [...CUSTOMER_NAV, ...CUSTOMER_SERVICE_NAV];

// Destinazioni primarie bottom nav mobile (la quinta è il drawer "Altro").
// V7 (tavola Oggi telefono): Oggi · Laboratorio (coda ricevimenti) · Banco ·
// Magazzino. Produzione e Ordini restano nel drawer e in Oggi per contesto.
export const CUSTOMER_BOTTOM: NavItem[] = [
  { href: '/dashboard',  label: 'Oggi',        icon: Home },
  { href: '/receipts',   label: 'Laboratorio', icon: PackageCheck },
  { href: '/banco',      label: 'Banco',       icon: Store },
  { href: '/inventory',  label: 'Magazzino',   icon: Warehouse },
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

/** Longest-prefix active match (shared by every nav surface). */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === '/supplier') return pathname === href; // home: exact match only
  // Area commerciale unica: /customers (ordini cliente) vive DENTRO "Vendite"
  // (tab dell'hub /sales), quindi tiene accesa la stessa voce di menu.
  if (href === '/sales' && (pathname === '/customers' || pathname.startsWith('/customers/'))) {
    return true;
  }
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
