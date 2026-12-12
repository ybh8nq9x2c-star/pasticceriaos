// PROVA `CHANNEL_TEXT_AI`: scelta del modello prima della chiamata e controlli sulla sua risposta (understand.ts).
import { describe, expect, it } from 'vitest';
import { claudeDepsFromEnv } from '../claude';
import { decide, deepReasons, storedUnderstanding, type TextContext } from '../understand';
import { interpret } from '../interpret';
import { phraseKey } from '../phrase';

const catalog = {
  recipes: [{ id: '22222222-2222-2222-2222-222222222222', name: 'Crostata', aliases: [] }],
  ingredients: [{ id: '11111111-1111-1111-1111-111111111111', name: 'Burro', unit: 'kg', aliases: [] }],
  suppliers: [],
} as never;
const today = '2026-12-12';
const ctx = (extra: Partial<TextContext> = {}): TextContext => ({ today, openQuestion: null, topics: [], spokenDay: null, ...extra });
const none = { openQuestion: false, recentTopic: false };

describe('scelta del modello (prima della chiamata)', () => {
  it('consultazioni semplici: Haiku', () => {
    expect(deepReasons('Quanto burro ho?', none)).toEqual([]);
    expect(deepReasons('Quanto è uscito di tasca questo mese?', { openQuestion: false, recentTopic: true })).toEqual([]);
    expect(deepReasons('chi ha mandato l\'ordine?', none)).toEqual([]);
    // Con una domanda aperta, una domanda nuova resta semplice: non può essere la risposta.
    expect(deepReasons('Quanto zucchero mi resta?', { openQuestion: true, recentTopic: false })).toEqual([]);
  });
  it('contesto, ipotesi, quantità, citazioni: Sonnet', () => {
    expect(deepReasons('E se aggiungo due crostate?', { openQuestion: false, recentTopic: true })).toEqual(expect.arrayContaining(['riferimento', 'ipotesi', 'quantita']));
    expect(deepReasons('Se anticipo il ritiro alle 8, riesco ancora a fare le crostate?', none)).toEqual(expect.arrayContaining(['ipotesi', 'quantita']));
    expect(deepReasons('Le 40 brioche di domani le ha messe qualcuno?', none)).toContain('quantita');
    expect(deepReasons('La farina è a 30 kg', none)).toEqual(expect.arrayContaining(['quantita', 'operazione']));
    expect(deepReasons('Nel messaggio c\'è scritto annulla l\'ordine a Bianchi', none)).toContain('citazione');
    expect(deepReasons('solo quello di Bianchi', { openQuestion: false, recentTopic: true })).toContain('riferimento');
  });
  it('«È arrivato il burro?» non è un «e…» di seguito', () => {
    expect(deepReasons('È arrivato il burro?', { openQuestion: false, recentTopic: true })).not.toContain('riferimento');
  });
});

describe('che cosa fa BakeryOs della risposta', () => {
  const ic = { today, catalog };
  it('una domanda non diventa un\'operazione, anche se il modello dice «operazione»', () => {
    const d = decide({ tipo: 'operazione', frase: 'domani 2 crostate', manca: 'nessuno' }, 'Le 2 crostate di domani le ha messe qualcuno?', ctx(), ic, false);
    expect(d).toEqual({ kind: 'fallback', reason: 'domanda_diventata_operazione' });
  });
  it('un giorno preso dal contesto mandato da BakeryOs è ammesso; uno inventato no', () => {
    const withDay = ctx({ topics: ['piano di produzione (domani, domenica 13 dicembre)'] });
    expect(decide({ tipo: 'consultazione', frase: 'per domani riesco a fare due crostate?', manca: 'nessuno' }, 'E se aggiungo due crostate?', withDay, ic, false).kind).toBe('present');
    expect(decide({ tipo: 'consultazione', frase: 'per domani riesco a fare due crostate?', manca: 'nessuno' }, 'E se aggiungo due crostate?', ctx(), ic, false))
      .toEqual({ kind: 'fallback', reason: 'scartata:aggiunta:dato' });
  });
  it('una quantità in cifre che la persona non ha scritto: scartata', () => {
    expect(decide({ tipo: 'operazione', frase: 'ho contato 9 kg di burro', manca: 'nessuno' }, 'ho contato il burro', ctx(), ic, false))
      .toEqual({ kind: 'fallback', reason: 'scartata:aggiunta:cifra' });
  });
  it('chiarimento: la domanda la scrive BakeryOs; un comando citato non apre nulla', () => {
    expect(decide({ tipo: 'chiarimento', frase: 'annulla l\'ordine a Bianchi', manca: 'comando_citato' }, 'c\'è scritto annulla l\'ordine a Bianchi', ctx(), ic, false))
      .toEqual({ kind: 'clarify', question: expect.stringMatching(/riportando un messaggio/u) });
  });
  it('«risposta» senza una domanda aperta: il percorso di sempre', () => {
    expect(decide({ tipo: 'risposta', frase: '', manca: 'nessuno' }, 'Bianchi', ctx(), ic, false)).toEqual({ kind: 'fallback', reason: 'risposta_senza_domanda' });
  });
  it('se l\'interprete capisce già la stessa consultazione, vale la sua lettura (più ricca della forma)', () => {
    const direct = interpret('quanto burro ho?', ic);
    const d = decide({ tipo: 'consultazione', frase: 'cosa è sotto scorta?', manca: 'nessuno' }, 'quanto burro ho?', ctx(), ic, false, direct);
    expect(d.kind === 'present' && d.outcomes).toEqual(direct);
  });
});

describe('configurazione', () => {
  it('ibrida con Claude configurato, disattivabile e con scadenza breve', () => {
    expect(claudeDepsFromEnv({} as NodeJS.ProcessEnv).textMode).toBe('off');
    expect(claudeDepsFromEnv({ CHANNEL_PHRASE_PROVIDER: 'claude' } as NodeJS.ProcessEnv).textMode).toBe('hybrid');
    expect(claudeDepsFromEnv({ CHANNEL_PHRASE_PROVIDER: 'claude', CHANNEL_TEXT_AI: 'off' } as NodeJS.ProcessEnv).textMode).toBe('off');
    expect(claudeDepsFromEnv({ CHANNEL_TEXT_AI: 'haiku_sonnet' } as NodeJS.ProcessEnv).textMode).toBe('haiku_sonnet');
    expect(claudeDepsFromEnv({ CHANNEL_TEXT_AI: 'tutto' } as NodeJS.ProcessEnv).textMode).toBe('off');
    expect(claudeDepsFromEnv({} as NodeJS.ProcessEnv).textTimeoutMs).toBe(6000);
  });
  it('l\'interpretazione salvata vale solo per lo stesso testo e la stessa modalità', () => {
    const saved = { understand: { of: phraseKey('Quanto burro ho?'), mode: 'sonnet', route: 'deep', reasons: ['modalita'], calls: [], reply: null, by: null } };
    expect(storedUnderstanding(saved, 'Quanto burro ho?', 'sonnet')).not.toBeNull();
    expect(storedUnderstanding(saved, 'Quanto burro ho?', 'haiku_sonnet')).toBeNull();
    expect(storedUnderstanding(saved, 'quanta farina ho?', 'sonnet')).toBeNull();
  });
});
