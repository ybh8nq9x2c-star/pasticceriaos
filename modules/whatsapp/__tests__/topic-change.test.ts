import { describe, expect, it } from 'vitest';
import { amendFrame, answerPending, interpret } from '../interpret';
import type { Pending } from '../frames';
import { CTX } from './fixtures';

const ctx = {
  ...CTX,
  catalog: {
    ...CTX.catalog,
    recipes: [...CTX.catalog.recipes, { id: 'r-ciambelle', name: 'Ciambelle', basePortions: 8, piecesPerBatch: 8 }],
  },
};
const waitingFor = (text: string): Pending => {
  const [outcome] = interpret(text, ctx);
  if (outcome.type !== 'ask') throw new Error(`Manca la domanda attesa dopo «${text}»`);
  return outcome.pending;
};
const closing = {
  type: 'write', draft: { actionId: 'counter.close', payload: {
    closing: true, nothingLeft: false, lines: [{ recipeId: 'r-ciambelle', counted: 6, waste: 2 }],
  } },
};

describe('il banco e la richiesta successiva', () => {
  const count = 'Ho contato 6 ciambelle, ne butto 2 e ne conservo 4';
  it.each(['Chiudo il banco. ', 'Chiusura del banco\n', 'Chiudiamo il banco; '])('%s e conteggio insieme producono una proposta sola', intro => {
    expect(interpret(intro + count, ctx)).toMatchObject([closing]);
  });
  it('mantiene lo scarto dichiarato anche quando il conteggio arriva come risposta', () => {
    expect(answerPending(waitingFor('Chiudo il banco'), count, ctx)).toMatchObject(closing);
  });
  it('una richiesta distinta, anche dopo un punto, resta separata', () => {
    const result = interpret('Chiudo il banco. Prenota 4 brioche per Luca Prova domani alle 10', ctx);
    expect(result).toMatchObject([
      { type: 'ask', pending: { field: 'counter_lines' } },
      { type: 'write', draft: { actionId: 'bookings.create' } },
    ]);
  });
  it.each([
    'Prenota 4 brioche per Luca Prova domani alle 10',
    'Prenotazione per domani alle 10, 4 brioche per Luca Prova',
    'Alle 10 di domani Luca Prova ritira 4 brioche',
    'Prenota quattro brioche per Luca Prova domani alle dieci',
    'Domani Luca Prova viene alle dieci a prendere quattro brioche',
    'Lascia gli avanzi come sono, segna 4 brioche per Luca Prova domani alle dieci',
    'Prenota 4 brioche domani alle 10 per Luca Prova',
    'Vorrei prenotare 4 brioche per Luca Prova per domani alle 10',
    'Ho sfornato 4 brioche', 'Quante brioche sono rimaste?', 'Vendute 3 brioche',
    'Niente vendita', 'Zero scarti', 'Non buttare nulla', 'Non le butto', 'Chi ritira domani?',
  ])('«%s» non risponde alla domanda sugli avanzi', text => {
    expect(answerPending(waitingFor('Chiusura del banco'), text, ctx)).toBeNull();
    expect(answerPending(waitingFor('Chiudo il banco, 6 ciambelle'), text, ctx)).toBeNull();
  });
  it('i pulsanti e le risposte brevi per gli avanzi restano validi', () => {
    const lines = waitingFor('Chiudo il banco');
    expect(answerPending(lines, 'niente', ctx)).toMatchObject({ draft: { payload: { nothingLeft: true } } });
    expect(answerPending(lines, 'avanzate 3 brioche', ctx)).toMatchObject({ pending: { field: 'counter_destination' } });
    const next = waitingFor('Chiudo il banco, 6 ciambelle');
    for (const text of ['butto', 'Li butto', 'Le scarto tutte']) {
      expect(answerPending(next, text, ctx), text).toMatchObject({ draft: { payload: { lines: [{ counted: 6, waste: 6 }] } } });
    }
    for (const text of ['conservo', 'Le tengo', 'Li conservo per domani']) {
      expect(answerPending(next, text, ctx), text).toMatchObject({ draft: { payload: { lines: [{ counted: 6, waste: 0 }] } } });
    }
  });

  it('un nuovo ordine dello stesso prodotto non cambia una riga di banco, nemmeno in correzione', () => {
    const request = 'Prenota 4 brioche per Luca Prova domani alle 10';
    const pending = waitingFor('Chiudo il banco, brioche');
    expect(answerPending(pending, request, ctx)).toBeNull();
    expect(answerPending(pending, '4 pezzi', ctx)).toMatchObject({ pending: { field: 'counter_destination' } });
    const before = waitingFor('Chiudo il banco, 3 brioche').frame;
    expect(amendFrame(before, request, ctx)).toBeNull();
    expect(amendFrame(before, '4 brioche', ctx)).toMatchObject({ pending: { frame: { lines: [{ amount: 4 }] } } });
  });

  it('una domanda sul burro non completa uno scarto in sospeso', () => {
    const pending = waitingFor('Ho buttato del burro');
    expect(answerPending(pending, 'Vedo 4,75 kg di burro, è già tolto quello scaduto?', ctx)).toBeNull();
    expect(answerPending(pending, 'Ho contato 4 kg di burro', ctx)).toBeNull();
    expect(answerPending(pending, '2 kg di burro', ctx)).toMatchObject({ draft: { actionId: 'inventory.waste' } });
  });

  it('il riepilogo del turno non diventa il nome del cliente o il giorno del ritiro', () => {
    const customer = waitingFor('Prenota 4 brioche domani alle 10');
    const date = waitingFor('Prenota 4 brioche per Luca Prova');
    expect(answerPending(customer, 'Stato del turno', ctx)).toBeNull();
    expect(answerPending(date, 'Mostra il piano di domani', ctx)).toBeNull();
    expect(answerPending(customer, 'Luca Prova', ctx)).toMatchObject({ draft: { actionId: 'bookings.create' } });
    expect(answerPending(date, 'Domani alle 10', ctx)).toMatchObject({ draft: { payload: { pickupTime: '10:00' } } });
  });
});
