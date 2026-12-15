import { describe, expect, it } from 'vitest';
import type { RecordedLine } from '@/modules/documents/reading-detail';
import { clarificationOnly, displayRow, documentAnswer, proposePackages, type Line } from '../document-format';

const row: Line = { description: 'Cacao', code: 'AA9', quantity: 2, unit: null, unitSaid: 'CFZ' };
const last: RecordedLine = { ...row, quantity: 3.2, unit: 'kg', conversion: { count: 2, perPack: 1.6, via: 'operator', remember: true } };

describe('Il formato appartiene al singolo articolo', () => {
  it('il formato già confermato resta una proposta, utilizzabile solo a parità di articolo e confezione', () => {
    expect(proposePackages([{ ...row, quantity: 3 }], [last])[0].line)
      .toMatchObject({ quantity: 4.8, conversion: { count: 3, via: 'history', remember: false } });
    for (const change of [{ code: 'AA8' }, { description: 'Cacao bianco' }, { unitSaid: 'BRT' },
      { uncertain: true }, { unit: 'kg' as const }, { check: { expected: 4 } }]) {
      expect(proposePackages([{ ...row, ...change }], [last])).toEqual([]);
    }
    expect(proposePackages([row], [last, last])).toEqual([]);
    expect(proposePackages([row], [{ ...last, conversion: { ...last.conversion!, remember: false } }])).toEqual([]);
    expect(proposePackages([row], [{ ...last, quantity: 5 }])).toEqual([]);
  });
  it('un’associazione incerta impedisce di proporre e ricordare anche un peso leggibile', () => {
    const unsure = { ...row, description: 'Ricotta KG.6', unitSaid: 'BRT', uncertain: true };
    expect(proposePackages([unsure], [])).toEqual([]);
    expect(documentAnswer(unsure, 0, 'un barattolo da 6 kg', true)?.conversion?.remember).toBe(false);
  });
  it('non arrotonda a zero nel riepilogo', () => {
    const small = documentAnswer({ ...row, quantity: 1 }, 0, '0,0004 kg', false);
    expect(displayRow(small!, 0)).toContain('1 CFZ → 0,0004 kg');
  });
  it.each(['riga 2: 6 kg', 'non registrare 3 kg', '2 kg o 8 kg', 'riga 1 cod 120', '-3 kg', '1.500 g', 'forse 8 kg', '3 kg?'])(
    '«%s» non risolve la quantità della riga 1', (text) => {
      expect(documentAnswer({ ...row, unit: 'kg', unitSaid: null, quantity: null }, 0, text, false)).toBeNull();
    });
  it('riconosce una misura e la distingue da un riferimento', () => {
    const line: Line = { ...row, unit: 'kg', unitSaid: null, quantity: null };
    expect(documentAnswer(line, 0, 'riga 1, 2,35 kg', false)).toMatchObject({ quantity: 2.35, unit: 'kg' });
    expect(documentAnswer(line, 0, 'due chili', false)?.quantity).toBe(2);
    expect(clarificationOnly('Parlo della ricotta di cui non capivi l’unità di misura', row)).toBe(true);
    expect(documentAnswer(row, 0, 'quello che non riuscivi a leggere è da 6 kg', false)?.quantity).toBe(12);
  });
});
