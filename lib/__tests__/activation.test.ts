import { describe, expect, it } from 'vitest';
import {
  activationTrackStorageKey,
  buildActivationTrack,
  buildActivationTracks,
  parseActivationTrack,
  shouldShowActivation,
  type ActivationCounts,
} from '../activation';

const empty: ActivationCounts = {
  ingredients: 0, ingredientsWithThreshold: 0, ingredientsWithPrice: 0,
  recipes: 0, costedRecipes: 0, firstIncompleteRecipeId: null, suppliers: 0,
  completedReceipts: 0, completedPlans: 0,
  posReady: false, posConfigured: false,
};

const task = (c: ActivationCounts, track: 'recipe' | 'delivery' | 'plan', key: string) =>
  buildActivationTrack(c, track).tasks.find((t) => t.key === key);

describe('checklist per traccia (V6)', () => {
  it('org vuota → 0% su ogni traccia e ogni passo spiega cosa sblocca', () => {
    const tracks = buildActivationTracks(empty);
    for (const v of Object.values(tracks)) {
      expect(v.pct).toBe(0);
      for (const t of v.tasks) expect(t.unlocks.length).toBeGreaterThan(10);
    }
  });

  it('prima ricetta: il traguardo è il costo per porzione calcolabile, non «ho le ricette»', () => {
    const withRecipes = buildActivationTrack({ ...empty, recipes: 10, ingredients: 30 }, 'recipe');
    expect(withRecipes.complete).toBe(false);
    expect(withRecipes.pct).toBe(50);
    expect(withRecipes.tasks.find((t) => t.goal)?.key).toBe('first-cost');

    const costed = buildActivationTrack({ ...empty, recipes: 1, costedRecipes: 1 }, 'recipe');
    expect(costed.complete).toBe(true);
  });

  it('i contatori valgono per la traccia scelta, non sono globali', () => {
    // Un ricevimento completato non fa avanzare la traccia «prima ricetta».
    const c = { ...empty, suppliers: 1, ingredients: 5, completedReceipts: 1 };
    expect(buildActivationTrack(c, 'delivery').complete).toBe(true);
    expect(buildActivationTrack(c, 'recipe').pct).toBe(0);
    expect(buildActivationTrack(c, 'plan').pct).toBe(0);
    // Un piano completato chiude solo la traccia «primo piano».
    const p = { ...empty, recipes: 1, completedPlans: 1 };
    expect(buildActivationTrack(p, 'plan').complete).toBe(true);
    expect(buildActivationTrack(p, 'delivery').complete).toBe(false);
  });

  it('«Completa il costo» porta alla prima ricetta con costo incompleto', () => {
    expect(task({ ...empty, recipes: 1, firstIncompleteRecipeId: 'r-1' }, 'recipe', 'first-cost')?.href)
      .toBe('/recipes/r-1/costo');
    expect(task({ ...empty, recipes: 1 }, 'recipe', 'first-cost')?.href).toBe('/recipes');
  });

  it('la cassa è facoltativa in ogni traccia: senza POS si arriva al 100%', () => {
    const c = {
      ...empty, recipes: 1, costedRecipes: 1, suppliers: 1, ingredients: 3,
      completedReceipts: 1, completedPlans: 1,
    };
    for (const v of Object.values(buildActivationTracks(c))) {
      expect(v.tasks.find((t) => t.key === 'pos')?.optional).toBe(true);
      expect(v.pct).toBe(100);
    }
  });

  it('le soglie sono facoltative nella traccia consegna e non contano senza ingredienti', () => {
    const t = task({ ...empty, ingredientsWithThreshold: 3 }, 'delivery', 'thresholds');
    expect(t?.optional).toBe(true);
    expect(t?.done).toBe(false);
  });

  it('ricette: scelta tra import del ricettario e prima ricetta', () => {
    const t = task(empty, 'recipe', 'recipes');
    expect(t?.choices?.map((c) => c.href)).toEqual(['/recipes/import', '/recipes/new']);
    expect(t?.unlocks).toMatch(/Importalo/);
  });
});

describe('visibilità e persistenza della scelta', () => {
  it('con traccia scelta: visibile finché quella traccia non è completa', () => {
    const tracks = buildActivationTracks({ ...empty, suppliers: 1, ingredients: 1, completedReceipts: 1 });
    expect(shouldShowActivation(tracks, 'delivery')).toBe(false);
    expect(shouldShowActivation(tracks, 'recipe')).toBe(true);
  });

  it('senza scelta: sparisce se una traccia qualunque è già completa (org già avviata)', () => {
    expect(shouldShowActivation(buildActivationTracks(empty), null)).toBe(true);
    expect(shouldShowActivation(buildActivationTracks({ ...empty, recipes: 1, completedPlans: 1 }), null)).toBe(false);
  });

  it('la scelta salvata si rilegge in modo difensivo', () => {
    expect(parseActivationTrack('recipe')).toBe('recipe');
    expect(parseActivationTrack('delivery')).toBe('delivery');
    expect(parseActivationTrack('cassa')).toBeNull();
    expect(parseActivationTrack(null)).toBeNull();
    expect(activationTrackStorageKey('org-1')).toBe('bakeryos:activation-track:v1:org-1');
  });
});

describe('P8 round 2: cassa non letta = passo «non verificabile», non «da fare»', () => {
  it('fonte della cassa giù: unknown, mai fatto', () => {
    const t = task({ ...empty, posKnown: false }, 'recipe', 'pos');
    expect(t).toMatchObject({ unknown: true, done: false, optional: true });
  });
  it('fonte letta (o non dichiarata): come prima', () => {
    expect(task({ ...empty, posKnown: true }, 'recipe', 'pos')?.unknown).toBe(false);
    expect(task(empty, 'recipe', 'pos')?.unknown).toBe(false);
    expect(task({ ...empty, posKnown: false, posConfigured: true }, 'recipe', 'pos')).toMatchObject({ done: true, unknown: false });
  });
});
