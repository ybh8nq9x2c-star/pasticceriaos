// =============================================================================
// nav-commercial.test.ts — navigazione dopo il Reduction System (ADR 015):
// nessuna voce «Vendite» né «Scarica per ricetta»; Analytics nella Console al
// posto di Setup; ricette e anagrafiche nel menu di servizio; i vecchi percorsi
// /sales/… accendono Analytics e /customers accende il Banco. R3: una sola
// voce «Magazzino» per scorte, ordini d'acquisto, ricevimenti e documenti.
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { producedHref } from '../production-links';
import {
  CUSTOMER_BOTTOM, CUSTOMER_CONTEXT_NAV, CUSTOMER_MOBILE_MENU, CUSTOMER_NAV, CUSTOMER_SERVICE_NAV,
  SUPPLIER_NAV, activeNavItem, isActivePath, navigationPath, sectionOf,
} from '@/components/layout/navConfig';

const allItems = CUSTOMER_CONTEXT_NAV.flatMap((s) => s.items);
const everySurface = [...CUSTOMER_CONTEXT_NAV, ...CUSTOMER_MOBILE_MENU].flatMap((s) => s.items).concat(CUSTOMER_BOTTOM);

describe('navigazione senza Vendite', () => {
  it('nessuna superficie (sidebar, menu di servizio, drawer mobile, barra in basso) ha Vendite, Scarica per ricetta o una voce /customers', () => {
    for (const item of everySurface) {
      expect(item.href, item.label).not.toBe('/sales');
      expect(item.href, item.label).not.toBe('/production/quick');
      expect(item.href, item.label).not.toBe('/customers');
      expect(item.label).not.toMatch(/^Vendite$|Scarica per ricetta/);
    }
  });

  it('la Console è: Oggi, Da confermare, Banco, Analytics, Impostazioni', () => {
    expect(CUSTOMER_NAV).toHaveLength(1);
    expect(CUSTOMER_NAV[0].title).toBe('Console');
    expect(CUSTOMER_NAV[0].items.map((i) => [i.label, i.href])).toEqual([
      ['Oggi', '/dashboard'], ['Da confermare', '/activity?coda=oggi'], ['Banco', '/banco'], ['Analytics', '/analytics'], ['Impostazioni', '/settings'],
    ]);
  });

  it('ricette e anagrafiche restano raggiungibili dal menu di servizio, su desktop e su telefono', () => {
    const desktop = CUSTOMER_SERVICE_NAV.find((s) => s.title === 'Servizio')!.items.map((i) => i.href);
    const mobile = CUSTOMER_MOBILE_MENU.find((s) => s.title === 'Servizio')!.items.map((i) => i.href);
    expect(desktop).toContain('/recipes');
    expect(mobile).toEqual(expect.arrayContaining(['/recipes', '/analytics', '/settings', '/help']));
    // Analytics ha UNA voce: non compare anche fra le operative.
    expect(allItems.filter((i) => i.href === '/analytics')).toHaveLength(1);
  });

  it('R3 · il menu operativo ha UNA voce Magazzino: ordini, ricevimenti, documenti e movimenti non sono voci a sé', () => {
    const operativo = CUSTOMER_SERVICE_NAV.find((s) => s.title === 'Operativo')!.items.map((i) => [i.label, i.href]);
    expect(operativo).toEqual([['Produzione', '/production'], ['Magazzino', '/inventory'], ['Ingredienti', '/ingredients'], ['Fornitori', '/suppliers']]);
    for (const item of everySurface) {
      expect(['/orders', '/receipts', '/documents', '/inventory/movements'], item.label).not.toContain(item.href);
    }
    // Stesso menu operativo nel drawer del telefono.
    expect(CUSTOMER_MOBILE_MENU.find((s) => s.title === 'Operativo')!.items.map((i) => i.href)).toEqual(['/production', '/inventory', '/ingredients', '/suppliers']);
  });

  it('R3 · ordini d\'acquisto, ricevimenti, documenti e movimenti accendono Magazzino (percorso: Operativo › Magazzino)', () => {
    for (const path of ['/inventory', '/inventory/movements', '/orders', '/orders/new', '/orders/0b0f3c1e-0000-4000-8000-000000000000', '/receipts', '/receipts/new', '/documents', '/documents/0b0f3c1e-0000-4000-8000-000000000000']) {
      const item = activeNavItem(path, CUSTOMER_CONTEXT_NAV);
      expect(item?.href, path).toBe('/inventory');
      expect(item && sectionOf(item, CUSTOMER_CONTEXT_NAV), path).toBe('Operativo');
    }
    // Gli ordini CLIENTE restano del Banco: non sono acquisti.
    expect(isActivePath('/customers', '/inventory')).toBe(false);
    // Un percorso che comincia allo stesso modo non è dell'area.
    expect(isActivePath('/orders-archive', '/inventory')).toBe(false);
  });

  it('R3 · barra in basso del telefono: Oggi, Produzione, Banco, Magazzino; su ogni pagina una sola voce accesa', () => {
    expect(CUSTOMER_BOTTOM.map((i) => [i.label, i.href])).toEqual([['Oggi', '/dashboard'], ['Produzione', '/production'], ['Banco', '/banco'], ['Magazzino', '/inventory']]);
    for (const path of ['/dashboard', '/production', '/banco', '/inventory', '/orders', '/receipts/new', '/documents', '/customers', '/analytics', '/recipes']) {
      expect(CUSTOMER_BOTTOM.filter((i) => isActivePath(path, i.href)).length, path).toBeLessThanOrEqual(1);
    }
    expect(CUSTOMER_BOTTOM.filter((i) => isActivePath('/receipts', i.href)).map((i) => i.href)).toEqual(['/inventory']);
  });

  it('«Da confermare» ha una sola voce (Console): non si ripete fra le operative', () => {
    expect(allItems.filter((i) => i.href === '/activity?coda=oggi')).toHaveLength(1);
  });

  it('i vecchi percorsi delle vendite accendono Analytics nella Console', () => {
    for (const path of ['/sales', '/sales/pos', '/sales/inbox', '/sales/0b0f3c1e-0000-4000-8000-000000000000', '/sales/new']) {
      const item = activeNavItem(path, CUSTOMER_CONTEXT_NAV);
      expect(item?.href, path).toBe('/analytics');
      expect(item && sectionOf(item, CUSTOMER_CONTEXT_NAV), path).toBe('Console');
    }
  });

  it('prenotazioni e ritiri (/customers) accendono il Banco, non gli acquisti', () => {
    expect(isActivePath('/customers', '/banco')).toBe(true);
    expect(activeNavItem('/customers/new', CUSTOMER_CONTEXT_NAV)?.href).toBe('/banco');
    expect(isActivePath('/customers', '/orders')).toBe(false);
  });

  it('/production/quick resta dentro Produzione', () => {
    expect(activeNavItem('/production/quick', CUSTOMER_CONTEXT_NAV)?.href).toBe('/production');
  });

  // R4 (ADR 015): «Scarica per ricetta» ritirato come ingresso autonomo.
  it('la produzione fatta si registra dentro Produzione: stesso indirizzo da ogni punto, ricetta conservata solo se è un id valido', () => {
    const id = '0b7a3c1e-2f4d-4a6b-8c9d-1e2f3a4b5c6d';
    expect(producedHref()).toBe('/production?registra=1#registra');
    expect(producedHref(null)).toBe('/production?registra=1#registra');
    expect(producedHref(id)).toBe(`/production?registra=1&recipe=${id}#registra`);
    // Un valore che non è un id non finisce nell'indirizzo.
    expect(producedHref('../settings')).toBe('/production?registra=1#registra');
    expect(producedHref('x" onload="y')).toBe('/production?registra=1#registra');
    expect(activeNavItem('/production', CUSTOMER_CONTEXT_NAV)?.href).toBe('/production');
  });

  it('nessuna pagina o componente collega più /production/quick: resta solo il rinvio', () => {
    const roots = ['app', 'components', 'lib', 'modules'];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { if (!['node_modules', '__tests__', '__integration__'].includes(entry.name)) walk(full); continue; }
        if (!/\.(?:ts|tsx)$/.test(entry.name)) continue;
        const text = readFileSync(full, 'utf8');
        if (/['"`]\/production\/quick/.test(text)) hits.push(full);
      }
    };
    for (const root of roots) walk(join(process.cwd(), root));
    expect(hits).toEqual([]);
    // Il vecchio indirizzo esiste ancora e fa una cosa sola: rinvia alla sezione di Produzione.
    const page = readFileSync(join(process.cwd(), 'app/(main)/production/quick/page.tsx'), 'utf8');
    expect(page).toMatch(/redirect\(producedHref\(recipe\)\)/);
    expect(page).not.toMatch(/QuickProduceForm/);
  });

  it('nessuna regressione sulle altre voci', () => {
    expect(activeNavItem('/production/plan', CUSTOMER_CONTEXT_NAV)?.href).toBe('/production');
    expect(activeNavItem('/ingredients/new', CUSTOMER_CONTEXT_NAV)?.href).toBe('/ingredients');
    expect(isActivePath('/orders', '/analytics')).toBe(false);
    expect(isActivePath('/analytics', '/analytics')).toBe(true);
  });

  it.each([
    ['coda=oggi', 'Da confermare', 'Console'],
    ['proposta=abc&coda=oggi&revisione=2', 'Da confermare', 'Console'],
    ['coda=operazioni', 'Ordini e documenti', 'Attività'],
    ['', 'Avvisi', 'Attività'],
    ['coda=altro', 'Avvisi', 'Attività'],
    ['coda=oggi&coda=operazioni', 'Avvisi', 'Attività'],
  ])('su /activity?%s titolo e selezione identificano soltanto %s', (query, label, section) => {
    const path = navigationPath('/activity', new URLSearchParams(query));
    const item = activeNavItem(path, CUSTOMER_CONTEXT_NAV);
    expect(item?.label).toBe(label);
    expect(item && sectionOf(item, CUSTOMER_CONTEXT_NAV)).toBe(section);
    expect(allItems.filter((i) => isActivePath(path, i.href))).toEqual([item]);
    expect(activeNavItem(path, CUSTOMER_NAV)?.label).toBe(section === 'Console' ? label : undefined);
    expect(activeNavItem(path, CUSTOMER_MOBILE_MENU)?.label).toBe(label === 'Avvisi' ? label : undefined);
    expect(activeNavItem(path, SUPPLIER_NAV)).toBeNull();
  });

  it('la query coda non cambia la navigazione di altre pagine e dello spazio fornitore', () => {
    const params = new URLSearchParams('coda=oggi');
    expect(navigationPath('/dashboard', params)).toBe('/dashboard');
    const path = navigationPath('/supplier/orders/123', params);
    expect(activeNavItem(path, SUPPLIER_NAV)?.href).toBe('/supplier/orders');
    expect(activeNavItem(path, CUSTOMER_CONTEXT_NAV)).toBeNull();
  });
});
