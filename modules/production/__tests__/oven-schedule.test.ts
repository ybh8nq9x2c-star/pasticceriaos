import { describe, expect, it } from 'vitest';
import {
  missingOvenFields, minutesText, ovenAnswerLines, ovenQuestionText, romeClock, romeDay, romeInstant, scheduleOven,
  type OvenOccupation, type OvenProcess, type OvenQuestion, type OvenSchedule,
} from '../oven-schedule';

// Brioche del turno: 20 pezzi per infornata, il forno ne cuoce 2 insieme; 45 min di preparazione, 2 h di
// lievitazione, 18 min di cottura. Ritiro domani (martedì 8 dicembre) alle 7:30, ora di Roma.
const BRIOCHE: OvenProcess = { piecesPerLoad: 20, prepMinutes: 45, restMinutes: 120, bakeMinutes: 18 };
const OVEN = { name: 'Forno', capacityLoads: 2 };
const rome = (date: string, time: string) => romeInstant(date, time);
const clock = (d: Date) => `${romeDay(d)} ${romeClock(d)}`;
const occ = (from: string, to: string, label: string, day = '2026-12-08'): OvenOccupation => ({ start: rome(day, from), end: rome(day, to), label });

function ask(over: Partial<OvenQuestion> = {}): OvenQuestion {
  return { target: rome('2026-12-08', '07:30'), pieces: 60, process: BRIOCHE, oven: OVEN, occupations: [], now: rome('2026-12-07', '15:00'), ...over };
}
function schedule(over: Partial<OvenQuestion> = {}): OvenSchedule {
  const r = scheduleOven(ask(over));
  if (r.kind !== 'schedule') throw new Error(`mancano ${r.missing.join(', ')}`);
  return r;
}

