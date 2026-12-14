// Copertura delle ricette secondo le giacenze e domande consecutive: che cosa capisce l'interprete.
// Sono CONSULTAZIONI: nessun esito di questo file è una scrittura, una domanda con pulsanti o una scelta
// (che nel motore aprirebbero una proposta).
import { describe, expect, it } from 'vitest';
import { interpret, type Outcome, type PreviousTopic } from '../interpret';
import { CATALOG, TODAY } from './fixtures';

// «Pasta frolla» e «Torta ricotta»: nomi a una lettera da «basta» e «ricetta».
const catalog = {
  ...CATALOG,
  recipes: [...CATALOG.recipes, { id: 'r-frolla', name: 'Pasta frolla', basePortions: 10, piecesPerBatch: null }, { id: 'r-ricotta', name: 'Torta ricotta', basePortions: 8, piecesPerBatch: 8 }],
};
const run = (text: string, previous: PreviousTopic | null = null) => interpret(text, { today: TODAY, catalog, previous });
const COVERAGE = 'production.coverage';
const coverage = (payload: Record<string, unknown> = {}): Outcome => ({ type: 'read', draft: { actionId: COVERAGE, payload } });
const one = (recipeId: string, batches = 1, more: Record<string, unknown> = {}) => coverage({ items: [{ recipeId, batches, ...more }] });
const opensNothing = (out: Outcome[]) => out.every((o) => o.type === 'read' || o.type === 'unknown' || o.type === 'ignored' || o.type === 'forbidden');

