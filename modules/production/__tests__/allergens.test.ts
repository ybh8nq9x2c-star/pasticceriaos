import { describe, expect, it } from 'vitest';
import { ALLERGENS, allergenSummary, declarationSchema, printAllowed, recipeReviewSchema, type LotLabel } from '../allergens';

const id = '917d37d0-fec2-4c64-bc6c-3f650e6432fc';
const revision = '92326172-9b25-4b13-9740-356725bcfde2';
const recipe = { kind: 'recipe', id, name: 'Cornetto', revision, traces: ['hazelnut', 'milk'] };
const declaration = {
  kind: 'ingredient', id, name: 'Burro', composition: 'Panna di latte', source: 'Caseificio, scheda 4',
  contains: ['milk'], traces: ['almond'], revision,
};
const form = { ...declaration, revision: 'new:' + '0'.repeat(32), reviewed: 'on' };
const today = '2026-12-13';
const label: LotLabel = {
  id, kind: 'finished', recipeId: id, name: 'Cornetto', lot: 'L-7', producedOn: today, expiresOn: today,
  ...allergenSummary([recipe, declaration]),
};

describe('Schede allergeni del laboratorio', () => {
  it('distingue cereali e frutta a guscio per specie, comprese le arachidi in un gruppo separato', () => {
    expect(new Set(ALLERGENS.map(a => a.code)).size).toBe(ALLERGENS.length);
    expect(ALLERGENS.filter(a => a.group === 'Frutta a guscio')).toHaveLength(8);
    expect(ALLERGENS.find(a => a.code === 'peanut')?.group).not.toBe('Frutta a guscio');
    const result = allergenSummary([recipe, { ...declaration, contains: ['wheat', 'rye', 'hazelnut', 'sesame'] }]);
    expect(result.contains).toEqual(['Grano (frumento)', 'Segale', 'Nocciole', 'Sesamo']);
  });
  it('richiede fonte, composizione e conferma anche se la scheda non riporta allergeni', () => {
    const empty = { ...form, contains: [], traces: [] };
    expect(declarationSchema.safeParse(empty).success).toBe(true);
    for (const change of [{ reviewed: undefined }, { source: '   ' }, { composition: '' }, { traces: undefined }]) {
      expect(declarationSchema.safeParse({ ...empty, ...change }).success).toBe(false);
    }
  });
  it('esclude valori sconosciuti, doppioni e selezioni contraddittorie', () => {
    for (const traces of [['milk'], ['almond', 'almond'], ['latte'], ['']]) {
      expect(declarationSchema.safeParse({ ...form, traces }).success).toBe(false);
    }
  });
  it('richiede giorni espliciti, accetta zero e rifiuta durate fuori intervallo', () => {
    expect(recipeReviewSchema.parse({ ...form, expiryDays: '0' }).expiryDays).toBe(0);
    for (const expiryDays of ['', ' ', '-1', '1.5', '3651', undefined]) {
      expect(recipeReviewSchema.safeParse({ ...form, expiryDays }).success).toBe(false);
    }
  });
  it('unisce tracce di lavorazione e di fornitura, dando precedenza alla presenza', () => {
    expect(label.contains).toEqual(['Latte']);
    expect(label.traces).toEqual(['Mandorle', 'Nocciole']);
    expect(label.ingredients[0].traces).toEqual(['Mandorle']);
  });
  it('non ripete la stessa scheda se compare in più basi, ma distingue le revisioni', () => {
    const other = { ...declaration, revision: id, traces: ['egg'] };
    const summary = allergenSummary([recipe, declaration, declaration, other]);
    expect(summary.ingredients).toHaveLength(2);
    expect(summary.traces).toContain('Uova');
  });
  it('conserva i dati noti ma impedisce la stampa di una scheda parziale', () => {
    const partial = allergenSummary([recipe, declaration, { id, kind: 'ingredient', name: 'Cioccolato', issue: 'scheda da aggiornare' }]);
    expect(partial.contains).toContain('Latte');
    expect(partial.issues[0]).toContain('Cioccolato');
    expect(printAllowed({ ...label, ...partial }, today)).toBe(false);
  });
  it('nessuna stampa se mancano la verifica, la fonte, gli ingredienti o il lotto della base', () => {
    for (const rows of [[], [declaration], [recipe], [recipe, { ...declaration, source: null }],
      [recipe, declaration, { id, kind: 'issue', name: 'Crema', issue: 'lotto non documentato' }]]) {
      expect(printAllowed({ ...label, ...allergenSummary(rows) }, today)).toBe(false);
    }
    expect(() => allergenSummary([recipe, { ...declaration, contains: ['inatteso'] }])).toThrow();
  });
  it('la stampa si ferma dopo il giorno di scadenza, anche su pagina lasciata aperta', () => {
    expect(printAllowed(label, today)).toBe(true);
    expect(printAllowed(label, '2026-12-14')).toBe(false);
    expect(printAllowed(label, '2026-12-12')).toBe(false);
    expect(printAllowed({ ...label, expiresOn: null }, today)).toBe(false);
  });
});
