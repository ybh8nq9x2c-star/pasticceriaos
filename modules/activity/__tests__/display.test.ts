import { describe, it, expect } from 'vitest';
import { activityHref, activityCta, groupByDay, nightlyCheckText } from '../display';
import type { ActivityItem } from '../types';

const item = (over: Partial<ActivityItem>): ActivityItem => ({
  id: 'x', kind: 'info', title: 't', message: null, href: null, read: false,
  createdAt: '2026-11-26T08:00:00', ...over,
});

describe('activity display (U1.7)', () => {
  it('avviso con lotti già scaduti → coda «Scaduto · verifica»', () => {
    expect(activityHref({ href: '/inventory/batches', title: 'Scadenze ingredienti: 2 già scaduti · 1 entro 3 giorni' }))
      .toBe('/inventory/batches#scaduti');
    expect(activityHref({ href: '/inventory/batches', title: 'Scadenze ingredienti: 1 entro 3 giorni' }))
      .toBe('/inventory/batches');
    expect(activityHref({ href: null, title: 'x' })).toBeNull();
  });

  it('CTA qualificata per destinazione', () => {
    expect(activityCta('/orders/abc')).toBe("Apri l'ordine");
    expect(activityCta('/documents/abc')).toBe('Apri il documento');
    expect(activityCta('/inventory/batches#scaduti')).toBe('Verifica i lotti scaduti');
    expect(activityCta(null)).toBeNull();
  });

  it('raggruppa per giorno: Oggi / Ieri / data', () => {
    const now = new Date('2026-11-26T12:00:00');
    const groups = groupByDay([
      item({ id: 'a', createdAt: '2026-11-26T09:00:00' }),
      item({ id: 'b', createdAt: '2026-11-25T18:00:00' }),
      item({ id: 'c', createdAt: '2026-11-20T10:00:00' }),
    ], now);
    expect(groups.map((g) => g.label.slice(0, 4))).toEqual(['Oggi', 'Ieri', groups[2].label.slice(0, 4)]);
    expect(groups[2].items[0].id).toBe('c');
  });
});

describe('nightlyCheckText (ADR 005)', () => {
  const now = new Date('2026-11-26T08:00:00Z');
  it('mai eseguito / recente ok / anomalie / vecchio', () => {
    expect(nightlyCheckText(null, now).tone).toBe('none');
    expect(nightlyCheckText({ ranAt: '2026-11-26T02:30:00Z', orgAnomalies: 0 }, now).tone).toBe('ok');
    const w = nightlyCheckText({ ranAt: '2026-11-26T02:30:00Z', orgAnomalies: 2 }, now);
    expect(w.tone).toBe('warn');
    expect(w.text).toContain('2 anomalie');
    expect(nightlyCheckText({ ranAt: '2026-11-24T02:30:00Z', orgAnomalies: 0 }, now).tone).toBe('stale');
  });
});
