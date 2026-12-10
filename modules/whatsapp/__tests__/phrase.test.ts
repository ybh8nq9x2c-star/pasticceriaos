// Frasi libere e Claude per il canale: forme, controlli in codice, confine dei provider. Nessuna chiamata di rete.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { interpret } from '../interpret';
import { CLAUDE_PRICES, claudeCost, claudeDepsFromEnv, isPhraseActive, photoGoesToClaude, transcribePhoto, type ClaudeCreate, type ClaudeDeps } from '../claude';
import { MIMO_PROMPT } from '../mimo';
import { FORMS, PHRASE_PROMPT, checkPhrase, keepsQuestion, looksLikeQuestion, phraseKey, rephrase, storedPhrase } from '../phrase';
import { isAiImportAvailable } from '@/modules/recipe-import/ai/provider';
import { signature } from './outcome-signature';
import { CTX } from './fixtures';

const message = (text: string, extra: Partial<Anthropic.Message> = {}): Anthropic.Message => ({
  id: 'msg_sintetico', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', stop_sequence: null,
  content: [{ type: 'text', text, citations: null }],
  usage: { input_tokens: 900, output_tokens: 40 },
  ...extra,
} as unknown as Anthropic.Message);

function deps(reply: (body: Anthropic.MessageCreateParamsNonStreaming) => Anthropic.Message | Promise<Anthropic.Message>, extra: Partial<ClaudeDeps> = {}) {
  const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const create: ClaudeCreate = async (body) => { seen.push(body); return reply(body); };
  const d: ClaudeDeps = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), phraseProvider: 'claude', photoProvider: 'claude', create, ...extra };
  return { d, seen };
}
const says = (tipo: string, frase: string) => () => message(JSON.stringify({ tipo, frase }));

describe('forme del prompt', () => {
  it('ogni forma è riconosciuta dall\'interprete: nessuna finisce nell\'aiuto generico', () => {
    for (const form of FORMS) {
      const signatures = interpret(form.example, CTX).map(signature);
      expect(signatures, form.example).not.toContain('help');
      expect(signatures.length, form.example).toBeGreaterThan(0);
      // Le forme delle domande sono letture (o la simulazione del piano, che è una risposta con il suo calcolo).
      if (form.kind === 'domanda') expect(keepsQuestion(interpret(form.example, CTX)), form.example).toBe(true);
    }
  });

  it('il prompt elenca tutte le forme e non contiene dati della pasticceria', () => {
    for (const form of FORMS) expect(PHRASE_PROMPT).toContain(form.form);
    for (const name of [...CTX.catalog.ingredients, ...CTX.catalog.suppliers].map((r) => r.name)) expect(PHRASE_PROMPT).not.toContain(name);
  });
});

describe('controlli sulla frase riscritta', () => {
  it('accetta parole del messaggio e parole delle forme', () => {
    expect(checkPhrase('mi dici un po\' quanta farina c\'è ancora in magazzino', 'quanto farina mi resta?')).toBeNull();
    expect(checkPhrase('ci sono arrivati 8 kg di buro dal fornitore', 'sono arrivati 8 kg di buro')).toBeNull();
  });

  it('una cifra, un numero a parole, un\'unità o un giorno che la persona non ha scritto: scartata', () => {
    expect(checkPhrase('ci è arrivato del burro', 'sono arrivati 8 kg di burro')).toBe('aggiunta:cifra');
    expect(checkPhrase('ci sono arrivati otto chili di burro', 'sono arrivati 8 kg di burro')).toBe('aggiunta:cifra');
    expect(checkPhrase('mettimi in piano 40 brioche', 'domani 40 brioche')).toBe('aggiunta:dato');
    expect(checkPhrase('ordinami il burro da Bianchi', 'ordina dieci chili di burro da Bianchi')).toBe('aggiunta:dato');
  });

  it('un prodotto che la persona non ha nominato: scartata', () => {
    expect(checkPhrase('quanto ne ho ancora?', 'quanto burro mi resta?')).toBe('parola_estranea');
    expect(checkPhrase('ci sono arrivati 8 kg di buro', 'sono arrivati 8 kg di burro')).toBe('parola_estranea');
  });

  it('una negazione o un dubbio non si aggiungono e non si perdono; una cifra scritta resta', () => {
    expect(checkPhrase('non ordinare il burro da Bianchi', 'ordina burro da Bianchi')).toBe('senso_perso');
    expect(checkPhrase('forse domani 40 brioche', 'domani 40 brioche')).toBe('senso_perso');
    expect(checkPhrase('è arrivata farina, 2 kg', 'sono arrivati 2 kg di farina senza ordine')).toBe('aggiunta:senso');
    expect(checkPhrase('sono arrivati 8 kg di burro e 3 di farina', 'sono arrivati 8 kg di burro')).toBe('cifra_persa');
  });

  it('riconosce una domanda dal punto interrogativo o da come comincia', () => {
    for (const q of ['chi ha mandato l\'ordine', 'sai dirmi se è arrivato il burro', 'è già arrivato il burro?', 'Quanto ne abbiamo ordinato']) expect(looksLikeQuestion(q), q).toBe(true);
    for (const s of ['ci sono arrivati 8 kg di burro', 'mettimi in piano 40 brioche per domani']) expect(looksLikeQuestion(s), s).toBe(false);
  });

  it('una domanda non apre proposte, tranne la simulazione del piano', () => {
    expect(keepsQuestion(interpret('stato degli ordini', CTX))).toBe(true);
    expect(keepsQuestion(interpret('per domani riesco a fare 60 brioche?', CTX))).toBe(true);
    expect(keepsQuestion(interpret('invia l\'ordine a Bianchi', CTX))).toBe(false);
    expect(keepsQuestion(interpret('sono arrivati 8 kg di burro', CTX))).toBe(false);
  });
});

