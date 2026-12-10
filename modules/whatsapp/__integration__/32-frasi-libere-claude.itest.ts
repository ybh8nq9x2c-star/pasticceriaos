// Frasi libere e foto con Claude, attraverso il MOTORE vero sullo stack locale. Il modello è finto e CONTA le chiamate:
// qui si prova ciò che BakeryOs fa della sua uscita (e ciò che non le lascia fare), non la qualità del modello, che si
// misura a parte con chiamate vere (scripts/channel-ai/bench). Solo dati sintetici @example.test.
import { beforeAll, describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { claudeDepsFromEnv, type ClaudeDeps } from '../claude';
import { PHRASE_PROMPT } from '../phrase';
import { MIMO_PROMPT } from '../mimo';
import { HELP } from '../render';
import { body, count, createWorld, stockOf, verbId, type World } from './world';

interface Fake { deps: ClaudeDeps; calls: Anthropic.MessageCreateParamsNonStreaming[]; next: (reply: object | 'timeout') => void }

function fake(model = 'claude-sonnet-5-5', extra: Partial<ClaudeDeps> = {}, delayMs = 0): Fake {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const queue: (object | 'timeout')[] = [];
  const deps: ClaudeDeps = {
    ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), phraseProvider: 'claude', phraseModel: model, ...extra,
    create: async (request) => {
      calls.push(request);
      const reply = queue.shift();
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (!reply) throw new Error('nessuna risposta preparata');
      if (reply === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      return {
        id: 'msg_sintetico', type: 'message', role: 'assistant', model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: JSON.stringify(reply), citations: null }], usage: { input_tokens: 1000, output_tokens: 50 },
      } as unknown as Anthropic.Message;
    },
  };
  return { deps, calls, next: (reply) => { queue.push(reply); } };
}

const eventOf = async (world: World, wamid: string) => {
  const { data, error } = await world.db.from('whatsapp_events').select('id, status, transcript').eq('wamid', wamid).single();
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; transcript: Record<string, unknown> | null };
};
const show = (label: string, text: string) => { console.info(`\n── ${label} ──\n${text}\n── fine ──`); };

