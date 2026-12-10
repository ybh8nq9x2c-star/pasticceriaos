// La conversazione dell'agente nel sito: dagli eventi ai messaggi del pannello, e il giorno di riferimento.
import { describe, expect, it } from 'vitest';
import { interpret } from '../interpret';
import { checkContextDay, threadMessages, type ThreadEvent } from '../web-thread';
import { CTX } from './fixtures';

const U = '11111111-1111-4111-8111-111111111111';
const event = (n: number, part: Partial<ThreadEvent>): ThreadEvent => ({
  id: `e${n}`, wamid: `web:${U}:00000000-0000-4000-8000-00000000000${n}`, kind: 'text', status: 'done', transcript: null, reply: null,
  created_at: `2026-12-02T08:0${n}:00Z`, ...part,
});

describe('conversazione del pannello', () => {
  it('testo, risposta con pulsanti, tocco con il titolo del pulsante com\'era nella risposta', () => {
    const { messages, pending } = threadMessages([
      event(1, {
        transcript: { acquired: { caption: null, filename: null, text: 'domani 40 brioche' } },
        reply: [{ type: 'buttons', body: '*Piano di domani*\nBrioche 2 dosi', buttons: [{ id: 'p:abc:1:confirm', title: 'Conferma' }, { id: 'p:abc:1:cancel', title: 'Annulla' }] }],
      }),
      event(2, { kind: 'button', transcript: { acquired: { caption: null, filename: null, buttonId: 'p:abc:1:confirm' } }, reply: [{ type: 'text', body: 'Fatto.' }] }),
    ]);
    expect(pending).toBe(false);
    expect(messages.map((m) => [m.from, m.body])).toEqual([
      ['me', 'domani 40 brioche'], ['agent', '*Piano di domani*\nBrioche 2 dosi'], ['me', 'Conferma'], ['agent', 'Fatto.'],
    ]);
    expect(messages[1].buttons).toEqual([{ id: 'p:abc:1:confirm', title: 'Conferma' }, { id: 'p:abc:1:cancel', title: 'Annulla' }]);
    expect(messages[0].clientId).toBe('00000000-0000-4000-8000-000000000001');
    expect(new Set(messages.map((m) => m.key)).size).toBe(messages.length);
  });

  it('un allegato in lettura: nome del file, didascalia e stato «in preparazione»', () => {
    const { messages, pending } = threadMessages([
      event(1, { kind: 'document', status: 'received', transcript: { acquired: { caption: 'è arrivato tutto', filename: 'ddt-12.pdf' } } }),
    ]);
    expect(pending).toBe(true);
    expect(messages[0]).toMatchObject({ from: 'me', kind: 'document', attachment: 'ddt-12.pdf', body: 'è arrivato tutto' });
    expect(messages[1]).toMatchObject({ from: 'agent', state: 'pending' });
    expect(messages[1].body).toContain('non esegue nessuna operazione');
  });

  it('un tentativo fallito senza risposta si dichiara; un tocco di un pulsante sconosciuto non mostra l\'id', () => {
    const { messages } = threadMessages([
      event(1, { status: 'failed', transcript: { acquired: { caption: null, filename: null, text: 'ciao' } } }),
      event(2, { kind: 'button', transcript: { acquired: { caption: null, filename: null, buttonId: 'p:zzz:1:confirm' } } }),
    ]);
    expect(messages[1]).toMatchObject({ from: 'agent', state: 'failed' });
    expect(messages[2].body).toBe('Scelta dal pulsante');
    expect(JSON.stringify(messages)).not.toContain('p:zzz');
  });

  it('contenuti inattesi nella risposta salvata non rompono il pannello', () => {
    const { messages } = threadMessages([event(1, { reply: [null, 'x', { type: 'text' }, { type: 'buttons', body: 'ok', buttons: [{ id: 1 }] }] as unknown[] })]);
    expect(messages.filter((m) => m.from === 'agent')).toEqual([expect.objectContaining({ body: 'ok' })]);
  });
});

describe('giorno di riferimento della pagina «Domani»', () => {
  it('vale solo se è ancora domani a Roma; altrimenti torna il giorno corretto e nulla si acquisisce', () => {
    expect(checkContextDay(null, '2026-12-02')).toEqual({ ok: true, day: null });
    expect(checkContextDay({ page: 'domani', day: '2026-12-03' }, '2026-12-02')).toEqual({ ok: true, day: '2026-12-03' });
    // Pannello aperto prima di mezzanotte, messaggio mandato dopo: il «domani» della pagina è ormai oggi.
    expect(checkContextDay({ page: 'domani', day: '2026-12-03' }, '2026-12-03')).toEqual({ ok: false, day: '2026-12-04' });
    // Un giorno scelto dal browser non passa.
    expect(checkContextDay({ page: 'domani', day: '2027-01-01' }, '2026-12-02')).toEqual({ ok: false, day: '2026-12-03' });
    expect(checkContextDay({ page: 'domani', day: '2026-12-31' }, '2026-12-31')).toEqual({ ok: false, day: '2027-01-01' });
  });
});

