import { describe, it, expect } from 'vitest';
import { discardWorkDraftSchema, parseDraftPayload, saveWorkDraftSchema } from '../schemas';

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

describe('P3 round 2: ordine della bozza obbligatorio all\'ingresso (081)', () => {
  const w = '11111111-1111-4111-8111-111111111111';
  it('salvataggio: scrittore uuid e sequenza intera ≥ 0', () => {
    expect(saveWorkDraftSchema.parse({ kind: 'plan', payload: {}, writerId: w, seq: 3 })).toMatchObject({ writerId: w, seq: 3 });
    expect(() => saveWorkDraftSchema.parse({ kind: 'plan', payload: {} })).toThrow();
    expect(() => saveWorkDraftSchema.parse({ kind: 'plan', payload: {}, writerId: 'x', seq: 1 })).toThrow();
    expect(() => saveWorkDraftSchema.parse({ kind: 'plan', payload: {}, writerId: w, seq: 1.5 })).toThrow();
    expect(() => saveWorkDraftSchema.parse({ kind: 'plan', payload: {}, writerId: w, seq: -1 })).toThrow();
  });
  it('scarto: stessi vincoli, NaN rifiutato', () => {
    expect(discardWorkDraftSchema.parse({ kind: 'recipe-import', writerId: w, seq: 0 })).toBeTruthy();
    expect(() => discardWorkDraftSchema.parse({ kind: 'plan', writerId: w, seq: Number.NaN })).toThrow();
    expect(() => discardWorkDraftSchema.parse({ kind: 'plan', writerId: null, seq: 1 })).toThrow();
  });
});
