import { describe, expect, it } from 'vitest';
import { amendFrame, answerPending, interpret } from '../interpret';
import { checkPhrase, rereadPhrase, type StoredPhrase } from '../phrase';
import { CTX } from './fixtures';

const run = (text: string) => interpret(text, CTX);
const stored = (phrase: string): StoredPhrase => ({
  outcome: 'riformulata', phrase, kind: 'operazione', model: 'test',
  inputTokens: null, outputTokens: null, latencyMs: null, cost: null,
});
const booking = (time = '10:00', quantity = 4) => ({
  type: 'write', draft: { actionId: 'bookings.create', payload: {
    customerName: 'Luca Prova', pickupDate: '2026-12-03', pickupTime: time, items: [{ recipeId: 'r-brioche', quantity }],
  } },
});

describe('Prenotazioni, orari e quantità', () => {
  it.each([
    'Prenota 4 brioche per Luca Prova domani alle 11, anzi alle 10',
    'Alle 11, scusa alle 10 di domani, prenota 4 brioche per Luca Prova',
    'Per Luca Prova prenota 4 brioche domani alle 11, correggo alle 10',
    'Domani alle 11 no alle 10 prenota 4 brioche per Luca Prova',
    'Prenota 4 brioche per Luca Prova domani alle dieci, non alle undici',
    'Alle undici, scusa alle dieci di domani prenota 4 brioche per Luca Prova',
    'Prenota per Luca Prova 4 brioche domani alle 11:00, volevo dire alle 10:00',
    'Prenota 4 brioche per Luca Prova domani, alle 10 invece delle 11',
    'Per domani, 4 brioche a Luca Prova. Non alle 11, alle 10',
    'Per Luca Prova 4 brioche domani. Prima ho detto alle 11, invece viene alle 10',
    'Luca Prova vuole 4 brioche per domani alle 10, non alle 11',
    'Prenota 4 brioche per Luca Prova domani alle 11. Anzi alle 10',
    'Alle 10 di domani Luca Prova ritira 4 brioche',
    'Domani Luca Prova viene alle dieci a prendere quattro brioche',
    'Prenota per Luca Prova domani alle 10, 6 brioche, anzi 4',
    'Cambiando discorso, Luca Prova prenota 4 brioche per domani alle 10',
    'Luca Prova viene domani alle dieci a prendere quattro brioche, segnamele',
    'Segna 4 brioche per Luca Prova domani alle dieci',
  ])('«%s»', text => expect(run(text)).toMatchObject([booking()]));

  it.each([
    'alle 10.30', 'alle dieci e mezza', 'alle 9:15, anzi alle 10:30', 'ore 10,30', '10:30',
    'alle 10:30 invece delle 11', 'alle dieci e trenta',
  ])('l’ora %s vale anche durante una correzione', text => {
    const [proposal] = run('Prenota 4 brioche per Luca Prova domani alle 8');
    if (proposal.type !== 'write') throw Error('Prenotazione mancante');
    expect(amendFrame(proposal.frame, text, CTX)).toMatchObject(booking('10:30'));
    expect(run('Prenota 4 brioche per Luca Prova domani ' + text)).toMatchObject([booking('10:30')]);
  });

  it.each(['alle 9 o alle 11', 'alle 9 o 10', 'alle 9, anzi 10', 'alle 9, anzi alle 25', 'alle 10:67'])('si ferma se l’ora è dubbia o impossibile (%s)', text => {
    expect(run('Prenota 4 brioche per Luca Prova domani ' + text)).toMatchObject([{ type: 'unknown', explained: true }]);
  });

  it('non prende l’ora come numero di pezzi se manca la quantità', () => {
    expect(run('Prenota per Luca Prova domani alle 10 brioche')).toMatchObject([{ type: 'ask', pending: { field: 'recipe_pieces' } }]);
  });

  it('un quarto d’ora e una quantità di pezzi rimangono distinti', () => {
    expect(run('Prenota 4 brioche per Luca Prova domani alle dieci e un quarto')).toMatchObject([booking('10:15')]);
    expect(run('Prenota 4 brioche per Luca Prova domani alle dieci e tre quarti')).toMatchObject([booking('10:45')]);
  });

  it('distingue i due punti prima di un elenco dai minuti', () => {
    const [ask] = run('Prenotazione per domani alle 10: 12 brioche');
    expect(ask).toMatchObject({ type: 'ask', pending: { field: 'customer' } });
    if (ask.type !== 'ask') throw Error('Domanda mancante');
    expect(answerPending(ask.pending, 'Luca Prova', CTX)).toMatchObject(booking('10:00', 12));
    expect(run('Prenota per Luca Prova domani alle 10:12: 4 brioche')).toMatchObject([booking('10:12')]);
  });

  it('una correzione oraria non annulla il divieto di fare una prenotazione', () => {
    expect(run('Non prenotare 4 brioche per Luca Prova domani alle 10, non alle 11').some(o => o.type === 'write')).toBe(false);
  });

  it('conserva l’ora indicata insieme al giorno richiesto', () => {
    const [ask] = run('Luca Prova prenota quattro brioche');
    if (ask.type !== 'ask') throw Error('Domanda mancante');
    expect(ask.pending.field).toBe('date');
    expect(answerPending(ask.pending, 'Domani alle dieci', CTX)).toMatchObject(booking());
  });
});

