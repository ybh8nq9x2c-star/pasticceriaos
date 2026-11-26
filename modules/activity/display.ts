// =============================================================================
// modules/activity/display.ts — logica PURA di presentazione del feed.
// =============================================================================

import type { ActivityItem } from './types';

/**
 * Link profondo: un avviso scadenze che include lotti GIÀ scaduti porta alla
 * coda «Scaduto · verifica», non alla lista generica (UX-21 + UX-19).
 */
export function activityHref(item: Pick<ActivityItem, 'href' | 'title'>): string | null {
  if (!item.href) return null;
  if (item.href === '/inventory/batches' && /già scadut/.test(item.title)) {
    return '/inventory/batches#scaduti';
  }
  return item.href;
}

/** Etichetta del comando secondo la destinazione (mai un generico «Apri»). */
export function activityCta(href: string | null): string | null {
  if (!href) return null;
  if (href.startsWith('/orders/')) return 'Apri l\'ordine';
  if (href.startsWith('/documents/')) return 'Apri il documento';
  if (href.startsWith('/inventory/batches#scaduti')) return 'Verifica i lotti scaduti';
  if (href.startsWith('/inventory/batches')) return 'Vedi i lotti';
  if (href.startsWith('/inventory/movements')) return 'Vedi i movimenti';
  return 'Apri';
}

/** Raggruppa per giorno locale (oggi / ieri / data), mantenendo l'ordine. */
export function groupByDay(
  items: ActivityItem[],
  now: Date,
): { label: string; items: ActivityItem[] }[] {
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = dayKey(now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = dayKey(y);
  const groups: { key: string; label: string; items: ActivityItem[] }[] = [];
  for (const it of items) {
    const d = new Date(it.createdAt);
    const k = dayKey(d);
    let g = groups.find((x) => x.key === k);
    if (!g) {
      const label =
        k === today ? 'Oggi'
        : k === yesterday ? 'Ieri'
        : d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
      g = { key: k, label, items: [] };
      groups.push(g);
    }
    g.items.push(it);
  }
  return groups.map(({ label, items: groupItems }) => ({ label, items: groupItems }));
}
