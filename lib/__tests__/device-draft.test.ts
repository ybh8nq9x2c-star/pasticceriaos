// =============================================================================
// V5 — bozza su questo dispositivo: serializzazione, lettura difensiva,
// scadenza, chiave di richiesta stabile, validatori per tipo.
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  draftStorageKey,
  legacyDraftStorageKey,
  parseDraftStorageKey,
  isCartDraft,
  isImportDraft,
  isMeaningfulCart,
  isMeaningfulPlan,
  isMeaningfulSale,
  isPlanDraft,
  isSaleDraft,
  newRequestKey,
  parseDraft,
  serializeDraft,
  DRAFT_MAX_AGE_MS,
  type SaleDraftData,
} from '../device-draft';

const NOW = new Date('2026-11-26T09:00:00Z');
const sale: SaleDraftData = {
  externalSaleId: 'SC-1',
  soldAt: '',
  notes: '',
  lines: [{ externalProductRef: 'Cornetto', recipeId: '', quantity: '3', unitPrice: '1,20' }],
};

describe('device-draft', () => {
  it('chiave per tipo, organizzazione, utente e contesto (P3: v2 con utente)', () => {
    expect(draftStorageKey('sale', 'org1', 'u1')).toBe('bakeryos:draft:v2:sale:org1:u1');
    expect(draftStorageKey('cart', 'org1', 'u1', 'conn9')).toBe('bakeryos:draft:v2:cart:org1:u1:conn9');
    // due utenti sullo stesso dispositivo non condividono la bozza
    expect(draftStorageKey('sale', 'org1', 'u1')).not.toBe(draftStorageKey('sale', 'org1', 'u2'));
    // la chiave V5 resta leggibile come legacy
    expect(legacyDraftStorageKey('cart', 'org1', 'conn9')).toBe('bakeryos:draft:v1:cart:org1:conn9');
  });

  it('riconosce chiavi v2 e v1 (legacy, senza utente)', () => {
    expect(parseDraftStorageKey('bakeryos:draft:v2:cart:org1:u1:conn9')).toEqual({ version: 2, kind: 'cart', orgId: 'org1', userId: 'u1', scope: 'conn9' });
    expect(parseDraftStorageKey('bakeryos:draft:v1:sale:org1')).toEqual({ version: 1, kind: 'sale', orgId: 'org1', userId: null, scope: null });
    expect(parseDraftStorageKey('bakeryos:activation-track:v1:org1')).toBeNull();
  });

  it('andata e ritorno con riga aperta e chiave di richiesta', () => {
    const raw = serializeDraft('sale', sale, { openRow: 'riga 1 · Cornetto', requestKey: 'k-1', now: NOW });
    const d = parseDraft(raw, 'sale', isSaleDraft, NOW)!;
    expect(d.data).toEqual(sale);
    expect(d.openRow).toBe('riga 1 · Cornetto');
    expect(d.requestKey).toBe('k-1');
    expect(d.savedAt).toBe(NOW.toISOString());
  });

  it('JSON rotto, tipo diverso, versione sconosciuta, dati invalidi → null', () => {
    expect(parseDraft('{', 'sale', isSaleDraft, NOW)).toBeNull();
    expect(parseDraft(null, 'sale', isSaleDraft, NOW)).toBeNull();
    const raw = serializeDraft('sale', sale, { now: NOW });
    expect(parseDraft(raw, 'plan', isPlanDraft, NOW)).toBeNull();
    expect(parseDraft(raw.replace('"v":1', '"v":2'), 'sale', isSaleDraft, NOW)).toBeNull();
    const bad = serializeDraft('sale', { ...sale, lines: [{ externalProductRef: 3 }] } as unknown as SaleDraftData, { now: NOW });
    expect(parseDraft(bad, 'sale', isSaleDraft, NOW)).toBeNull();
  });

  it('bozza più vecchia del limite → null', () => {
    const old = serializeDraft('sale', sale, { now: new Date(NOW.getTime() - DRAFT_MAX_AGE_MS - 1000) });
    expect(parseDraft(old, 'sale', isSaleDraft, NOW)).toBeNull();
  });

  it('validatori e «bozza vuota»', () => {
    expect(isPlanDraft({ planDate: '2026-11-27', notes: '', rows: [{ recipeId: 'r', batchCount: '2', notes: '' }] })).toBe(true);
    expect(isCartDraft({ qty: { a: '2' }, notes: '' })).toBe(true);
    expect(isCartDraft({ qty: ['2'], notes: '' })).toBe(false);
    expect(isImportDraft({ recipes: [{ name: 'Torta', ingredients: [] }] })).toBe(true);
    expect(isMeaningfulSale({ ...sale, lines: [{ externalProductRef: ' ', recipeId: '', quantity: '1', unitPrice: '' }] })).toBe(false);
    expect(isMeaningfulSale(sale)).toBe(true);
    expect(isMeaningfulCart({ qty: { a: '0', b: '' }, notes: '' })).toBe(false);
    expect(isMeaningfulCart({ qty: { a: '0,5' }, notes: '' })).toBe(true);
    expect(isMeaningfulPlan({ planDate: 'x', notes: '', rows: [{ recipeId: '', batchCount: '1', notes: '' }] })).toBe(false);
  });

  it('chiave di richiesta: UUID v4', () => {
    expect(newRequestKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newRequestKey()).not.toBe(newRequestKey());
  });
});