describe('Riformulazioni salvate prima delle correzioni', () => {
  it.each([
    ['Contate 6 brioche, zero scarti', 'Ho buttato 6 brioche'],
    ['4 brioche, niente vendita', 'Ho venduto 4 brioche'],
    ['4 brioche, non registrare', 'Ho venduto 4 brioche'],
    ['4 brioche tra due negozi', 'Ho venduto 4 brioche'],
    ['Ho sfornato 54 brioche con tre dosi', 'Ho sfornato 54 brioche'],
    ['Prenota 4 brioche per Luca Prova domani alle 10', 'Prenota 10 brioche per Luca Prova domani alle 4'],
  ])('mantiene la richiesta originale «%s»', (original, phrase) => {
    expect(rereadPhrase(stored(phrase), original, CTX)).toBeNull();
  });
  it('mantiene una riformulazione valida con lo stesso peso', () => {
    expect(rereadPhrase(stored('Sono arrivati 8 kg di burro'), 'Il fornitore mi ha portato 8 kg di burro', CTX))
      .toMatchObject([{ type: 'write', draft: { actionId: 'receipts.record', payload: { receivedQty: 8 } } }]);
  });
});

describe('Carichi da un messaggio di testo', () => {
  it.each([
    'Riga 1 del DDT MV-77, farina 00 ricevuta 5 kg',
    'Riga 6 del DDT 77, farina 00 ricevuta cinque chili',
    'Riga n. 12 del DDT 77, farina 00 ricevuta 5000 g',
    'Riga 1 DDT 77, lotto 24, ricevuta farina 00 per 5 kg',
    'Riga 2 del DDT 77, ricevuti 5 kg di farina 00',
    'Farina 00 ricevuta 5 kg, riga 9 del DDT MV-77',
    'Articolo 4, ricevuti 5 kg di farina 00 dal Molino Verdi',
  ])('«%s»', text => {
    expect(run(text).find(o => o.type === 'write')).toMatchObject({
      draft: { actionId: 'receipts.record', payload: { ingredientProductId: 'i-farina', receivedQty: 5, unit: 'kg' } },
    });
  });

  it('un riferimento senza peso lascia aperta la domanda', () => {
    const [ask] = run('Riga 5 del DDT 73, ricevuta farina 00 lotto 14');
    expect(ask).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { lotNumber: '14' } } });
    if (ask.type !== 'ask') throw Error('Domanda mancante');
    expect(answerPending(ask.pending, 'Farina 00 ricevuta 5 kg', CTX)).toMatchObject({
      draft: { actionId: 'receipts.record', payload: { receivedQty: 5, lotNumber: '14' } },
    });
  });

  it('un carico esplicito su un ordine non crea un nuovo ordine', () => {
    expect(run('Carica solo 4 kg di farina 00 sull’ordine del Molino Verdi')).toMatchObject([{
      type: 'write', draft: { actionId: 'receipts.record', payload: { supplierId: 's-molino', receivedQty: 4, ingredientProductId: 'i-farina' } },
    }]);
  });
  it('non sposta la merce senza ordine su un ordine esistente', () => {
    expect(run('Carica 4 kg di farina 00 senza ordine')).toMatchObject([{ type: 'write', draft: { actionId: 'receipts.record_without_order' } }]);
    expect(run('Carica 4 kg di farina 00 sull’ordine del Molino Verdi e il resto senza ordine').some(o => o.type === 'write')).toBe(false);
    expect(run('Carica 4 kg di farina 00 sull’ordine di Rossi').some(o => o.type === 'write')).toBe(false);
  });
});

describe('Quantità di impasto e pezzi usciti', () => {
  it.each([
    'Ho appena sfornato altre 54 brioche con tre dosi',
    'Nuova infornata. Ho fatto altre tre dosi di brioche, ottenuti 54 pezzi.',
    'Altra sfornata di brioche, 3 dosi e 54 pezzi',
    'Ho sfornato 54 brioche con 3 dosi',
    'Ho sfornato tre dosi di brioche, 54 pezzi',
    'Ho sfornato tre dosi di brioche, ottenuti 54 pezzi invece dei 60 previsti',
    'Fatte tre dosi di brioche, sono uscite cinquantaquattro brioche',
    'Fatte 3 dosi di brioche, sono uscite 54 brioche',
    'Con tre dosi sono uscite 54 brioche',
    'Fatta un’altra infornata di 54 brioche. Dosi usate: 3',
  ])('«%s»', text => {
    expect(run(text)).toMatchObject([{ type: 'write', draft: { actionId: 'production.quick_produce', payload: {
      items: [{ recipeId: 'r-brioche', batchCount: 3, obtainedPieces: 54, requestedPieces: null }],
    } } }]);
  });

  it('non confonde un gusto con la dose', () => {
    expect(run('Ho sfornato 54 brioche con tre cioccolati')[0]).toMatchObject({ type: 'unknown', explained: true });
    expect(run('Ho sfornato 54 brioche alle tre creme')[0]).toMatchObject({ type: 'unknown', explained: true });
  });

  it('rifiuta la perdita di una dose scritta a parole nella riformulazione', () => {
    expect(checkPhrase('Ho sfornato 54 brioche con tre dosi', 'Ho sfornato 54 brioche')).toBeTruthy();
  });

  it.each([
    ['Prenota 4 brioche alle 10', 'Prenota 10 brioche alle 4'],
    ['Ho sfornato 54 brioche con tre dosi', 'Ho sfornato tre brioche con 54 dosi'],
    ['Riga 3, ricevuti 7 kg di farina', 'Riga 7, ricevuti 3 kg di farina'],
    ['Ho fatto tre dosi e mezza di brioche', 'Ho fatto tre dosi di brioche'],
  ])('rifiuta le riformulazioni che scambiano i dati di «%s»', (text, rewritten) => {
    expect(checkPhrase(text, rewritten)).toBe('quantita_cambiata');
  });
  it('accetta gli stessi dati in un altro ordine', () => {
    expect(checkPhrase('Ho sfornato 54 brioche con tre dosi', 'Ho sfornato tre dosi di brioche, 54')).toBeNull();
  });
});