describe('scheduleOven — a ritroso dal ritiro', () => {
  it('fattibile: 60 brioche = 3 infornate in 2 giri; avvio entro le 4:09 di domani', () => {
    const r = schedule();
    expect(r.loads).toBe(3);
    expect(r.rounds.map((x) => [romeClock(x.start), romeClock(x.end), x.loads])).toEqual([['6:54', '7:12', 2], ['7:12', '7:30', 1]]);
    expect(clock(r.firstBake)).toBe('2026-12-08 6:54');
    expect(clock(r.restStart)).toBe('2026-12-08 4:54');
    expect(clock(r.startBy)).toBe('2026-12-08 4:09');
    expect(clock(r.readyAt)).toBe('2026-12-08 7:30');
    expect(r.feasible).toBe(true);
    expect(r.overlaps).toEqual([]);
    expect(r.startByIgnoringOven.getTime()).toBe(r.startBy.getTime());
    expect(r.readyIfStartingNow).toBeNull();
  });

  it('conflitto: il forno è occupato dalle 6:30 alle 7:15, le infornate vanno prima e l\'avvio anticipa di un\'ora', () => {
    const pane = occ('06:30', '07:15', 'Pane');
    const r = schedule({ occupations: [pane] });
    expect(r.rounds.map((x) => `${romeClock(x.start)}–${romeClock(x.end)}`)).toEqual(['5:54–6:12', '6:12–6:30']);
    expect(clock(r.startBy)).toBe('2026-12-08 3:09');
    expect(r.overlaps).toEqual([pane]);
    expect((r.startByIgnoringOven.getTime() - r.startBy.getTime()) / 60_000).toBe(60);
    expect(r.feasible).toBe(true);
  });

  it('conflitto non più recuperabile: alle 3:30 l\'avvio delle 3:09 è passato; partendo adesso sono pronte alle 7:51', () => {
    const r = schedule({ occupations: [occ('06:30', '07:15', 'Pane')], now: rome('2026-12-08', '03:30') });
    expect(r.feasible).toBe(false);
    // 3:30 + 45 min + 2 h = 6:15; il primo giro finirebbe alle 6:33 dentro l'occupazione: va dopo, 7:15–7:33, poi 7:33–7:51.
    expect(clock(r.readyIfStartingNow!)).toBe('2026-12-08 7:51');
  });

  it('calcola anche l’uscita partendo adesso se il ritiro è ancora fattibile', () => {
    const early = schedule({ startNow: true, occupations: [occ('17:30', '18:00', 'Pane', '2026-12-07')] });
    expect(early.feasible).toBe(true);
    expect(clock(early.startBy)).toBe('2026-12-08 4:09');
    expect(clock(early.readyIfStartingNow!)).toBe('2026-12-07 18:36');
  });

  it('un\'occupazione che copre l\'ora del ritiro: le infornate finiscono prima che inizi', () => {
    const r = schedule({ pieces: 20, occupations: [occ('07:00', '08:00', 'Pizze')] });
    expect(clock(r.readyAt)).toBe('2026-12-08 7:00');
    expect(r.overlaps.map((o) => o.label)).toEqual(['Pizze']);
  });

  it('occupazioni dopo il ritiro o già finite non contano', () => {
    const r = schedule({ occupations: [occ('07:30', '09:00', 'Pane'), occ('01:00', '02:00', 'Pulizia')] });
    expect(r.overlaps).toEqual([]);
    expect(clock(r.startBy)).toBe('2026-12-08 4:09');
  });

  it('più infornate: 130 brioche = 7 infornate in 4 giri, l\'ultimo con una sola', () => {
    const r = schedule({ pieces: 130 });
    expect(r.loads).toBe(7);
    expect(r.rounds.map((x) => x.loads)).toEqual([2, 2, 2, 1]);
    expect(romeClock(r.rounds[0].start)).toBe('6:18');
    expect(clock(r.startBy)).toBe('2026-12-08 3:33');
  });

  it('preparazione che inizia il giorno prima: 10 h di riposo, avvio alle 20:10 di lunedì', () => {
    const cornetti: OvenProcess = { piecesPerLoad: 20, prepMinutes: 60, restMinutes: 600, bakeMinutes: 20 };
    const r = schedule({ pieces: 40, process: cornetti });
    expect(r.rounds).toHaveLength(1);
    expect(clock(r.startBy)).toBe('2026-12-07 20:10');
    expect(romeDay(r.startBy)).not.toBe(romeDay(r.readyAt));
    expect(r.feasible).toBe(true);
    const late = schedule({ pieces: 40, process: cornetti, now: rome('2026-12-07', '21:00') });
    expect(late.feasible).toBe(false);
    expect(clock(late.readyIfStartingNow!)).toBe('2026-12-08 8:20');
  });

  it('la prima alternativa salta anche le occupazioni che iniziano dopo l\'ora del ritiro', () => {
    // Alle 5:00 l'avvio delle 4:09 è passato; partendo adesso i giri sarebbero 7:45–8:21, ma il pane occupa il
    // forno dalle 7:45 alle 9:00: i giri vanno 9:00–9:36. A ritroso l'occupazione dopo le 7:30 non conta.
    const r = schedule({ now: rome('2026-12-08', '05:00'), occupations: [occ('07:45', '09:00', 'Pane')] });
    expect(r.feasible).toBe(false);
    expect(clock(r.startBy)).toBe('2026-12-08 4:09');
    expect(r.overlaps).toEqual([]);
    expect(clock(r.readyIfStartingNow!)).toBe('2026-12-08 9:36');
    expect(clock(schedule({ now: rome('2026-12-08', '05:00') }).readyIfStartingNow!)).toBe('2026-12-08 8:21');
  });

  it('riposo dichiarato zero non è un dato mancante', () => {
    const r = schedule({ process: { ...BRIOCHE, restMinutes: 0 } });
    expect(r.restStart.getTime()).toBe(r.firstBake.getTime());
  });
});

describe('dati mancanti: si chiedono, non valgono zero', () => {
  it('una durata mancante', () => {
    expect(scheduleOven(ask({ process: { ...BRIOCHE, restMinutes: null } }))).toEqual({ kind: 'missing', missing: ['restMinutes'] });
  });
  it('tutto mancante, nell\'ordine in cui si chiede', () => {
    expect(missingOvenFields({ piecesPerLoad: null, prepMinutes: null, restMinutes: null, bakeMinutes: null }, null))
      .toEqual(['capacityLoads', 'piecesPerLoad', 'prepMinutes', 'restMinutes', 'bakeMinutes']);
    expect(missingOvenFields(BRIOCHE, { name: 'Forno', capacityLoads: null })).toEqual(['capacityLoads']);
  });
  it('la domanda dice che vale solo per questa simulazione e che il salvataggio è a parte', () => {
    const q = ovenQuestionText('restMinutes', 'Brioche');
    expect(q).toContain('riposo o lievitazione');
    expect(q).toContain('Vale solo per questa simulazione');
    expect(q).toContain('salvarlo per i prossimi lavori');
  });
});

