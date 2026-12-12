// Rilascio di Claude sul canale: le tre prove dall'ingresso Telegram (`handleTelegramUpdate`), con il modello FINTO che
// conta le chiamate e risponde con la risposta salvata di Sonnet nel banco a pagamento (reports/channel-ai). Nessuna
// chiamata vera. Solo dati sintetici @example.test.
//   1. «Quanto burro ho?» → Haiku interpreta e BakeryOS legge;
//   2. «Quanto è uscito di tasca questo mese?» (prima: l'aiuto generico) → una chiamata a Haiku → la spesa del mese;
//   3. foto di un DDT → il provider foto configurato (Claude); la riconsegna dello stesso aggiornamento non la rilegge;
//      il vocale resta a MiMo.
import { beforeAll, describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { claudeDepsFromEnv, type ClaudeDeps } from '../claude';
import { MIMO_PROMPT } from '../mimo';
import { DEEP_PROMPT } from '../understand';
import { TelegramTestChat, tgText } from './telegram-chat';
import { createWorld, linkTelegramChat, png, type World } from './world';

const CHAT = 736_000_000 + Math.floor(Math.random() * 900_000);
const show = (said: string, text: string) => console.info(`\n── dialogo ──\n> ${said}\n< ${text}\n── fine ──`);

const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
const queue: object[] = [];
const claude: ClaudeDeps = {
  // Come in produzione dopo l'attivazione: testo su Haiku, foto su Sonnet.
  ...claudeDepsFromEnv({ CHANNEL_PHRASE_PROVIDER: 'claude', CHANNEL_PHRASE_MODEL: 'claude-sonnet-5-5', CHANNEL_PHOTO_PROVIDER: 'claude', CHANNEL_PHOTO_MODEL: 'claude-sonnet-5-5' } as unknown as NodeJS.ProcessEnv),
  create: async (request) => {
    calls.push(request);
    const reply = queue.shift();
    if (!reply) throw new Error('nessuna risposta preparata');
    return {
      id: 'msg_sintetico', type: 'message', role: 'assistant', model: request.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(reply), citations: null }], usage: { input_tokens: 1895, output_tokens: 34 },
    } as unknown as Anthropic.Message;
  },
};

let w: World;
let tg: TelegramTestChat;

describe('Telegram con Claude Sonnet 5.5 per le foto, MiMo per i vocali', () => {
  beforeAll(async () => {
    w = await createWorld('rilascio', { link: false });
    await linkTelegramChat(w, CHAT);
    tg = new TelegramTestChat(CHAT, w.chat);
    tg.claude = claude;
  });

  it('«Quanto burro ho?»: Haiku interpreta, il gestionale legge', async () => {
    const [before, mimo] = [calls.length, w.chat.mimoCalls];
    queue.push({ tipo: 'consultazione', frase: 'quanto burro ho?', manca: 'nessuno' });
    const text = tgText(await tg.say('Quanto burro ho?'));
    show('Quanto burro ho?', text);
    expect(text).toContain('Burro');
    expect(text).toContain('12');
    expect(calls.length).toBe(before + 1);
    expect(w.chat.mimoCalls).toBe(mimo);
  });

  it('«Quanto è uscito di tasca questo mese?»: una chiamata a Haiku → la spesa del mese', async () => {
    const before = calls.length;
    queue.push({ tipo: 'consultazione', frase: 'quanto abbiamo speso questo mese?', manca: 'nessuno' });
    const said = 'Quanto è uscito di tasca questo mese?';
    const text = tgText(await tg.say(said));
    show(said, text);
    expect(text).not.toMatch(/Non ho capito\. Prova così/u);
    expect(text).toMatch(/spes/iu);
    expect(calls.length).toBe(before + 1);
    expect(calls[before].model).toBe('claude-haiku-5-5');
    expect(calls[before].system).toBe(DEEP_PROMPT);
    const prompt = JSON.stringify(calls[before].messages);
    expect(prompt).toContain(said);
    expect(prompt).not.toContain('12 kg');
    expect(prompt).not.toContain(w.orgId);
    const { data } = await w.db.from('whatsapp_events').select('transcript').eq('organization_id', w.orgId).eq('kind', 'text').order('created_at', { ascending: false }).limit(1).single();
    expect(data?.transcript).toMatchObject({
      understand: { mode: 'haiku', decision: 'present', by: 'claude-haiku-5-5' },
    });
  });

  it('foto di un DDT: la legge Claude (Sonnet), non MiMo; la riconsegna dello stesso aggiornamento non la rilegge', async () => {
    const [before, mimo] = [calls.length, w.chat.mimoCalls];
    queue.push({ text: 'DDT n. 88 del 09/12/2026\nBianchi Latticini\nBurro 12,5 kg\nLatte intero 6 l', issues: [], status: 'leggibile' });
    const media = w.chat.photoMessage(null, null, png(Math.floor(Math.random() * 1e6))).media!;
    const update = tg.message({ photo: [{ file_id: media.id, width: 960, height: 1280, file_size: 900 }] });
    const first = tgText(await tg.deliver(update));
    show('(foto DDT)', first);
    expect(first).toContain('DDT n. 88');
    expect(calls.length).toBe(before + 1);
    expect(calls[before].model).toBe('claude-sonnet-5-5');
    expect(calls[before].system).toBe(MIMO_PROMPT);
    expect(w.chat.mimoCalls).toBe(mimo);
    const again = await tg.deliver(update);
    await tg.deliver(update);
    show('(stessa foto, riconsegnata due volte)', tgText(again));
    expect(calls.length).toBe(before + 1);
    expect(w.chat.mimoCalls).toBe(mimo);
    const { data } = await w.db.from('whatsapp_ai_calls').select('model, mode, outcome').eq('organization_id', w.orgId).eq('mode', 'immagine');
    expect(data).toEqual([{ model: 'claude-sonnet-5-5', mode: 'immagine', outcome: 'leggibile' }]);
  });

  it('il vocale resta a MiMo per la trascrizione', async () => {
    const [before, mimo] = [calls.length, w.chat.mimoCalls];
    queue.push({ tipo: 'consultazione', frase: 'quanto burro mi resta', manca: 'nessuno' });
    const replies = await tg.voice({ text: 'quanto burro mi resta' });
    show('(vocale) quanto burro mi resta', tgText(replies));
    expect(w.chat.mimoCalls).toBe(mimo + 1);
    expect(calls.length).toBe(before + 1);
    expect(tgText(replies)).toContain('Burro');
  });
});
