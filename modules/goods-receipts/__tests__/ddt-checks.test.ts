import { describe, expect, it } from 'vitest';
import { intakeSchema, isExpired, packChoiceSchema, suggestedPack } from '../ddt-checks';
import { documentQuantity } from '../ddt-practice';

describe('Controlli sul DDT', () => {
  it.each(['PZ.2000', '2000pz', 'PZ 2.000', '2.000 pezzi', 'pcs. 2000'])(
    'propone di scegliere il formato per %s e richiede una decisione esplicita', description => {
      expect(suggestedPack(description, 'n.', 2)).toBe(2000);
      const row = { quantity: 2, unit: 'pz' as const, unitSaid: null, description };
      expect(documentQuantity(row, 'pz', null)).toBeNull();
      expect(documentQuantity(row, 'pz', 1)).toBe(2);
      expect(documentQuantity(row, 'pz', 2000)).toBe(4000);
    },
  );

  it.each(['CACAO 22/24', 'PZ.2,5', '12,5 PZ', 'PZ250A', 'ABC123PZ', 'PIROTTINI N.5', '100 pz + 200 pz', 'SCATOLE 6x10pz'])(
    'lascia invariata la quantità per %s', description => expect(suggestedPack(description, 'pz', 1)).toBeNull(),
  );

  it('non moltiplica pesi, quantità già espresse in pezzi o formati fuori scala', () => {
    expect(suggestedPack('PZ.2000', 'kg', 1)).toBeNull();
    expect(suggestedPack('PZ.2000', 'pz', 2000)).toBeNull();
    expect(suggestedPack('PZ.2000', 'pz', 800)).toBeNull();
    expect(packChoiceSchema.safeParse({ position: 1, size: 2.5, remember: true }).success).toBe(false);
  });

  it('segnala solo le scadenze anteriori alla data civile del laboratorio', () => {
    expect(isExpired('2026-03-29', '2026-03-29')).toBe(false);
    expect(isExpired(null, '2026-03-29')).toBe(false);
    expect(isExpired('2026-03-28', '2026-03-29')).toBe(true);
  });

  it('accetta lo zero dichiarato. Respinge quantità negative, frazioni troppo precise, righe doppie o un conteggio con un arrivo', () => {
    const row = { position: 1, quantity: 0 };
    const valid = { mode: 'initial', remaining: [row] };
    expect(intakeSchema.safeParse(valid).success).toBe(true);
    for (const invalid of [{ ...valid, mode: 'arrival' }, { ...valid, remaining: [row, row] },
      ...[-1, 0.00001, Infinity, NaN].map(quantity => ({ ...valid, remaining: [{ ...row, quantity }] }))]) {
      expect(intakeSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
