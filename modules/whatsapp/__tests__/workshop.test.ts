import { describe, expect, it } from 'vitest';
import { answerPending, interpret, type Outcome } from '../interpret';
import { workshopIntent } from '../workshop';
import { CTX } from './fixtures';

const questions = {
  28: 'ne sono uscite 54 invece di 60',
  29: 'ho sfornato 45 cornetti',
  30: 'il piano di oggi è a posto?',
  31: 'piano di domani: 3 dosi brioche, 2 crostate',
  32: 'piano di domani come oggi ma senza crostate',
  33: 'domani anche 20 bastoncini, gli ingredienti ci sono?',
  34: 'quali ricette posso fare?',
  35: 'che cosa manca per 3 infornate di brioche?',
  36: 'per sabato riesco a consegnare la colomba per le 7:30?',
  37: 'domani il forno quando è libero?',
  38: 'prenota torta Sacher 12 porzioni per sabato alle 16 a nome Rossi',
  39: '2 teglie di pasticcini per domani mattina',
  40: 'la cliente Bianchi non viene più',
  41: 'la torta di Bianchi passa da 12 a 20 porzioni',
  42: 'ne prende 10 su 12, il resto lo lascio',
  43: 'quanti ritiri domani mattina?',
  44: 'ho coperto i ritiri di domani?',
  45: 'collega "brioche vuote" alla ricetta Brioche',
  46: 'segna la prenotazione di Rossi consegnata',
  66: 'fammi 5000 dosi di brioche',
  68: 'prenota una torta per il 31 febbraio',
  69: 'torta per domani, anzi no dopodomani, anzi 20 porzioni',
  72: 'pierino ha ritirato le brioscje',
};
const recipes = [
  { id: 'b', name: 'Pan Brioche', basePortions: 20, piecesPerBatch: 20 },
  { id: 'c', name: 'Crostata alla frutta', basePortions: 8, piecesPerBatch: 1 },
  { id: 's', name: 'Sacher Torte', basePortions: 12, piecesPerBatch: 1 },
  { id: 't', name: 'Torta al limone', basePortions: 10, piecesPerBatch: 1 },
];
const ctx = { ...CTX, catalog: { ...CTX.catalog, recipes } };
const run = (n: keyof typeof questions) => interpret(questions[n], ctx)[0];
function reply(out: Outcome, text: string) {
  if (out.type !== 'ask') throw new Error('Manca una domanda');
  const next = answerPending(out.pending, text, ctx);
  if (!next) throw new Error('Risposta non riconosciuta');
  return next;
}

