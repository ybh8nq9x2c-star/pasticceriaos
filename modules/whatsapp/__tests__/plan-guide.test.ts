import { describe, expect, it } from 'vitest';
import { answerPending, interpret, preserveOriginal } from '../interpret';
import { CTX, TODAY } from './fixtures';

describe('La richiesta di preparare il piano e la sua consultazione', () => {
  it.each([
    'Per il piano di oggi fammi 4 prodotti con gli ingredienti che abbiamo',
    'Fammi il piano di oggi con quattro prodotti',
    'Proponimi 4 ricette con le scorte',
    'Oggi mi prepari un piano con 4 prodotti?',
  ])('«%s» richiede quattro prodotti, senza reinterpretazione', message => {
    const result = interpret(message, CTX);
    expect(result).toMatchObject([{ type: 'write', frame: { kind: 'plan', stockCount: 4, date: TODAY } }]);
    expect(preserveOriginal(message, result)).toBe(true);
  });

  it.each(['Crea il piano di oggi', 'Puoi preparare il piano di oggi?', 'Fammi il piano'])('«%s» apre la scelta', message => {
    const result = interpret(message, CTX);
    expect(result).toMatchObject([{ type: 'ask', pending: { field: 'plan_start' } }]);
    expect(preserveOriginal(message, result)).toBe(true);
  });

  it.each(['Mostrami il piano di oggi', 'Fammi vedere il piano di domani', 'Hai preparato il piano di oggi?'])('«%s» rimane una lettura', message => {
    expect(interpret(message, CTX)).toMatchObject([{ type: 'read', draft: { actionId: 'production.plan_view' } }]);
  });

  it.each(['Non creare il piano di oggi', 'Se facessi il piano di oggi con 4 prodotti?', 'Che ricette potrei fare con le scorte?',
    'Crea il piano di ieri', 'Il testo dice «Crea il piano di oggi»', 'Cosa devo fare nel piano di oggi?'])('«%s» non produce proposte', message => {
    expect(interpret(message, CTX).some(o => o.type === 'write' || o.type === 'ask')).toBe(false);
  });

  it('un comando incollato da solo apre la scelta e non salva il piano', () => {
    expect(interpret('«Crea il piano di oggi»', CTX)).toMatchObject([{ type: 'ask', pending: { field: 'plan_start' } }]);
  });

  it('conserva il giorno per il conteggio e lascia passare operazioni autonome', () => {
    const [step] = interpret('Fammi il piano di domani con le scorte', CTX);
    if (step.type !== 'ask') throw new Error(JSON.stringify(step));
    const reply = (text: string) => answerPending(step.pending, text, CTX);
    expect(reply('quattro')).toMatchObject({ type: 'write', frame: { date: '2026-12-03', stockCount: 4 } });
    expect(reply('41')).toMatchObject({ type: 'ask', pending: { field: 'plan_count' } });
    expect(reply('Ho sfornato 10 brioche')).toBeNull();
    expect(reply('Quali ingredienti ho?')).toBeNull();
    expect(reply('3 kg di burro')).toBeNull();
  });
});