describe('fuso Europe/Rome, ora legale compresa', () => {
  it('legge l\'ora di Roma d\'inverno e d\'estate', () => {
    expect(rome('2026-12-08', '07:30').toISOString()).toBe('2026-12-08T06:30:00.000Z');
    expect(rome('2027-07-08', '07:30').toISOString()).toBe('2027-07-08T05:30:00.000Z');
  });

  it('notte del passaggio all\'ora legale: 5 h 30 prima delle 7:30 sono l\'1:00, non le 2:00', () => {
    const r = schedule({
      target: rome('2027-03-28', '07:30'), now: rome('2027-03-27', '12:00'), pieces: 20, oven: { name: 'Forno', capacityLoads: 1 },
      process: { piecesPerLoad: 20, prepMinutes: 60, restMinutes: 240, bakeMinutes: 30 },
    });
    expect(r.readyAt.toISOString()).toBe('2027-03-28T05:30:00.000Z');
    expect(clock(r.startBy)).toBe('2027-03-28 1:00');
  });

  it('notte del ritorno all\'ora solare: 6 h prima delle 7:30 sono le 2:30 (ora legale), non l\'1:30', () => {
    const r = schedule({
      target: rome('2026-10-25', '07:30'), now: rome('2026-10-24', '12:00'), pieces: 20, oven: { name: 'Forno', capacityLoads: 1 },
      process: { piecesPerLoad: 20, prepMinutes: 60, restMinutes: 270, bakeMinutes: 30 },
    });
    expect(r.startBy.toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(clock(r.startBy)).toBe('2026-10-25 2:30');
  });

  it('ore che non esistono o esistono due volte', () => {
    expect(rome('2027-03-28', '02:30').toISOString()).toBe('2027-03-28T01:30:00.000Z');
    expect(rome('2026-10-25', '02:30').toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });

  it('durate leggibili', () => {
    expect([minutesText(45), minutesText(120), minutesText(150)]).toEqual(['45 min', '2 h', '2 h 30']);
  });
});

describe('la risposta: giorni prima del ritiro', () => {
  const lines = (process: OvenProcess, target: Date, pieces: number) => {
    const r = scheduleOven({ target, pieces, process, oven: OVEN, occupations: [], now: rome('2026-12-06', '12:00') });
    if (r.kind !== 'schedule') throw new Error('dati mancanti');
    return ovenAnswerLines({
      recipeName: 'Cornetti', pieces, source: { kind: 'asked' }, target, schedule: r,
      process: { prepMinutes: process.prepMinutes!, restMinutes: process.restMinutes!, bakeMinutes: process.bakeMinutes! },
      ingredients: 'bastano.', given: {}, ofDay: (iso) => `del ${iso}`,
    }).join('\n');
  };
  it('lo stesso giorno non dice nulla, il giorno prima lo dice, due giorni prima dice due', () => {
    expect(lines(BRIOCHE, rome('2026-12-08', '07:30'), 60)).toContain('entro le 4:09 del 2026-12-08.');
    const overnight: OvenProcess = { piecesPerLoad: 20, prepMinutes: 60, restMinutes: 600, bakeMinutes: 20 };
    expect(lines(overnight, rome('2026-12-08', '07:30'), 40)).toContain('entro le 20:10 del 2026-12-07: il giorno prima del ritiro.');
    const long: OvenProcess = { piecesPerLoad: 20, prepMinutes: 60, restMinutes: 2880, bakeMinutes: 20 };
    expect(lines(long, rome('2026-12-09', '07:30'), 20)).toContain('entro le 6:10 del 2026-12-07: 2 giorni prima del ritiro.');
  });
});
