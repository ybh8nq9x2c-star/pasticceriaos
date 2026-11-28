import { describe, it, expect } from 'vitest';
import { parseDraftPayload } from '../schemas';

describe('bozze sul server: il payload è input non fidato', () => {
  it('piano: forma del form, campi in più rifiutati', () => {
    const ok = { planDate: '2026-11-29', notes: '', rows: [{ recipeId: 'r1', batchCount: '2', notes: '' }] };
    expect(parseDraftPayload('plan', ok)).toEqual(ok);
    expect(() => parseDraftPayload('plan', { ...ok, extra: 1 })).toThrow();
    expect(() => parseDraftPayload('plan', { planDate: '2026-11-29', notes: '', rows: 'x' })).toThrow();
  });
  it('limite di dimensione prima della RPC', () => {
    const big = { planDate: '2026-11-29', notes: 'x'.repeat(2000), rows: Array.from({ length: 200 }, () => ({ recipeId: 'r'.repeat(64), batchCount: '1', notes: 'n'.repeat(500) })) };
    expect(() => parseDraftPayload('plan', big)).toThrow(/troppo grande/);
  });
  it('import: forma esterna dell’albero di revisione', () => {
    expect(parseDraftPayload('recipe-import', { recipes: [{ name: 'Sacher', ingredients: [] }], partial: null })).toMatchObject({ recipes: [{ name: 'Sacher' }] });
    expect(() => parseDraftPayload('recipe-import', { recipes: [{ ingredients: [] }] })).toThrow();
  });
});
