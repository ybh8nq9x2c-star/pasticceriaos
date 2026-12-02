import { describe, expect, it } from 'vitest';
import { listIt, ofIngredient } from '../italian';

describe('ofIngredient — preposizione articolata solo quando è certa', () => {
  it('declina le parole note e le desinenze non ambigue', () => {
    expect(ofIngredient('Burro')).toBe('del burro');
    expect(ofIngredient('Farina 00')).toBe('della farina 00');
    expect(ofIngredient('Zucchero')).toBe('dello zucchero');
    expect(ofIngredient('Olio di semi')).toBe('dell’olio di semi');
    expect(ofIngredient('Uova')).toBe('delle uova');
    expect(ofIngredient('Latte intero')).toBe('del latte intero');
    expect(ofIngredient('Albumi')).toBe('degli albumi');
    expect(ofIngredient('Tuorli')).toBe('dei tuorli');
    expect(ofIngredient('Acqua')).toBe('dell’acqua');
    expect(ofIngredient('Strutto')).toBe('dello strutto');
    expect(ofIngredient('Mandorle pelate')).toBe('delle mandorle pelate');
  });

  it('non indovina: sigle, marche, cifre e desinenze ambigue restano fra virgolette', () => {
    expect(ofIngredient('MIX 3 cereali')).toBe('di «MIX 3 cereali»');
    expect(ofIngredient('00 Caputo')).toBe('di «00 Caputo»');
    expect(ofIngredient('Glassage neutre')).toBe('di «Glassage neutre»');
    expect(ofIngredient('  Kirsch  ')).toBe('di «Kirsch»');
  });

  it('elenca con la congiunzione finale', () => {
    expect(listIt(['burro'])).toBe('burro');
    expect(listIt(['burro', 'uova'])).toBe('burro e uova');
    expect(listIt(['burro', 'panna', 'uova'])).toBe('burro, panna e uova');
  });
});
