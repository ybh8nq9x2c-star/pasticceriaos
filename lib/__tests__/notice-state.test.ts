import { describe, expect, it } from 'vitest';
import { noticeCounts, readStockKeys } from '../notice-state';

describe('Campanella del laboratorio', () => {
  const versions = Array.from({length: 23}, (_, i) => String(i));

  it('leggi tutto azzera i 23 avvisi e conserva gli ingredienti in Magazzino', () => {
    expect(noticeCounts(versions, new Set(), 0).total).toBe(23);
    const seen = readStockKeys(JSON.stringify(versions));
    expect(noticeCounts(versions, seen, 0).total).toBe(0);
    expect(versions).toHaveLength(23);
  });

  it('mostra solo le novità, anche se il numero di scorte critiche non cambia', () => {
    const seen = new Set(versions);
    expect(noticeCounts(['nuova', ...versions.slice(1)], seen, 3)).toEqual({
      total: 4, stock: 1, unread: 3, partial: false,
    });
    expect(noticeCounts(versions.slice(2), seen, 0).total).toBe(0);
  });

  it('non confonde una fonte mancante con tutto letto', () => {
    expect(noticeCounts(null, new Set(), 5)).toMatchObject({total: 5, partial: true, stock: null});
    expect(noticeCounts([], new Set(), null)).toMatchObject({partial: true, unread: null});
  });

  it('non perde avvisi se il dispositivo non ha una memoria valida', () => {
    for (const raw of [null, '{}', 'errore', '["1",2]']) {
      expect(noticeCounts(versions, readStockKeys(raw), 0).stock).toBe(23);
    }
  });
});