describe('frasi libere con Claude', () => {
  let w: World;
  let ai: Fake;
  beforeAll(async () => { w = await createWorld('frasi'); });
  const fresh = () => { ai = fake(); w.chat.claude = ai.deps; };

  it('spento (nessuna variabile del canale): la frase persa riceve l\'aiuto di oggi, zero chiamate', async () => {
    w.chat.claude = undefined;
    expect(body(await w.chat.say('fammi vedere entrate e uscite del burro'))).toBe(HELP);
  });

  it('richieste già riconosciute: percorso diretto, zero chiamate, anche «chi ha mandato l\'ordine?»', async () => {
    fresh();
    const stock = body(await w.chat.say('Quanto farina ho?'));
    expect(stock).toContain('Farina 00');
    const who = body(await w.chat.say('chi ha mandato l\'ordine?'));
    expect(who).not.toBe(HELP);
    const proposals = await count(w, 'whatsapp_proposals');
    expect(body(await w.chat.say('Con gli ingredienti che ho che ricette posso fare?'))).not.toBe(HELP);
    expect(await count(w, 'whatsapp_proposals')).toBe(proposals);
    expect(ai.calls).toHaveLength(0);
  });

  it('parafrasi persa → una chiamata con il SOLO testo → la consultazione di sempre', async () => {
    fresh();
    ai.next({ tipo: 'domanda', frase: 'movimenti del burro' });
    const said = 'fammi vedere entrate e uscite del burro';
    const reply = body(await w.chat.say(said));
    show('parafrasi persa', reply);
    expect(reply).toContain('Ho capito: «movimenti del burro»');
    expect(reply).toContain('Burro');
    expect(reply).toContain('12');
    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0].system).toBe(PHRASE_PROMPT);
    expect(ai.calls[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text: said }] }]);
    // Nulla della pasticceria o della persona nella richiesta.
    const sent = JSON.stringify(ai.calls[0]);
    for (const secret of [w.orgId, w.ownerId, w.email, 'Bianchi', 'Molino']) expect(sent).not.toContain(secret);
  });

  it('operazione in parole libere → anteprima e pulsante: nulla si scrive senza conferma', async () => {
    fresh();
    ai.next({ tipo: 'operazione', frase: 'ho contato 8 kg di mandorle' });
    const before = await stockOf(w, w.ingredients.mandorle);
    const out = await w.chat.say('le mandorle in magazzino sono 8 kg, le ho appena pesate');
    show('operazione libera', body(out));
    expect(body(out)).toContain('Ho capito: «ho contato 8 kg di mandorle»');
    expect(before).toBe(5);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
    const receipt = body(await w.chat.tap(verbId(out, 'confirm')));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
    expect(receipt).not.toBe(HELP);
    expect(ai.calls).toHaveLength(1);
  });

  it('una domanda che il modello scambia per un\'operazione non apre nessuna proposta', async () => {
    fresh();
    const proposals = await count(w, 'whatsapp_proposals');
    ai.next({ tipo: 'operazione', frase: 'invia l\'ordine a Bianchi' });
    expect(body(await w.chat.say('la merce di Bianchi è stata caricata?'))).toBe(HELP);
    // Anche se il modello la chiama «domanda» ma la riscrive come un comando.
    ai.next({ tipo: 'domanda', frase: 'prenota crostate per sabato a nome Rossi' });
    expect(body(await w.chat.say('le crostate di Rossi per sabato sono segnate?'))).toBe(HELP);
    expect(await count(w, 'whatsapp_proposals')).toBe(proposals);
    expect(ai.calls).toHaveLength(2);
  });

  it('quantità o prodotto che la persona non ha scritto: la frase si scarta, risposta di oggi', async () => {
    fresh();
    const proposals = await count(w, 'whatsapp_proposals');
    ai.next({ tipo: 'operazione', frase: 'sono arrivati 8 kg di burro' });
    expect(body(await w.chat.say('è passato il corriere con il burro'))).toBe(HELP);
    ai.next({ tipo: 'domanda', frase: 'quanto burro mi resta?' });
    expect(body(await w.chat.say('fammi un quadro delle giacenze'))).toBe(HELP);
    expect(await count(w, 'whatsapp_proposals')).toBe(proposals);
  });

  it('non pertinente, errore tecnico, frase ancora non capita: risposta di oggi, nessun effetto', async () => {
    fresh();
    ai.next({ tipo: 'non_pertinente', frase: '' });
    expect(body(await w.chat.say('oggi qui diluvia da matti'))).toBe(HELP);
    ai.next('timeout');
    expect(body(await w.chat.say('oggi qui grandina da matti'))).toBe(HELP);
    ai.next({ tipo: 'domanda', frase: 'da matti qui oggi' });
    expect(body(await w.chat.say('qui oggi nevica da matti'))).toBe(HELP);
    expect(ai.calls).toHaveLength(3);
  });

  it('riconsegna dello stesso messaggio: una sola chiamata, la risposta è quella memorizzata', async () => {
    fresh();
    ai.next({ tipo: 'domanda', frase: 'cosa è rimasto al banco?' });
    const message = w.chat.textMessage('in vetrina cosa c\'è ancora?');
    const first = body(await w.chat.deliver(message));
    expect(first).toContain('Ho capito: «cosa è rimasto al banco?»');
    expect(first).not.toContain('Non ho capito cosa fare');
    await w.chat.deliver(message);
    await w.chat.deliver(message);
    expect(ai.calls).toHaveLength(1);
    expect((await eventOf(w, message.wamid)).transcript?.rephrase).toMatchObject({ outcome: 'riformulata', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 50 });
  });

  it('riconsegna MENTRE il modello sta ancora rispondendo: una sola chiamata, una sola risposta', async () => {
    ai = fake('claude-sonnet-5-5', {}, 600); w.chat.claude = ai.deps;
    ai.next({ tipo: 'domanda', frase: 'cosa c\'è da decidere?' });
    ai.next({ tipo: 'domanda', frase: 'cosa c\'è da decidere?' });
    const message = w.chat.textMessage('c\'è qualcosa che aspetta una mia decisione?');
    const [one, two] = await Promise.all([w.chat.deliver(message), w.chat.deliver(message)]);
    expect(ai.calls).toHaveLength(1);
    expect([body(one), body(two)].filter((reply) => reply.includes('Ho capito:'))).toHaveLength(1);
  });

  it('consultazione arrivata da una riformulazione: sull\'evento restano il filo e la riformulazione, non il testo scritto', async () => {
    fresh();
    ai.next({ tipo: 'domanda', frase: 'cosa è sotto scorta?' });
    const said = 'fammi il punto sulle scorte';
    const message = w.chat.textMessage(said);
    expect(body(await w.chat.deliver(message))).toContain('Ho capito: «cosa è sotto scorta?»');
    const { transcript } = await eventOf(w, message.wamid);
    expect(Object.keys(transcript ?? {}).sort()).toEqual(['rephrase', 'topic']);
    expect(JSON.stringify(transcript)).not.toContain(said);
    expect((transcript?.rephrase as { of: string }).of).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('rielaborazione dopo un\'interruzione (evento fermo da oltre due minuti): la riformulazione salvata si riusa', async () => {
    fresh();
    ai.next({ tipo: 'domanda', frase: 'piano di domani' });
    const message = w.chat.textMessage('che programma abbiamo per domani?');
    await w.chat.deliver(message);
    const event = await eventOf(w, message.wamid);
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const { error } = await w.db.from('whatsapp_events').update({ status: 'received', created_at: old, processed_at: old, reply: null, reply_sent: false }).eq('id', event.id);
    expect(error).toBeNull();
    const again = body(await w.chat.deliver(message));
    expect(again).toContain('Ho capito: «piano di domani»');
    expect(again).not.toContain('Non ho capito cosa fare');
    expect(ai.calls).toHaveLength(1);
  });

  it('un vocale trascritto (MiMo, come oggi) passa dallo stesso riconoscimento', async () => {
    fresh();
    ai.next({ tipo: 'domanda', frase: 'riepilogo della giornata' });
    const mimoBefore = w.chat.mimoCalls;
    const reply = body(await w.chat.voice({ text: 'fammi il resoconto della giornata' }));
    show('vocale', reply);
    expect(reply).toContain('Ho sentito: «fammi il resoconto della giornata»');
    expect(reply).toContain('Ho capito: «riepilogo della giornata»');
    expect(reply).toContain('Magazzino');
    expect(w.chat.mimoCalls).toBe(mimoBefore + 1);
    expect(ai.calls).toHaveLength(1);
    // Al modello delle frasi va il testo trascritto, non l'audio.
    expect(JSON.stringify(ai.calls[0])).not.toContain('audio');
  });

  it('chi è in attesa di una risposta («quante infornate?») non passa dal modello', async () => {
    fresh();
    const asked = body(await w.chat.say('domani facciamo 20 crostate'));
    expect(asked).not.toBe(HELP);
    const reply = body(await w.chat.say('boh vedi tu come ti pare meglio'));
    expect(reply).toContain('Non ho capito la risposta');
    expect(ai.calls).toHaveLength(0);
    await w.chat.say('annulla');
  });
});

