import { expect, it } from 'vitest';
import { favoritesCookie, readFavorites } from '../favorites';

it('separa le preferite per utente e pasticceria', () => {
  const name = (userId: string, organizationId: string) => favoritesCookie({ userId, organizationId });
  expect(new Set([name('a','1'), name('b','1'), name('a','2')]).size).toBe(3);
});
it('ignora cookie non validi, duplicati o con più di quattro ricette', () => {
  const ids = Array.from({length:5}, (_, i) => `d768846a-68e1-4213-96ac-8632f613445${i}`);
  expect(readFavorites(ids.slice(0, 4).join(','))).toEqual(ids.slice(0, 4));
  for (const raw of [undefined, 'abc', ids.join(','), [ids[0], ids[0]].join(',')]) {
    expect(readFavorites(raw)).toEqual([]);
  }
});
