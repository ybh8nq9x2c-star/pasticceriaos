import { expect, it } from 'vitest';
import type { TodayFocus, FocusTask } from '@/lib/today-focus';
import { shiftFocus } from '../shift';

const task = (kind: FocusTask['kind'], urgency: number): FocusTask => ({ kind, urgency, label: '', text: '', href: '', verify: false });
const empty: TodayFocus = { allClear: true, urgent: undefined, blocker: undefined, others: [], resumeCount: 0, source: { state: 'ok', at: '' } };
const shift = { alerts: [], active: 0, ready: 0, checking: 0, questions: 0, salesKnown: true, pending: [] };

it('mantiene il blocco del piano davanti a ritiro, esito incerto e consegna', () => {
  const blocker = task('shortage', 5);
  const focus = shiftFocus({ ...empty, blocker, urgent: blocker, others: [task('delivery', 20)] },
    { ...shift, alerts: ['Ritiro a rischio'], priorityRecipeId: 'croissant 1', active: 1, checking: 1 });
  expect(focus.urgent).toBe(blocker);
  expect(focus.others.map(t => t.kind)).toEqual(['pickup', 'channel', 'delivery']);
  expect(focus.others[0].href).toBe('/banco?ricetta=croissant%201#ritiri');
  expect(focus.others[1].label).toBe('Verifica esito');
});
it('una lettura mancante non diventa un turno senza attività', () => {
  const focus = shiftFocus(empty, { ...shift, salesKnown: false, active: null, ready: null });
  expect(focus.allClear).toBe(false);
  expect(focus.urgent?.text).toContain('Chat da verificare');
  expect(focus.urgent?.text).toContain('Vendite dei ritiri da verificare');
});
it('separa domande e conferme e conserva il percorso per tornare alla coda', () => {
  const focus = shiftFocus(empty, { ...shift, active: 3, questions: 2, ready: 1 });
  expect(focus.urgent?.text).toContain('Proposte pronte qui · 1');
  expect(focus.urgent?.text).toContain('In attesa di risposta · 2');
  expect(focus.urgent?.href).toBe('/activity?coda=oggi');
});
