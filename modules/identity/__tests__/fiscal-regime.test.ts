import { describe, it, expect } from 'vitest';
import {
  allowedVatRegimes,
  effectiveVatRegime,
  fiscalPolicy,
  isVatRegimeAllowed,
  marginVatNote,
  normalizeVatRegime,
  sellPriceHint,
  vatRegimeConflict,
} from '../fiscal-regime';
import { LEGAL_FORMS } from '../vat';

describe('normalizeVatRegime', () => {
  it('accetta solo i regimi noti', () => {
    expect(normalizeVatRegime('ordinario')).toBe('ordinario');
    expect(normalizeVatRegime('forfettario')).toBe('forfettario');
    expect(normalizeVatRegime('minimi')).toBeNull();
    expect(normalizeVatRegime('')).toBeNull();
    expect(normalizeVatRegime(null)).toBeNull();
  });
});

describe('regime e forma giuridica', () => {
  it('le società hanno solo l’ordinario', () => {
    for (const form of ['srl', 'srls', 'spa', 'sas', 'snc', 'sapa', 'cooperativa'] as const) {
      expect(allowedVatRegimes(form)).toEqual(['ordinario']);
      expect(isVatRegimeAllowed('forfettario', form)).toBe(false);
      expect(vatRegimeConflict('forfettario', form)).toMatch(/persone fisiche/);
    }
  });
  it('ditta individuale, «altro» e forma non indicata ammettono entrambi', () => {
    for (const form of ['ditta_individuale', 'altro', null] as const) {
      expect(allowedVatRegimes(form)).toEqual(['ordinario', 'forfettario']);
      expect(vatRegimeConflict('forfettario', form)).toBeNull();
    }
  });
  it('nessun regime è sempre ammesso, per ogni forma', () => {
    for (const form of LEGAL_FORMS) expect(isVatRegimeAllowed(null, form)).toBe(true);
  });
  it('una società senza regime indicato vale come ordinario; una ditta no', () => {
    expect(effectiveVatRegime(null, 'srl')).toBe('ordinario');
    expect(effectiveVatRegime(null, 'ditta_individuale')).toBeNull();
    expect(effectiveVatRegime(null, null)).toBeNull();
    expect(effectiveVatRegime('forfettario', 'ditta_individuale')).toBe('forfettario');
  });
});

describe('fiscalPolicy', () => {
  it('ordinario: vendite con IVA, IVA acquisti detraibile, prezzo in vetrina scorporato', () => {
    const p = fiscalPolicy('ordinario', 'srl');
    expect(p).toMatchObject({ regime: 'ordinario', configured: true, salesCarryVat: true, purchaseVatDeductible: true, sellPriceBasis: 'shelf' });
    expect(sellPriceHint(p)).toBe('prezzo in vetrina, IVA inclusa');
    expect(marginVatNote(p)).toMatch(/senza IVA/);
  });
  it('forfettario: vendite senza IVA, IVA acquisti come costo, prezzo in vetrina', () => {
    const p = fiscalPolicy('forfettario', 'ditta_individuale');
    expect(p).toMatchObject({ regime: 'forfettario', configured: true, salesCarryVat: false, purchaseVatDeductible: false, sellPriceBasis: 'shelf' });
    expect(sellPriceHint(p)).toBe('prezzo in vetrina');
    expect(marginVatNote(p)).toMatch(/Forfettario/);
  });
  it('non indicato: si comporta come oggi (netto) e lo dichiara', () => {
    const p = fiscalPolicy(null, null);
    expect(p).toMatchObject({ regime: null, configured: false, salesCarryVat: true, purchaseVatDeductible: true, sellPriceBasis: 'shelf' });
    expect(p.summary).toMatch(/non indicato/);
    expect(sellPriceHint(p)).toBe('prezzo in vetrina');
    expect(marginVatNote(p)).toMatch(/Impostazioni/);
  });
  it('società senza regime: ordinario già configurato', () => {
    expect(fiscalPolicy(null, 'snc')).toMatchObject({ regime: 'ordinario', configured: true });
  });
});

describe('schemi: il regime si controlla anche lato server', () => {
  it('rifiuta una società in forfettario, in registrazione e nelle impostazioni', async () => {
    const { onboardingSchema, fiscalProfileSchema } = await import('../schemas');
    const base = { orgName: 'Pasticceria Prova', accountType: 'customer' as const };
    const bad = onboardingSchema.safeParse({ ...base, legalForm: 'srl', vatRegime: 'forfettario' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]).toMatchObject({ path: ['vatRegime'] });
    expect(fiscalProfileSchema.safeParse({ legalForm: 'snc', vatRegime: 'forfettario' }).success).toBe(false);
  });
  it('accetta le combinazioni ammesse e il regime assente', async () => {
    const { onboardingSchema, fiscalProfileSchema } = await import('../schemas');
    const base = { orgName: 'Pasticceria Prova', accountType: 'customer' as const };
    expect(onboardingSchema.safeParse({ ...base, legalForm: 'ditta_individuale', vatRegime: 'forfettario' }).success).toBe(true);
    expect(onboardingSchema.safeParse({ ...base, legalForm: 'srl', vatRegime: 'ordinario' }).success).toBe(true);
    expect(onboardingSchema.safeParse(base).success).toBe(true);
    expect(fiscalProfileSchema.safeParse({ vatRegime: 'minimi' }).success).toBe(false);
  });
});
