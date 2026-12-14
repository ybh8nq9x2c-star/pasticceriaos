import { describe, expect, it } from 'vitest';
import { amendFrame, answerPending, interpret, preserveOriginal } from '../interpret';
import { CTX } from './fixtures';

const run = (text: string) => interpret(text, CTX);
const made = (batchCount: number, obtainedPieces: number) => ({
  type: 'write', draft: { actionId: 'production.quick_produce', payload: {
    items: [{ recipeId: 'r-brioche', batchCount, obtainedPieces, requestedPieces: null }],
  } },
});

describe('Sfornata, dosi e pezzi dopo una correzione', () => {
  it.each([
    'Ho sfornato tre dosi di brioche, 54 pezzi, anzi 52',
    'Ho sfornato 3 dosi di brioche, 54 pezzi, anzi 52 pezzi',
    'Ho sfornato tre dosi di brioche, 54 pezzi. Anzi 52',
    'Ho fatto tre dosi di brioche, ottenuti 54 pezzi, volevo dire cinquantadue',
    'Ho sfornato 3 dosi di brioche, 54 pezzi, correggo 52',
    'Ho sfornato 3 dosi di brioche, 54 pezzi, anzi 52 brioche',
    'Ho sfornato 54 brioche con tre dosi, anzi 52 pezzi',
  ])('«%s» corregge solo il banco', text => {
    const outcomes = run(text);
    expect(outcomes).toMatchObject([{ ...made(3, 52), notes: ['Uso 52 pezzi al posto di 54.'] }]);
    expect(preserveOriginal(text, outcomes)).toBe(true);
  });

  it.each([
    ['Ho sfornato 3,25 dosi di brioche, 64 pezzi, anzi 65', 3.25, 65],
    ['Ho fatto una dose e mezza di brioche, ottenuti 30 pezzi, anzi 28', 1.5, 28],
    ['Ho sfornato tre dosi e mezza di brioche, 68 pezzi, anzi 70 pezzi', 3.5, 70],
    ['Ho sfornato tre e mezza dosi di brioche, 68 pezzi, anzi 70 pezzi', 3.5, 70],
    ['Ho sfornato 3 dosi di brioche, 54 pezzi, anzi 3,5 dosi', 3.5, 54],
    ['Ho sfornato 3 dosi di brioche, 54 pezzi, anzi quattro dosi', 4, 54],
    ['Ho sfornato 54 brioche con tre dosi, anzi tre e mezza', 3.5, 54],
    ['Ho sfornato 3 dosi di brioche, anzi 3,25 dosi, ottenuti 60 pezzi', 3.25, 60],
    ['Sfornate 54 brioche invece di 60, tre dosi', 3, 54],
    ['Ho sfornato tre dosi di brioche, 54 pezzi', 3, 54],
    ['Ho sfornato tre dosi di brioche, 54 pezzi, anzi zero', 3, 0],
  ] as const)('«%s» conserva le unità', (text, doses, pieces) => {
    const outcomes = run(text);
    expect(outcomes).toMatchObject([made(doses, pieces)]);
    expect(preserveOriginal(text, outcomes)).toBe(true);
  });

  it.each(['anzi 52 o 53', 'anzi 52,5', 'anzi 52, anzi 51', 'anzi 0 dosi', 'anzi 52 e 53', 'anzi -52 pezzi'])(
    '«%s» richiede quantità esplicite prima della proposta', fix => {
      const text = 'Ho sfornato 3 dosi di brioche, 54 pezzi, ' + fix;
      const outcomes = run(text);
      expect(preserveOriginal(text, outcomes)).toBe(true);
      expect(outcomes).toMatchObject([{ type: 'ask', pending: { field: 'production_quantities' } }]);
      const [ask] = outcomes;
      if (ask.type !== 'ask') throw Error('Manca la domanda sulle quantità');
      expect(answerPending(ask.pending, '52', CTX)).toBeNull();
      expect(answerPending(ask.pending, '3 dosi', CTX)).toBeNull();
      expect(answerPending(ask.pending, '3 dosi e 52 pezzi. Non registrare nulla', CTX)).toBeNull();
      expect(answerPending(ask.pending, '3 dosi e 52 pezzi', CTX)).toMatchObject(made(3, 52));
    });

  it('non sposta la correzione su un’altra ricetta', () => {
    const text = 'Ho sfornato 3 dosi di brioche, 54 pezzi, anzi 52 crostate';
    const outcomes = run(text);
    expect(outcomes).toMatchObject([{ type: 'unknown', explained: true }]);
    expect(preserveOriginal(text, outcomes)).toBe(true);
  });

  it.each([
    '3 dosi di brioche, 54 pezzi, anzi 52. Non registrare nulla',
    'Ho sfornato 3 dosi di brioche, 54 pezzi, anzi 52. Non registrare nulla',
    'Non ho sfornato tre dosi di brioche, 54 pezzi, anzi 52',
    'Ho sfornato tre dosi di brioche, 54 pezzi, anzi forse 52',
  ])('«%s» non apre proposte o scelte', text => {
    const outcomes = run(text);
    expect(outcomes.some(o => o.type === 'write' || o.type === 'ask' || o.type === 'choice')).toBe(false);
    expect(preserveOriginal(text, outcomes)).toBe(true);
  });

  it('senza verbo mantiene la scelta e separa piano e produzione', () => {
    const [choice] = run('3 dosi di brioche, 54 pezzi, anzi 52');
    expect(choice).toMatchObject({ type: 'choice', options: [
      { frame: { kind: 'plan', items: [{ amount: 3, unit: 'batches' }] } },
      { frame: { kind: 'produced', items: [{ amount: 3, unit: 'batches', obtained: 52 }] } },
    ] });
  });

  it('se il numero finale può correggere sia le dosi sia i pezzi chiede conferma dei valori', () => {
    expect(run('Ho sfornato 54 brioche con tre dosi, anzi 52')).toMatchObject([{ type: 'ask' }]);
  });

  it('con Correggi chiede l’unità se il riepilogo contiene due valori', () => {
    const [proposal] = run('Ho sfornato tre dosi di brioche, 54 pezzi');
    if (proposal.type !== 'write') throw Error('Manca la proposta');
    expect(amendFrame(proposal.frame, 'anzi 52', CTX)).toMatchObject({ type: 'ask' });
    expect(amendFrame(proposal.frame, '52 pezzi. Non registrare nulla', CTX)).toBeNull();
    expect(amendFrame(proposal.frame, '52 pezzi', CTX)).toMatchObject(made(3, 52));
    expect(amendFrame(proposal.frame, '3,5 dosi', CTX)).toMatchObject(made(3.5, 54));
    expect(amendFrame(proposal.frame, '3,5 dosi e 66 pezzi', CTX)).toMatchObject(made(3.5, 66));
  });

  it('lascia intatte le correzioni di piano e prenotazione', () => {
    expect(run('Domani 15 brioche, anzi 40')).toMatchObject([
      { draft: { actionId: 'production.plan_set', payload: { items: [{ requestedPieces: 40, correctedFrom: 15 }] } } },
    ]);
    expect(run('Prenota 4 brioche per Luca Prova domani alle 11, anzi alle 10')).toMatchObject([
      { draft: { actionId: 'bookings.create', payload: { pickupTime: '10:00', items: [{ quantity: 4 }] } } },
    ]);
  });
});
