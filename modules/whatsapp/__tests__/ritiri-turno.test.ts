import { describe, expect, it } from 'vitest';
import { interpret, preserveOriginal, type PreviousTopic } from '../interpret';
import { reschedulePickupSchema } from '@/modules/customers/schemas';
import { commercialTurn } from '../commercial';
import { CTX, TODAY } from './fixtures';

function route(message: string, previous?: PreviousTopic) {
  const outcomes = interpret(message, { ...CTX, previous });
  expect(preserveOriginal(message, outcomes), JSON.stringify(outcomes)).toBe(true);
  return outcomes;
}

describe('Ritiri, consegne e cambio turno con riformulazione attiva', () => {
  it.each([
    ['prima delle 11', '11:00', true], ['entro le 11', '11:00', false],
    ['fino alle 9:30', '09:30', false], ['prima delle 00:00', '00:00', true],
  ] as const)('applica il limite %s', (words, time, exclusive) => {
    expect(route('Quali ritiri ci sono ' + words + '?')).toEqual([
      { type: 'read', draft: { actionId: 'bookings.query', payload: { date: TODAY, cutoff: { time, exclusive } } } },
    ]);
  });

  it('non allarga la ricerca a tutta la giornata quando il limite non è valido', () => {
    expect(route('Quali ritiri ci sono entro le 25:30?')).toMatchObject([{ type: 'unknown', explained: true, said: expect.stringContaining('Quale orario') }]);
  });

  it('cambia giorno o limite mantenendo il resto della domanda', () => {
    const previous = { actionId: 'bookings.query', payload: { date: TODAY, cutoff: { time: '11:00', exclusive: false } } };
    expect(route('E domani?', previous)[0]).toMatchObject({ draft: { payload: { date: '2026-12-03', cutoff: previous.payload.cutoff } } });
    expect(route('E prima delle 11?', previous)[0]).toMatchObject({ draft: { payload: { date: TODAY, cutoff: { exclusive: true } } } });
  });

  it('accetta orari civili italiani senza ambiguità al cambio dell’ora', () => {
    const input = {
      orderId: '00000000-0000-4000-8000-000000000057', customerName: 'Maria', status: 'confirmed',
      previousTime: '01:30:00', time: '02:30',
    };
    expect(reschedulePickupSchema.safeParse({ ...input, date: '2027-03-28' }).success).toBe(false);
    expect(reschedulePickupSchema.safeParse({ ...input, date: '2027-10-31' }).success).toBe(false);
    expect(reschedulePickupSchema.safeParse({ ...input, date: '2027-11-01' }).success).toBe(true);
    expect(reschedulePickupSchema.safeParse({ ...input, date: '2027-11-01', status: 'delivered' }).success).toBe(false);
  });

  it('propone solo su richiesta diretta e blocca una proposta generata dal modello', () => {
    const out = route('Sposta la prenotazione di Maria Bruni alle 18 di oggi');
    expect(out).toMatchObject([{ type: 'write', draft: { actionId: 'bookings.reschedule', payload: { customerName: 'Maria Bruni', date: TODAY, time: '18:00' } } }]);
    expect(commercialTurn(out)).toBe(true);
    for (const msg of ['Non sposta il ritiro di Maria alle 18', 'Sposta il ritiro di Maria alle 25', 'Sposta il ritiro di Maria alle 12 o alle 14', 'Sposta il ritiro di Maria alle 18?']) {
      expect(interpret(msg, CTX).some(o => o.type === 'write'), msg).toBe(false);
    }
  });

  it.each([
    'Marta Prova è già passata a ritirare la torta o è ancora pronta qui?',
    'La torta di Marta Prova è già pronta. Quanto mi deve ancora?',
    'Marta Prova ha già ritirato?',
  ])('consulta solo la prenotazione richiesta con «%s»', text => {
    expect(route(text)).toEqual([{ type: 'read', draft: { actionId: 'bookings.balance', payload: { customerName: 'Marta Prova', reviewOnly: true } } }]);
  });

  it.each(['Cosa resta da fare prima di chiudere?', 'Quali sono le cose da fare oggi?'])('legge turno e attività per «%s»', text => {
    expect(route(text)).toMatchObject([{ type: 'read', draft: { actionId: 'summary.today' } }, { type: 'read', draft: { actionId: 'queue.causes' } }]);
  });

  it('consulta i ritiri scoperti e chiarisce se la collega è stata avvisata', () => {
    expect(route('Chi resta scoperto oggi?')).toMatchObject([{ type: 'read', draft: { actionId: 'bookings.coverage', payload: { date: TODAY, until: null } } }]);
    expect(route('Avvisa Silvia al banco che manca una brioche')).toMatchObject([{ type: 'unknown', explained: true, said: expect.stringContaining('Non ho inviato') }]);
  });

  it('mantiene la pesata quando cambiano solo le dosi', () => {
    const [first] = route('Quanto devo pesare per 3 dosi di brioche?');
    if (first.type !== 'read') throw Error('Pesata non riconosciuta');
    expect(route('E per due dosi e mezza?', first.draft)).toMatchObject([{ type: 'read',
      draft: { actionId: 'production.coverage', payload: { items: [{ recipeId: 'r-brioche', batches: 2.5 }], weighing: first.draft.payload.weighing } } }]);
  });

  it('mantiene ricetta, quantità e termine per il calcolo iniziando adesso', () => {
    const [first] = route('Riesco a consegnare 60 brioche domani per le 7:30?');
    if (first.type !== 'read') throw Error('Calcolo non riconosciuto');
    expect(route('E se parto adesso?', first.draft)).toMatchObject([{ type: 'read', draft: { actionId: 'production.oven_check',
      payload: { recipeId: 'r-brioche', pieces: 60, date: '2026-12-03', time: '07:30', startNow: true } } }]);
  });

  it('non propone modifiche al piano per il calcolo di due ricette in sequenza', () => {
    expect(route('Posso infornare prima 60 brioche e poi 40 cornetti entro le 7:30 di domani?'))
      .toMatchObject([{ type: 'unknown', explained: true, said: expect.stringContaining('una ricetta alla volta') }]);
  });
});