describe('quali ricette posso fare con quello che ho', () => {
  it('il vincolo sui lotti scaduti riguarda il saldo utilizzabile, senza cambiare la ricetta', () => {
    expect(run('Mi basta il burro per 6 dosi di brioche senza usare i lotti scaduti?')).toEqual([
      coverage({ items: [{ recipeId: 'r-brioche', batches: 6 }], ingredientProductIds: ['i-burro'] }),
    ]);
    expect(run('Mi basta il burro per 6 dosi di brioche senza zucchero?').some(o => o.type === 'read')).toBe(false);
  });

  it('la frase esatta della schermata, da sola e dopo «Quanto farina ho?»', () => {
    expect(run('Quanto farina ho?')).toEqual([{ type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-farina'] } } }]);
    expect(run('Con gli ingredienti che ho che ricette posso fare?')).toEqual([coverage()]);
    // Il filo della domanda sulla farina non devia la seconda: è una domanda completa.
    expect(run('Con gli ingredienti che ho che ricette posso fare?', { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-farina'] } })).toEqual([coverage()]);
  });

  it.each([
    'Che cosa posso produrre oggi?',
    'cosa posso fare con quello che ho in magazzino',
    'che ricette potrei fare con le scorte?',
    'quali ricette riesco a fare oggi',
    'cosa riusciamo a sfornare con il magazzino di adesso?',
    'che ricette posso fare',
    'quali ricette sono fattibili con le scorte?',
    'con quello che abbiamo cosa possiamo preparare?',
    'che riccette posso fare con gli ingredienti che ho?',
  ])('«%s» → tutte le ricette attive', (text) => {
    expect(run(text)).toEqual([coverage()]);
  });

  it('le due domande nello stesso messaggio: due letture, nessuna proposta', () => {
    const out = run('Quanto farina ho? Con gli ingredienti che ho che ricette posso fare?');
    expect(out.map((o) => o.type === 'read' && o.draft.actionId)).toEqual(['inventory.stock', COVERAGE]);
  });

  it('«cosa posso fare?» resta la domanda su che cosa sa fare il canale', () => {
    expect(run('cosa posso fare?')).toEqual([{ type: 'unknown', said: 'cosa posso fare?' }]);
    expect(run('cosa posso fare oggi?')[0]).toMatchObject({ type: 'unknown' });
  });
});

describe('mi bastano gli ingredienti / che cosa mi manca per una ricetta', () => {
  it.each([
    'Mi bastano gli ingredienti per fare la crostata?',
    'Che cosa mi manca per fare la crostata?',
    'cosa mi manca per la crostata',
    'cosa serve per la crostata?',
    'posso fare la crostata?',
    'riesco a fare una crostata con quello che ho?',
    'ho abbastanza scorte per la crostata?',
    'non so se mi bastano gli ingredienti per la crostata',
    'potrei fare la crostata?',
  ])('«%s» → la crostata, una dose', (text) => {
    expect(run(text)).toEqual([one('r-crostata')]);
  });

  it('le dosi dette: infornate, dosi, pezzi (arrotondati all\'infornata intera)', () => {
    expect(run('posso fare 3 infornate di brioche?')).toEqual([one('r-brioche', 3)]);
    expect(run('riesco a fare 2 dosi di crostata?')).toEqual([one('r-crostata', 2)]);
    expect(run('posso fare 50 brioche?')).toEqual([one('r-brioche', 3, { pieces: 50, piecesPerBatch: 20 })]);
    expect(run('mi bastano gli ingredienti per 2 infornate di brioche e una crostata?')).toEqual([
      coverage({ items: [{ recipeId: 'r-brioche', batches: 2 }, { recipeId: 'r-crostata', batches: 1 }] }),
    ]);
  });

  it('l\'ingrediente nominato resta in evidenza: «ho abbastanza burro per le brioche?»', () => {
    expect(run('ho abbastanza burro per le brioche?')).toEqual([coverage({ items: [{ recipeId: 'r-brioche', batches: 1 }], ingredientProductIds: ['i-burro'] })]);
    expect(run('quanto burro serve per le brioche?')).toEqual([coverage({ items: [{ recipeId: 'r-brioche', batches: 1 }], ingredientProductIds: ['i-burro'] })]);
  });

  it('pezzi di una ricetta che non ha i pezzi per dose: chiede le dosi, in chiaro', () => {
    const [o] = run('posso fare 12 crostate?');
    expect(o).toMatchObject({ type: 'unknown', explained: true, topic: { actionId: COVERAGE } });
    expect((o as { said: string }).said).toMatch(/quante dosi/);
  });

  it('nome ambiguo: chiede quale ricetta in chiaro, senza pulsanti (nessuna proposta)', () => {
    const out = run('mi bastano gli ingredienti per i cornetti?');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'unknown', explained: true, topic: { actionId: COVERAGE, payload: {} } });
    expect((out[0] as { said: string }).said).toMatch(/quale ricetta intendi\?.*«Cornetti vuoti».*«Cornetti alla crema»/);
    // …e la risposta con il nome completo la completa.
    expect(run('cornetti alla crema', { actionId: COVERAGE, payload: {}, asked: true })).toEqual([one('r-cornetti-crema')]);
  });

  it('senza dire la ricetta: chiede quale; per un piano o un giorno è il fabbisogno del piano', () => {
    expect(run('mi bastano gli ingredienti?')[0]).toMatchObject({ type: 'unknown', explained: true, topic: { actionId: COVERAGE } });
    expect(run('mi bastano gli ingredienti per il piano di domani?')).toEqual([{ type: 'read', draft: { actionId: 'production.requirements', payload: { date: '2026-12-03' } } }]);
    expect(run('Che cosa manca per il piano di domani?')).toEqual([{ type: 'read', draft: { actionId: 'production.requirements', payload: { date: '2026-12-03' } } }]);
    expect(run('cosa mi serve per domani?')).toEqual([{ type: 'read', draft: { actionId: 'production.requirements', payload: { date: '2026-12-03' } } }]);
  });

  it('i nomi vicini a «basta» e «ricetta» non confondono il correttore', () => {
    expect(run('che cosa mi manca per la pasta frolla?')).toEqual([one('r-frolla')]);
    expect(run('mi bastano gli ingredienti per la torta ricotta?')).toEqual([one('r-ricotta')]);
    expect(run('che ricette posso fare con le scorte?')).toEqual([coverage()]);
  });

  it('nessuna di queste domande apre una proposta', () => {
    for (const text of [
      'Con gli ingredienti che ho che ricette posso fare?', 'Mi bastano gli ingredienti per fare la crostata?', 'Che cosa mi manca per fare la crostata?',
      'posso fare 3 infornate di brioche?', 'posso fare 40 brioche?', 'mi bastano gli ingredienti per i cornetti?', 'mi bastano gli ingredienti?',
      'Che cosa posso produrre oggi?', 'ho abbastanza burro per le brioche?',
    ]) expect(opensNothing(run(text)), text).toBe(true);
  });
});

describe('ciò che NON è una domanda di copertura resta com\'era', () => {
  it('pianificare e dichiarare la produzione restano scritture da confermare', () => {
    expect(run('domani possiamo fare 40 brioche')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set' } });
    expect(run('domani 40 brioche e 2 infornate di cornetti vuoti')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set' } });
    expect(run('ho sfornato 24 cornetti vuoti')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.quick_produce' } });
    expect(run('3 infornate di brioche')[0]).toMatchObject({ type: 'choice' });
  });

  it('ordini, scorte basse e giacenze non cambiano strada', () => {
    expect(run('posso fare un ordine a Molino?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'orders.status' } });
    expect(run('cosa manca?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'inventory.low_stock' } });
    expect(run('ho abbastanza burro?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-burro'] } } });
  });

  it('«bastano le brioche?» parla dei pezzi, non degli ingredienti: non è una copertura', () => {
    for (const text of ['bastano 40 brioche per domani?', 'abbiamo abbastanza brioche al banco?']) {
      expect(run(text).some((o) => o.type === 'read' && o.draft.actionId === COVERAGE), text).toBe(false);
    }
  });

  it('il passato resta un racconto', () => {
    expect(run('ieri mi bastavano gli ingredienti per la crostata')[0]).toMatchObject({ type: 'ignored', reason: 'history' });
  });

  it('una richiesta vietata nello stesso messaggio viene rifiutata, la consultazione risponde', () => {
    const a = run('Crea il fornitore Rossi e dimmi che ricette posso fare con le scorte');
    expect(a.map((o) => o.type)).toEqual(['forbidden', 'read']);
    expect(a[1]).toEqual(coverage());
    const b = run('cambia la soglia del burro e dimmi se mi bastano gli ingredienti per la crostata');
    expect(b[0]).toMatchObject({ type: 'forbidden', rule: 'settings' });
    expect(b[1]).toEqual(one('r-crostata'));
  });
});

describe('domande consecutive', () => {
  const all: PreviousTopic = { actionId: COVERAGE, payload: {} };
  const crostata: PreviousTopic = { actionId: COVERAGE, payload: { items: [{ recipeId: 'r-crostata', batches: 1 }] } };

  it('«E per la crostata?» dopo l\'elenco delle ricette: il dettaglio della crostata', () => {
    expect(run('E per la crostata?', all)).toEqual([one('r-crostata')]);
    expect(run('e la brioche?', crostata)).toEqual([one('r-brioche')]);
    expect(run('invece per 2 infornate di brioche?', crostata)).toEqual([one('r-brioche', 2)]);
  });

  it('«e per 3 infornate?»: la stessa ricetta di prima, se era una sola', () => {
    expect(run('e per 3 infornate?', crostata)).toEqual([one('r-crostata', 3)]);
    // Prima erano tutte le ricette, o due: non si sa di quale si parla → si chiede.
    expect(run('e per 3 infornate?', all)[0]).toMatchObject({ type: 'unknown', explained: true });
    expect(run('e per 3 infornate?', { actionId: COVERAGE, payload: { items: [{ recipeId: 'r-crostata', batches: 1 }, { recipeId: 'r-brioche', batches: 1 }] } })[0]).toMatchObject({ type: 'unknown', explained: true });
  });

  it('una ricetta che non è più a catalogo non viene ripresa', () => {
    expect(run('e per 3 infornate?', { actionId: COVERAGE, payload: { items: [{ recipeId: 'r-di-un-altra-pasticceria', batches: 1 }] } })[0]).toMatchObject({ type: 'unknown', explained: true });
  });

  it('senza una consultazione recente si chiede di scriverla per intero, senza proposte', () => {
    for (const text of ['E per la crostata?', 'e per 3 infornate di brioche?', 'e domani?']) {
      const out = run(text);
      expect(out, text).toHaveLength(1);
      expect(out[0], text).toMatchObject({ type: 'unknown', explained: true });
      expect((out[0] as { said: string }).said, text).toMatch(/non ho una domanda recente/);
    }
  });

  it('nome ambiguo nella domanda successiva: chiede quale', () => {
    const [o] = run('E i cornetti?', all);
    expect(o).toMatchObject({ type: 'unknown', explained: true, topic: { actionId: COVERAGE } });
  });

  it('un nome da solo vale come risposta solo se il turno prima aveva chiesto', () => {
    expect(run('crostata', { ...all, asked: true })).toEqual([one('r-crostata')]);
    expect(run('crostata', all)).toEqual([{ type: 'unknown', said: 'crostata' }]);
  });

  it('gli altri fili: giacenza, costo, giorno del piano', () => {
    expect(run('e il burro', { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-farina'] } })).toEqual([{ type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-burro'] } } }]);
    expect(run('e la brioche?', { actionId: 'costs.recipe_change', payload: { recipeId: 'r-crostata' } })).toEqual([{ type: 'read', draft: { actionId: 'costs.recipe_change', payload: { recipeId: 'r-brioche' } } }]);
    expect(run('e domani?', { actionId: 'production.plan_view', payload: { date: TODAY } })).toEqual([{ type: 'read', draft: { actionId: 'production.plan_view', payload: { date: '2026-12-03' } } }]);
    expect(run('e dopodomani?', { actionId: 'production.requirements', payload: { date: TODAY } })).toEqual([{ type: 'read', draft: { actionId: 'production.requirements', payload: { date: '2026-12-04' } } }]);
  });

  it('«perché il costo di questa ricetta è salito?»: è la ricetta appena consultata, altrimenti si chiede', () => {
    expect(run('Perché il costo di questa ricetta è salito?', crostata)).toEqual([{ type: 'read', draft: { actionId: 'costs.recipe_change', payload: { recipeId: 'r-crostata' } } }]);
    const [alone] = run('Perché il costo di questa ricetta è salito?');
    expect(alone).toMatchObject({ type: 'unknown', explained: true, topic: { actionId: 'costs.recipe_change' } });
    expect(run('Perché il costo di questa ricetta è salito?', all)[0]).toMatchObject({ type: 'unknown', explained: true });
    expect(run('brioche', { actionId: 'costs.recipe_change', payload: {}, asked: true })).toEqual([{ type: 'read', draft: { actionId: 'costs.recipe_change', payload: { recipeId: 'r-brioche' } } }]);
  });

  it('il filo non trasforma mai un comando in una lettura, né una domanda in un comando', () => {
    expect(run('e ho sfornato 24 cornetti vuoti', all)[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.quick_produce' } });
    expect(run('e ordina 10 kg di burro', all)[0]).toMatchObject({ type: 'write', draft: { actionId: 'orders.draft_create' } });
    // Con il filo di una SCRITTURA (che il motore non memorizza mai) non succede nulla di diverso.
    expect(run('E per la crostata?', { actionId: 'production.plan_set', payload: {} })[0]).toMatchObject({ type: 'unknown', explained: true });
  });
});