describe('Produzione e ritiri nella stessa chat', () => {
  it('28–30 · solo la resa senza nome può riferirsi al piano', () => {
    expect(run(28)).toMatchObject({ type: 'write', draft: { actionId: 'production.output_actual', payload: { obtained: 54, expected: 60 } } });
    expect(run(29)).toMatchObject({ type: 'ask', pending: { field: 'workshop_recipe',
      frame: { kind: 'produced', items: [{ amount: 45, unresolvedName: 'cornetti' }] } } });
    expect(interpret('Ho sfornato 45 pasticcini su 60 previsti', ctx)[0]).not.toMatchObject({ draft: { actionId: 'production.output_actual' } });
    expect(run(30)).toMatchObject({ type: 'read', draft: { actionId: 'production.plan_view', payload: { date: ctx.today } } });
  });

  it('31 · due nomi parziali, una sola proposta con entrambe le righe', () => {
    const first = run(31);
    expect(first).toMatchObject({ type: 'ask', question: expect.stringContaining('Pan Brioche') });
    const second = reply(first, 'Pan Brioche');
    expect(second).toMatchObject({ type: 'ask', question: expect.stringContaining('Crostata alla frutta') });
    expect(reply(second, 'sì')).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set', payload: {
      planDate: '2026-12-03', items: [{ recipeId: 'b', batchCount: 3 }, { recipeId: 'c', batchCount: 2, requestedPieces: 2 }],
    } } });
  });

  it('32–35 · distingue copia, aggiunta ipotetica e fabbisogno per dose', () => {
    expect(run(32)).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set', payload: {
      copy: { source: ctx.today, exclude: 'crostate' }, items: [],
    } } });
    expect(reply(run(33), 'Pan Brioche')).toMatchObject({ frame: { kind: 'check', simulationOnly: true, existing: 'add',
      date: '2026-12-03', items: [{ amount: 20, recipeId: 'b' }] } });
    expect(run(34)).toMatchObject({ type: 'read', draft: { actionId: 'production.coverage', payload: {} } });
    expect(reply(run(35), 'Pan Brioche')).toMatchObject({ type: 'read', draft: {
      actionId: 'production.coverage', payload: { items: [{ recipeId: 'b', batches: 3 }] },
    } });
  });

  it('36–37 · il nome cercato non sparisce nella scelta del forno', () => {
    expect(run(36)).toMatchObject({ type: 'ask', question: expect.stringContaining('colomba') });
    expect(reply(run(36), 'Pan Brioche')).toMatchObject({ type: 'read', draft: { actionId: 'production.oven_check',
      payload: { recipeId: 'b', time: '07:30', date: '2026-12-05' } } });
    const catalog = { ...ctx.catalog, recipes: [...recipes, { ...recipes[0], id: 'o', name: 'Colomba' }] };
    expect(interpret(questions[36], { ...ctx, catalog })[0]).toMatchObject({ type: 'read', draft: {
      actionId: 'production.oven_check', payload: { recipeId: 'o', time: '07:30', date: '2026-12-05' },
    } });
    expect(run(37)).toMatchObject({ type: 'read', draft: { actionId: 'production.oven_availability', payload: { date: '2026-12-03' } } });
  });

  it('38–39 · porzioni e contenitori si distinguono dai pezzi', () => {
    const portions = reply(run(38), 'Sacher Torte');
    expect(portions).toMatchObject({ type: 'ask', pending: { field: 'workshop_portions' } });
    expect(reply(portions, 'una torta')).toMatchObject({ type: 'write', draft: { actionId: 'bookings.create', payload: {
      customerName: 'Rossi', pickupTime: '16:00', pickupDate: '2026-12-05',
      items: [{ recipeId: 's', description: 'Sacher Torte da 12 porzioni', quantity: 1 }],
    } } });
    expect(reply(portions, '12 pezzi')).toMatchObject({ draft: { payload: { items: [{ description: 'Sacher Torte', quantity: 12 }] } } });
    expect(reply(run(39), '48 pezzi')).toMatchObject({ type: 'ask', pending: { field: 'workshop_recipe',
      frame: { date: '2026-12-03', items: [{ amount: 48, unit: 'pieces' }] } } });
  });

  it('40–46 · distingue annullamento, limiti, letture e consegna', () => {
    expect(run(40)).toMatchObject({ type: 'write', draft: { actionId: 'bookings.set_status', payload: { status: 'cancelled', customerName: 'Bianchi', missedPickup: true } } });
    expect(run(41)).toMatchObject({ type: 'unknown', said: expect.stringContaining('Prenotazioni') });
    expect(run(42)).toMatchObject({ type: 'unknown', said: expect.stringContaining('parziale') });
    expect(run(43)).toMatchObject({ type: 'read', draft: { actionId: 'bookings.query', payload: { cutoff: { time: '12:00' } } } });
    expect(run(44)).toMatchObject({ type: 'read', draft: { actionId: 'bookings.coverage', payload: { date: '2026-12-03' } } });
    expect(run(45)).toMatchObject({ type: 'write', draft: { actionId: 'bookings.assign_recipe', payload: { description: 'brioche vuote', recipeId: 'b' } } });
    expect(run(46)).toMatchObject({ type: 'write', draft: { actionId: 'bookings.set_status', payload: { status: 'delivered', customerName: 'Rossi' } } });
  });

  it('66, 68–69, 72 · plausibilità, data impossibile, rettifiche e refusi', () => {
    expect(run(66)).toMatchObject({ type: 'ask', pending: { field: 'workshop_amount' } });
    expect(reply(run(66), '5 dosi')).toMatchObject({ type: 'ask', pending: { frame: { items: [{ amount: 5 }] } } });
    expect(run(68)).toMatchObject({ type: 'ask', question: expect.stringContaining('31 febbraio') });
    expect(reply(run(68), 'domani')).toMatchObject({ pending: { frame: { date: '2026-12-03' } } });
    expect(run(69)).toMatchObject({ type: 'ask', pending: { frame: { date: '2026-12-04', items: [{ amount: 20, unit: 'portions' }] } } });
    expect(run(72)).toMatchObject({ type: 'write', draft: { actionId: 'bookings.set_status', payload: { customerName: 'Pierino', status: 'delivered', product: 'brioscje' } } });
  });

  it('scarta le dosi negative anche nel chiarimento della produzione', () => {
    for (const text of ['Ho sfornato -3 dosi di brioche', 'Prenota -3 crostate per domani alle 16 a nome Rossi']) {
      expect(interpret(text, CTX)).toMatchObject([{ type: 'unknown', said: expect.stringContaining('negativa') }]);
    }
    const [out] = interpret('Ho sfornato 45 crostate', CTX);
    if (out.type !== 'ask') throw new Error('Dosi mancanti');
    for (const bad of ['-3 dosi', '−3 dosi', 'meno 3 dosi']) expect(answerPending(out.pending, bad, CTX)).toBeNull();
    expect(answerPending(out.pending, '3 dosi', CTX)).toMatchObject({
      draft: { actionId: 'production.quick_produce', payload: { items: [{ batchCount: 3, obtainedPieces: 45 }] } },
    });
  });

  it('riconosce le migliaia anche nella correzione e mantiene il giorno', () => {
    const [out] = interpret('Prepara 5.000 dosi di Pan Brioche per domani', ctx);
    expect(out).toMatchObject({ type: 'ask', pending: { field: 'workshop_amount' } });
    expect(reply(out, '5.000 pezzi')).toMatchObject({ draft: { payload: { planDate: '2026-12-03',
      items: [{ recipeId: 'b', requestedPieces: 5000, batchCount: 250 }] } } });
  });

  it('non tratta il peso come un numero di pezzi e conserva le porzioni nel piano', () => {
    const [mass] = interpret('Piano di domani: 3 dosi di Pan Brioche, 2 kg di Crostata alla frutta', ctx);
    expect(mass).toMatchObject({ type: 'ask', pending: { field: 'workshop_amount', index: 1 } });
    expect(reply(mass, '4 dosi')).toMatchObject({ draft: { payload: {
      items: [{ recipeId: 'b', batchCount: 3 }, { recipeId: 'c', batchCount: 4, requestedPieces: null }],
    } } });
    const [portions] = interpret('Piano di domani: 3 dosi di Pan Brioche, 12 porzioni di Crostata alla frutta', ctx);
    expect(portions).toMatchObject({ draft: { payload: {
      items: [{ recipeId: 'b' }, { recipeId: 'c', batchCount: 2, requestedPieces: null }],
    } } });
  });

  it('conserva il formato della torta e distingue il totale dai pezzi per teglia', () => {
    const [two] = interpret('Prenota 2 crostate da 12 porzioni per domani alle 16 a nome Rossi', CTX);
    expect(two).toMatchObject({ draft: { payload: { items: [{ quantity: 2, description: 'Crostata da 12 porzioni' }] } } });
    expect(reply(reply(run(38), 'Sacher Torte'), '1 pezzo')).toMatchObject({ draft: { payload: {
      items: [{ quantity: 1, description: 'Sacher Torte da 12 porzioni' }],
    } } });
    expect(reply(run(39), '12 per teglia')).toMatchObject({ pending: { frame: { items: [{ amount: 24, unit: 'pieces' }] } } });
    expect(reply(run(39), '12 pezzi')).toMatchObject({ pending: { frame: { items: [{ amount: 12, unit: 'pieces' }] } } });
  });

  it.each(['non ho sfornato 45 cornetti', 'se ho sfornato 45 cornetti', '«ho sfornato 45 cornetti»', '20', 'Pan Brioche',
    'Sacher Torte', '2 teglie', 'Pierino ha ritirato le brioche?', 'non prenotare la torta'])('non forza una richiesta operativa per «%s»', text => {
    expect(workshopIntent(text, ctx)).toBeNull();
  });
});