describe('riformulazione', () => {
  it('al modello va solo il testo del messaggio, con il prompt fisso e lo schema chiuso', async () => {
    const { d, seen } = deps(says('domanda', 'quanto farina mi resta?'));
    const out = await rephrase('quanta farina c\'è ancora?', d);
    expect(out).toMatchObject({ outcome: 'riformulata', kind: 'domanda', phrase: 'quanto farina mi resta?', model: 'claude-sonnet-5-5', inputTokens: 900, outputTokens: 40 });
    expect(out.cost).toBeCloseTo((900 * 2 + 40 * 10) / 1e6, 10);
    expect(seen).toHaveLength(1);
    expect(seen[0].system).toBe(PHRASE_PROMPT);
    expect(seen[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'quanta farina c\'è ancora?' }] }]);
    expect(seen[0].tools).toBeUndefined();
    expect(seen[0].output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
  });

  it('non pertinente, scartata dai controlli, rifiuto, troncata, JSON non valido, errore di rete: mai una frase da rileggere', async () => {
    expect(await rephrase('che tempo fa?', deps(says('non_pertinente', '')).d)).toMatchObject({ outcome: 'non_pertinente', phrase: null });
    expect(await rephrase('ci è arrivato del burro', deps(says('operazione', 'sono arrivati 8 kg di burro')).d)).toMatchObject({ outcome: 'scartata', rejected: 'aggiunta:cifra' });
    expect(await rephrase('x y z', deps(() => message('', { stop_reason: 'refusal' })).d)).toMatchObject({ outcome: 'errore_tecnico', rejected: 'rifiuto' });
    expect(await rephrase('x y z', deps(() => message('{"tipo":"dom', { stop_reason: 'max_tokens' })).d)).toMatchObject({ outcome: 'errore_tecnico', rejected: 'troncata' });
    expect(await rephrase('x y z', deps(() => message('certo! ecco')).d)).toMatchObject({ outcome: 'errore_tecnico', rejected: 'risposta_non_valida' });
    expect(await rephrase('x y z', deps(() => { throw new Error('rete'); }).d)).toMatchObject({ outcome: 'errore_tecnico', rejected: 'rete', inputTokens: null, cost: null });
  });

  it('la riformulazione salvata vale solo per lo stesso testo', () => {
    const record = { outcome: 'riformulata', kind: 'domanda', phrase: 'quanto farina mi resta?', model: 'claude-sonnet-5-5', inputTokens: 1, outputTokens: 1, latencyMs: 5, cost: 0, of: phraseKey('quanta farina c\'è?') };
    expect(storedPhrase({ text: 'quanta farina c\'è?', rephrase: record }, 'quanta farina c\'è?')).toMatchObject({ phrase: 'quanto farina mi resta?' });
    expect(storedPhrase({ rephrase: record }, 'un altro testo')).toBeNull();
    expect(storedPhrase({ rephrase: { ...record, outcome: 'inventato' } }, 'quanta farina c\'è?')).toBeNull();
    expect(storedPhrase(null, 'x')).toBeNull();
  });
});