describe('foto dei DDT con Claude al posto di MiMo', () => {
  let w: World;
  beforeAll(async () => { w = await createWorld('fotoclaude'); });
  const ddt = { text: 'DDT n. 77 del 09/12/2026\nBianchi Latticini\nBurro 12,5 kg\nLatte intero 6 l', issues: [], status: 'leggibile' };

  it('provider scelto: la foto va a Claude (stesso incarico), MiMo non viene chiamato, la misura porta il modello', async () => {
    const ai = fake('claude-sonnet-5-5', { phraseProvider: 'off', photoProvider: 'claude', photoModel: 'claude-sonnet-5-5' });
    w.chat.claude = ai.deps;
    ai.next(ddt);
    const mimoBefore = w.chat.mimoCalls;
    const first = w.chat.photoMessage(null);
    const reply = body(await w.chat.deliver(first));
    show('foto con Claude', reply);
    expect(reply).toContain('DDT n. 77');
    expect(w.chat.mimoCalls).toBe(mimoBefore);
    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0].system).toBe(MIMO_PROMPT);
    const content = ai.calls[0].messages[0].content as Anthropic.ContentBlockParam[];
    expect(content.map((block) => block.type)).toEqual(['image', 'text']);
    const { data } = await w.db.from('whatsapp_ai_calls').select('model, mode, outcome, input_tokens, output_tokens, cost').eq('organization_id', w.orgId).order('created_at', { ascending: false }).limit(1).single();
    expect(data).toMatchObject({ model: 'claude-sonnet-5-5', mode: 'immagine', outcome: 'leggibile', input_tokens: 1000, output_tokens: 50 });
    expect(Number((data as { cost: number }).cost)).toBeCloseTo((1000 * 2 + 50 * 10) / 1e6, 8);

    // La stessa consegna di nuovo, e la stessa foto in un messaggio nuovo: nessuna seconda lettura pagata.
    await w.chat.deliver(first);
    const bytes = w.chat.media.get(first.media!.id)!.bytes;
    await w.chat.photo(null, null, bytes);
    expect(ai.calls).toHaveLength(1);
    expect(w.chat.mimoCalls).toBe(mimoBefore);
  });

  it('provider scelto ma senza chiave: «lettura non attiva», nessun ripiego silenzioso su MiMo', async () => {
    w.chat.claude = { ...claudeDepsFromEnv({ CHANNEL_PHOTO_PROVIDER: 'claude' } as unknown as NodeJS.ProcessEnv) };
    const mimoBefore = w.chat.mimoCalls;
    const reply = body(await w.chat.photo(null));
    expect(reply).toContain('non è attiva');
    expect(w.chat.mimoCalls).toBe(mimoBefore);
  });

  it('provider predefinito (MiMo): le foto restano a MiMo anche con le frasi su Claude', async () => {
    const ai = fake();
    w.chat.claude = ai.deps;
    const mimoBefore = w.chat.mimoCalls;
    await w.chat.photo({ text: ddt.text });
    expect(w.chat.mimoCalls).toBe(mimoBefore + 1);
    expect(ai.calls).toHaveLength(0);
  });

  it('i vocali restano a MiMo anche con le foto su Claude', async () => {
    const ai = fake('claude-sonnet-5-5', { phraseProvider: 'off', photoProvider: 'claude' });
    w.chat.claude = ai.deps;
    const mimoBefore = w.chat.mimoCalls;
    await w.chat.voice({ text: 'quanto burro mi resta' });
    expect(w.chat.mimoCalls).toBe(mimoBefore + 1);
    expect(ai.calls).toHaveLength(0);
  });
});
