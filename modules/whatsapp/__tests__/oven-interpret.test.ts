import { describe, expect, it } from 'vitest';
import { answerPending, interpret } from '../interpret';
import { minutesOf } from '../language';
import type { Frame } from '../frames';
import { CTX } from './fixtures';

// Punto 5: «Riesco a consegnare le brioche per le 7:30?» è la consultazione del forno (sola lettura). Senza un'ora
// resta la simulazione degli ingredienti; i numeri dell'ora non diventano pezzi.
const run = (text: string) => interpret(text, CTX);
const oven = (payload: Record<string, unknown>) => ({ type: 'read', draft: { actionId: 'production.oven_check', payload } });

describe('forno per le 7:30: riconoscimento', () => {
  it('la domanda del turno, con il giorno e senza quantità', () => {
    expect(run('Riesco a consegnare le brioche di domani per le 7:30?')).toEqual([
      oven({ recipeId: 'r-brioche', date: '2026-12-03', time: '07:30', pieces: null, batches: null }),
    ]);
  });

  it('senza prodotto e senza giorno: li sceglie la consultazione (piano del giorno, oggi o domani)', () => {
    expect(run('Riesco a consegnare per le 7:30?')).toEqual([oven({ recipeId: null, date: null, time: '07:30', pieces: null, batches: null })]);
  });

  it('pezzi e dosi detti; l\'ora con il punto o senza minuti', () => {
    expect(run('Riesco a consegnare 80 brioche domani per le 7.30?')[0]).toMatchObject(oven({ recipeId: 'r-brioche', time: '07:30', pieces: 80, batches: null }));
    expect(run('Faccio in tempo a sfornare 4 dosi di brioche entro le 8?')[0]).toMatchObject(oven({ recipeId: 'r-brioche', time: '08:00', pieces: null, batches: 4 }));
    expect(run('Le brioche sono pronte per le 6:45?')[0]).toMatchObject(oven({ recipeId: 'r-brioche', time: '06:45', pieces: null }));
  });

  it('«riesco a fare 60 brioche per le 7:30» chiede il forno; senza ora resta la simulazione', () => {
    expect(run('Per domani riesco a fare 60 brioche per le 7:30?')[0]).toMatchObject(oven({ recipeId: 'r-brioche', date: '2026-12-03', time: '07:30', pieces: 60 }));
    expect(run('Per domani riesco a fare 60 brioche?')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_check' } });
  });

  it('una prenotazione con l\'ora resta una prenotazione', () => {
    const [o] = run('Prenota 30 brioche per domani alle 7:30 a nome Bar Centrale');
    expect(o).toMatchObject({ type: 'write', draft: { actionId: 'bookings.create' } });
  });

  it('due ricette: una alla volta', () => {
    const [o] = run('Riesco a consegnare le brioche e la crostata per le 7:30?');
    expect(o).toMatchObject({ type: 'unknown', explained: true });
    expect((o as { said: string }).said).toContain('una ricetta alla volta');
  });
});

describe('forno per le 7:30: il dato mancante, solo per questa simulazione', () => {
  const frame: Frame = { kind: 'oven', recipeId: 'r-brioche', date: '2026-12-03', time: '07:30', pieces: null, batches: null, given: {}, asking: 'restMinutes' };

  it('«90 minuti» rifà la consultazione con il dato detto', () => {
    expect(answerPending({ field: 'oven_value', frame }, '90 minuti', CTX)).toEqual(oven({
      recipeId: 'r-brioche', date: '2026-12-03', time: '07:30', pieces: null, batches: null, given: { restMinutes: 90 },
    }));
    expect(answerPending({ field: 'oven_value', frame }, 'un\'ora e mezza', CTX)).toMatchObject({ draft: { payload: { given: { restMinutes: 90 } } } });
    expect(answerPending({ field: 'oven_value', frame }, 'nessuna', CTX)).toMatchObject({ draft: { payload: { given: { restMinutes: 0 } } } });
  });

  it('i dati già detti restano; pezzi e capacità sono numeri interi', () => {
    const asking: Frame = { ...frame, given: { restMinutes: 90 }, asking: 'piecesPerLoad' };
    expect(answerPending({ field: 'oven_value', frame: asking }, '20', CTX)).toMatchObject({ draft: { payload: { given: { restMinutes: 90, piecesPerLoad: 20 } } } });
    expect(answerPending({ field: 'oven_value', frame: { ...frame, asking: 'capacityLoads' } }, '2 infornate', CTX)).toMatchObject({ draft: { payload: { given: { capacityLoads: 2 } } } });
  });

  it('una frase nuova o un valore fuori dai limiti non riempiono il campo', () => {
    expect(answerPending({ field: 'oven_value', frame }, 'quanto burro mi resta?', CTX)).toBeNull();
    expect(answerPending({ field: 'oven_value', frame: { ...frame, asking: 'bakeMinutes' } }, '0', CTX)).toBeNull();
    expect(answerPending({ field: 'oven_value', frame: { ...frame, asking: 'capacityLoads' } }, '500', CTX)).toBeNull();
  });

  it('durate scritte come si dicono', () => {
    const cases: [string, number | null][] = [
      ['90', 90], ['90 minuti', 90], ["90'", 90], ['1h30', 90], ['1 ora e mezza', 90], ["un'ora e un quarto", 75], ['2 ore', 120],
      ["mezz'ora", 30], ['0', 0], ['niente', 0], ['2 ore e 15', 135], ['circa 45 minuti', 45], ['10 ore', 600], ['ciao', null], ['80 brioche', null],
    ];
    for (const [said, minutes] of cases) expect([said, minutesOf(said)]).toEqual([said, minutes]);
  });
});