describe('il giorno della pagina nell\'interprete (defaultDay)', () => {
  const DAY = '2026-12-03';
  const web = (text: string) => interpret(text, { ...CTX, defaultDay: DAY });
  const plain = (text: string) => interpret(text, CTX);
  const date = (o: unknown) => (o as { draft?: { payload?: { date?: string; planDate?: string } } }).draft?.payload;

  it('senza giorno nella frase, piano fabbisogno e ritiri usano quello della pagina', () => {
    expect(date(web('cosa c\'è in piano?')[0])).toMatchObject({ date: DAY });
    expect(date(web('mi bastano gli ingredienti per il piano?')[0])).toMatchObject({ date: DAY });
    expect(date(web('ho coperto tutti i ritiri?')[0])).toMatchObject({ date: DAY });
    expect(web('facciamo 40 brioche')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set', payload: { planDate: DAY } } });
  });

  it('«riesco a fare 60 brioche e 3 crostate?» dalla pagina è la simulazione di domani, come scrivendo «per domani»; senza pagina resta la copertura', () => {
    // Stesso esito, parola per parola, di chi in Telegram scrive il giorno.
    expect(web('riesco a fare 60 brioche e 3 crostate?')).toEqual(plain('per domani riesco a fare 60 brioche e 3 crostate?'));
    expect(web('riesco a fare 60 brioche?')).toEqual(plain('per domani riesco a fare 60 brioche?'));
    expect(JSON.stringify(web('riesco a fare 60 brioche?'))).toContain(DAY);
    expect((plain('riesco a fare 60 brioche e 3 crostate?')[0] as { draft: { actionId: string } }).draft.actionId).toBe('production.coverage');
  });

  it('una data scritta prevale sul giorno della pagina', () => {
    expect(date(web('cosa facciamo oggi?')[0])).toMatchObject({ date: CTX.today });
    expect(web('per oggi riesco a fare 60 brioche?')).toEqual(plain('per oggi riesco a fare 60 brioche?'));
    expect(JSON.stringify(web('per oggi riesco a fare 60 brioche?'))).not.toContain(DAY);
    expect(web('venerdì facciamo 40 brioche')[0]).toMatchObject({ draft: { payload: { planDate: '2026-12-04' } } });
  });

  it('ciò che non è pianificazione resta su oggi: vendite, sfornate, piano completato, giacenze', () => {
    for (const text of ['ho venduto 12 brioche', 'ho sfornato 40 brioche', 'piano completato', 'quanto burro mi resta?', 'buttati 2 kg di burro']) {
      expect(web(text), text).toEqual(plain(text));
    }
  });

  it('senza giorno della pagina nulla cambia (Telegram e WhatsApp)', () => {
    for (const text of ['cosa c\'è in piano?', 'facciamo 40 brioche', 'ho coperto tutti i ritiri?', 'riesco a fare 60 brioche?']) {
      expect(interpret(text, { ...CTX, defaultDay: null }), text).toEqual(plain(text));
    }
  });
});

describe('parole del canale nel pannello', () => {
  it('«WhatsApp» diventa «la chat», a inizio riga e dentro una frase; il resto non cambia', async () => {
    const { forSite } = await import('../web-thread');
    expect(forSite('Da WhatsApp non si modificano le impostazioni.')).toBe("Dalla chat con l'agente non si modificano le impostazioni.");
    expect(forSite('Sul documento leggo «X», che non è tra i tuoi fornitori. Da WhatsApp non si possono aggiungere nuovi fornitori: scrivimi il nome.'))
      .toBe("Sul documento leggo «X», che non è tra i tuoi fornitori. Dalla chat con l'agente non si possono aggiungere nuovi fornitori: scrivimi il nome.");
    expect(forSite('Non riesco a scaricare il file da WhatsApp: rimandamelo.')).toBe('Non riesco a scaricare il file dalla chat: rimandamelo.');
    expect(forSite('Burro: 12 kg in magazzino.')).toBe('Burro: 12 kg in magazzino.');
  });
});

