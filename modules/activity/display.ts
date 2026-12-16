// =============================================================================
// modules/activity/display.ts — logica PURA di presentazione del feed.
// =============================================================================

import type { ActivityItem, NightlyCheck } from './types';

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
  if (href.startsWith('/inventory/movements') || href.includes('pannello=movimenti')) return 'Vedi i movimenti';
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

export type NightlyTone = 'ok' | 'warn' | 'stale' | 'none';

/**
 * Frase per «ultimo controllo notturno» (ADR 005). Il silenzio notturno vale
 * «tutto ok» solo se il controllo è davvero girato di recente (≤ 36h).
 */
export function nightlyCheckText(
  check: NightlyCheck | null,
  now: Date,
): { tone: NightlyTone; text: string } {
  if (!check) return { tone: 'none', text: 'Controllo notturno del magazzino: nessuna esecuzione registrata.' };
  const ran = new Date(check.ranAt);
  const hours = (now.getTime() - ran.getTime()) / 3_600_000;
  const when = ran.toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (hours > 36) {
    return { tone: 'stale', text: `Controllo notturno non eseguito dal ${when}: i numeri non sono stati ricontrollati.` };
  }
  if (check.orgAnomalies > 0) {
    const n = check.orgAnomalies;
    return { tone: 'warn', text: `Ultimo controllo notturno (${when}): ${n} anomali${n === 1 ? 'a' : 'e'} — vedi l'avviso «Riconciliazione magazzino».` };
  }
  return { tone: 'ok', text: `Ultimo controllo notturno (${when}): nessuna anomalia.` };
}