describe('foto con Claude', () => {
  const media = { mode: 'immagine' as const, bytes: Buffer.from('foto-sintetica'), mime: 'image/png' };
  const transcript = { text: 'DDT n. 12\nBurro | kg | 12,5', issues: [], status: 'leggibile' };

  it('stesso incarico di MiMo, solo la foto e la modalità, stesso JSON validato', async () => {
    const { d, seen } = deps(() => message(JSON.stringify(transcript), { usage: { input_tokens: 2000, output_tokens: 300 } } as Partial<Anthropic.Message>));
    const out = await transcribePhoto(media, d);
    expect(out).toMatchObject({ outcome: 'leggibile', transcript: { text: transcript.text } });
    expect(out.usage).toMatchObject({ inputTokens: 2000, outputTokens: 300 });
    expect(seen[0].system).toBe(MIMO_PROMPT);
    expect(seen[0].messages[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: media.bytes.toString('base64') } },
      { type: 'text', text: 'Modalità: immagine' },
    ]);
  });

  it('esiti tenuti distinti come per MiMo', async () => {
    const zone = { text: 'x', issues: [{ where: 'riga 2', kind: 'illeggibile', zone: 'non_indicata' }], status: 'parziale' };
    expect(await transcribePhoto(media, deps(() => message(JSON.stringify(zone))).d)).toMatchObject({ outcome: 'parziale', transcript: { issues: [{ zone: null }] } });
    expect(await transcribePhoto(media, deps(() => message(JSON.stringify({ text: '', issues: [], status: 'senza_contenuto_leggibile' }))).d)).toMatchObject({ outcome: 'senza_contenuto_leggibile' });
    expect(await transcribePhoto(media, deps(() => message('{"text":"DDT', { stop_reason: 'max_tokens' })).d)).toMatchObject({ outcome: 'troncata' });
    expect(await transcribePhoto(media, deps(() => message('non è json')).d)).toMatchObject({ outcome: 'errore_tecnico', reason: 'risposta_non_valida' });
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    expect(await transcribePhoto(media, deps(() => { throw timeout; }).d)).toMatchObject({ outcome: 'errore_tecnico', reason: 'timeout' });
    expect(await transcribePhoto(media, { ...claudeDepsFromEnv({ CHANNEL_PHOTO_PROVIDER: 'claude' } as unknown as NodeJS.ProcessEnv) })).toMatchObject({ outcome: 'errore_tecnico', reason: 'non_configurato' });
  });
});

describe('confine dei provider', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('senza variabili del canale tutto è spento e le foto restano a MiMo', () => {
    const d = claudeDepsFromEnv({} as NodeJS.ProcessEnv);
    expect(d).toMatchObject({ apiKey: undefined, phraseProvider: 'off', photoProvider: 'mimo', phraseModel: 'claude-sonnet-5-5', photoModel: 'claude-sonnet-5-5' });
    expect(isPhraseActive(d)).toBe(false);
    expect(photoGoesToClaude(d)).toBe(false);
  });

  it('ANTHROPIC_API_KEY (import ricette) non accende il canale, neppure con il provider scelto', () => {
    const d = claudeDepsFromEnv({ ANTHROPIC_API_KEY: 'chiave-di-un-altro-modulo', CHANNEL_PHRASE_PROVIDER: 'claude' } as unknown as NodeJS.ProcessEnv);
    expect(d.apiKey).toBeUndefined();
    expect(isPhraseActive(d)).toBe(false);
  });

  it('la chiave del canale non accende l\'import ricette', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('CHANNEL_ANTHROPIC_API_KEY', 'chiave-sintetica-del-canale');
    vi.stubEnv('CHANNEL_PHRASE_PROVIDER', 'claude');
    expect(isAiImportAvailable()).toBe(false);
    expect(isPhraseActive(claudeDepsFromEnv())).toBe(true);
  });

  it('la chiave da sola non accende nulla: frasi e foto si scelgono una per una', () => {
    const key = { CHANNEL_ANTHROPIC_API_KEY: 'chiave-sintetica' };
    expect(isPhraseActive(claudeDepsFromEnv(key as unknown as NodeJS.ProcessEnv))).toBe(false);
    const photo = claudeDepsFromEnv({ ...key, CHANNEL_PHOTO_PROVIDER: 'claude', CHANNEL_PHOTO_MODEL: 'claude-haiku-5-5' } as unknown as NodeJS.ProcessEnv);
    expect(photoGoesToClaude(photo)).toBe(true);
    expect(isPhraseActive(photo)).toBe(false);
    expect(photo.photoModel).toBe('claude-haiku-5-5');
  });

  it('costo dai token e dal listino; un modello fuori listino non ha un prezzo inventato', () => {
    expect(Object.keys(CLAUDE_PRICES).sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(claudeCost('claude-opus-5-5', 1_000_000, 1_000_000)).toBe(24);
    expect(claudeCost('modello-sconosciuto', 10, 10)).toBeNull();
    expect(claudeCost('claude-sonnet-5-5', null, 10)).toBeNull();
  });
});
