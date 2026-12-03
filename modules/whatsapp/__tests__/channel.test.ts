// Parti pure del canale: firma e payload Meta, richiesta e risposta MiMo,
// pulsanti, durata dei vocali, lingua.
import { describe, expect, it } from 'vitest';
import { opusSeconds } from '../audio';
import { PROTECTED_WORDS, buildVocabulary, correctWord, ofDate, onDate, tokenize } from '../language';
import { createTransport, outboundBody, parseWebhook, readBounded, sign, splitForDelivery, verifyChallenge, verifySignature, type MetaConfig } from '../meta';
import { MIMO_MODEL, MIMO_PROMPT, buildRequest, isMimoConfigured, outputBudget, parseTranscript, transcribe, type MimoDeps } from '../mimo';
import { buttonId, optionsMessage, parseButtonId, proposalMessage } from '../render';

const CONFIG: MetaConfig = {
  appSecret: 'segreto-sintetico', verifyToken: 'verifica-sintetica', accessToken: 'token-sintetico',
  phoneNumberId: '100000000000001', businessAccountId: '200000000000002', graphUrl: 'https://graph.example.test', graphVersion: 'v23.0',
} as MetaConfig;

const envelope = (message: Record<string, unknown>, over: { waba?: string; phoneId?: string; contact?: Record<string, unknown> } = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: over.waba ?? CONFIG.businessAccountId, changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { phone_number_id: over.phoneId ?? CONFIG.phoneNumberId, display_phone_number: '390000000000' },
    contacts: [over.contact ?? { wa_id: '393331234567', profile: { name: 'Titolare Sintetico' } }], messages: [message],
  } }] }],
});

describe('webhook Meta', () => {
  it('challenge: restituita solo con modalità e token giusti', () => {
    const ok = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': CONFIG.verifyToken, 'hub.challenge': '12345' });
    expect(verifyChallenge(ok, CONFIG)).toBe('12345');
    expect(verifyChallenge(new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'altro', 'hub.challenge': '1' }), CONFIG)).toBeNull();
    expect(verifyChallenge(new URLSearchParams({ 'hub.mode': 'unsubscribe', 'hub.verify_token': CONFIG.verifyToken, 'hub.challenge': '1' }), CONFIG)).toBeNull();
    expect(verifyChallenge(new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': CONFIG.verifyToken }), CONFIG)).toBeNull();
  });

  it('firma calcolata sui byte ricevuti: lo stesso JSON riserializzato non passa', () => {
    const raw = Buffer.from('{ "object":"whatsapp_business_account",  "entry":[] }');
    const header = sign(raw, CONFIG.appSecret);
    expect(verifySignature(raw, header, CONFIG)).toBe(true);
    expect(verifySignature(Buffer.from(JSON.stringify(JSON.parse(raw.toString()))), header, CONFIG)).toBe(false);
    expect(verifySignature(raw, sign(raw, 'altro-segreto'), CONFIG)).toBe(false);
    expect(verifySignature(raw, header.replace('sha256=', 'sha1='), CONFIG)).toBe(false);
    expect(verifySignature(raw, null, CONFIG)).toBe(false);
    expect(verifySignature(raw, 'sha256=', CONFIG)).toBe(false);
  });

  it('testo, pulsante, vocale, foto con didascalia, PDF', () => {
    const one = (m: Record<string, unknown>) => {
      const parsed = parseWebhook(envelope(m), CONFIG);
      if (!parsed.ok) throw new Error(parsed.reason);
      return parsed.messages[0];
    };
    expect(one({ id: 'wamid.1', from: '393331234567', type: 'text', text: { body: 'Domani 40 brioche' } })).toMatchObject({ wamid: 'wamid.1', phone: '393331234567', kind: 'text', text: 'Domani 40 brioche', profileName: 'Titolare Sintetico' });
    expect(one({ id: 'wamid.2', from: '393331234567', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'p:x:1:confirm', title: 'Salva' } } })).toMatchObject({ kind: 'button', buttonId: 'p:x:1:confirm' });
    expect(one({ id: 'wamid.3', from: '393331234567', type: 'audio', audio: { id: 'm1', mime_type: 'audio/ogg; codecs=opus', voice: true } })).toMatchObject({ kind: 'audio', media: { id: 'm1', mime: 'audio/ogg' } });
    expect(one({ id: 'wamid.4', from: '393331234567', type: 'image', image: { id: 'm2', mime_type: 'image/jpeg', caption: 'archivia' } })).toMatchObject({ kind: 'image', media: { id: 'm2', caption: 'archivia' } });
    expect(one({ id: 'wamid.5', from: '393331234567', type: 'document', document: { id: 'm3', mime_type: 'application/pdf', filename: 'ddt.pdf' } })).toMatchObject({ kind: 'document', media: { filename: 'ddt.pdf' } });
    expect(one({ id: 'wamid.6', from: '393331234567', type: 'sticker' })).toMatchObject({ kind: 'other', rawType: 'sticker' });
  });

  it('identità business-scoped: accettata solo nella forma prevista; numero solo se numerico', () => {
    const parsed = parseWebhook(envelope({ id: 'wamid.7', from_user_id: 'IT.abc123DEF', type: 'text', text: { body: 'ciao' } }, { contact: { user_id: 'IT.abc123DEF' } }), CONFIG);
    expect(parsed.ok && parsed.messages[0]).toMatchObject({ userId: 'IT.abc123DEF', phone: null });
    const odd = parseWebhook(envelope({ id: 'wamid.8', from: '39333; drop', from_user_id: '../x', type: 'text', text: { body: 'ciao' } }), CONFIG);
    expect(odd.ok && odd.messages[0]).toMatchObject({ userId: null, phone: null });
  });

  it('altro account business o altro numero di destinazione: non è per noi', () => {
    const message = { id: 'wamid.9', from: '393331234567', type: 'text', text: { body: 'Domani 40 brioche' } };
    expect(parseWebhook(envelope(message, { waba: '999' }), CONFIG)).toEqual({ ok: false, reason: 'altro_account' });
    expect(parseWebhook(envelope(message, { phoneId: '999' }), CONFIG)).toEqual({ ok: false, reason: 'altro_account' });
    expect(parseWebhook({ object: 'instagram', entry: [] }, CONFIG)).toEqual({ ok: false, reason: 'payload_non_valido' });
    expect(parseWebhook('non json', CONFIG)).toEqual({ ok: false, reason: 'payload_non_valido' });
  });

  it('notifiche di stato senza messaggi: valide, nessun messaggio', () => {
    const status = { object: 'whatsapp_business_account', entry: [{ id: CONFIG.businessAccountId, changes: [{ field: 'messages', value: { metadata: { phone_number_id: CONFIG.phoneNumberId }, statuses: [{ id: 'wamid.1', status: 'delivered' }] } }] }] };
    expect(parseWebhook(status, CONFIG)).toEqual({ ok: true, messages: [] });
  });

  it('corpo oltre il limite: rifiutato senza leggerlo tutto', async () => {
    expect(await readBounded(new Request('http://x.test', { method: 'POST', body: 'a'.repeat(100) }), 50)).toBeNull();
    expect((await readBounded(new Request('http://x.test', { method: 'POST', body: 'abc' }), 50))?.toString()).toBe('abc');
  });
});

describe('messaggi in uscita', () => {
  it('con il numero usa `to`, con il solo id business-scoped usa `recipient`', () => {
    expect(outboundBody({ phone: '393331234567', userId: 'IT.abc' }, { type: 'text', body: 'ciao' })).toMatchObject({ to: '393331234567', type: 'text', text: { body: 'ciao', preview_url: false } });
    const byId = outboundBody({ phone: null, userId: 'IT.abc' }, { type: 'text', body: 'ciao' });
    expect(byId).toMatchObject({ recipient: 'IT.abc' });
    expect(byId).not.toHaveProperty('to');
  });

  it('al massimo tre pulsanti, titoli entro 20 caratteri', () => {
    const body = outboundBody({ phone: '1234567', userId: null }, { type: 'buttons', body: 'Riepilogo', buttons: [1, 2, 3, 4].map((n) => ({ id: `b${n}`, title: `Titolo molto lungo numero ${n}` })) }) as { interactive: { action: { buttons: { reply: { title: string } }[] } } };
    expect(body.interactive.action.buttons).toHaveLength(3);
    expect(body.interactive.action.buttons.every((b) => b.reply.title.length <= 20)).toBe(true);
  });

  it('un riepilogo lungo non viene troncato: testo intero, poi i pulsanti', () => {
    const long = ['*Ricevimento*', ...Array.from({ length: 60 }, (_, i) => `• Riga ${i + 1}: Burro lotto BU26-${1000 + i} 10 kg`)].join('\n');
    const parts = splitForDelivery({ type: 'buttons', body: long, buttons: [{ id: 'a', title: 'Salva' }] });
    expect(parts.at(-1)).toMatchObject({ type: 'buttons', buttons: [{ id: 'a' }] });
    expect(parts.slice(0, -1).map((p) => p.body).join('')).toBe(long);
  });

  it('il file si scarica solo dall\'host Graph configurato o dai CDN Meta', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(String(url));
      if (String(url).includes('/media-1')) return Response.json({ url: 'https://evil.example.test/file', mime_type: 'image/png', file_size: 10 });
      return new Response('x');
    }) as unknown as typeof fetch;
    expect(await createTransport(CONFIG, fetcher).media('media-1', 1000)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('invio fallito o destinatario assente: false, mai un\'eccezione', async () => {
    const down = (async () => { throw new Error('rete'); }) as unknown as typeof fetch;
    expect(await createTransport(CONFIG, down).send({ phone: '1234567', userId: null }, { type: 'text', body: 'x' })).toBe(false);
    expect(await createTransport(CONFIG, down).send({ phone: null, userId: null }, { type: 'text', body: 'x' })).toBe(false);
  });
});

describe('pulsanti', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  it('identificativo: proposta, revisione, verbo', () => {
    expect(parseButtonId(buttonId(id, 3, 'confirm'))).toEqual({ proposalId: id, revision: 3, verb: 'confirm', index: null });
    expect(parseButtonId(`${buttonId(id, 1, 'choice')}:2`)).toEqual({ proposalId: id, revision: 1, verb: 'choice', index: 2 });
    for (const bad of ['confirm', `p:${id}:1:apply`, `p:${id}:x:confirm`, `p:${id}:1:confirm:extra`, `p:not-a-uuid:1:confirm`, `${buttonId(id, 1, 'confirm')}; drop`]) {
      expect(parseButtonId(bad), bad).toBeNull();
    }
  });

  it('riepilogo: conferma specifica, «Correggi» solo se correggibile, annullamento non ambiguo', () => {
    const m = proposalMessage({ proposalId: id, revision: 1, title: 'Piano di domani', lines: ['• Brioche: 2 infornate'], confirmLabel: 'Salva piano', canFix: true });
    expect(m.type === 'buttons' && m.buttons.map((b) => b.title)).toEqual(['Salva piano', 'Correggi', 'Annulla']);
    const direct = proposalMessage({ proposalId: id, revision: 1, title: 'Annullare l\'ordine', lines: [], confirmLabel: 'Annulla ordine', canFix: false });
    expect(direct.type === 'buttons' && direct.buttons.map((b) => b.title)).toEqual(['Annulla ordine', 'Lascia stare']);
    const options = optionsMessage(id, 2, 'choice', 'Quale?', ['Uno', 'Due', 'Tre', 'Quattro']);
    expect(options.type === 'buttons' && options.buttons.map((b) => b.id)).toEqual([0, 1, 2].map((i) => `p:${id}:2:choice:${i}`));
  });
});

describe('MiMo', () => {
  const deps = (fetcher: typeof fetch, over: Partial<MimoDeps> = {}): MimoDeps => ({ fetch: fetcher, baseUrl: 'https://opencode.example.test/v1', apiKey: 'chiave-sintetica', timeoutMs: 1000, audioFormat: 'ogg', sessionId: 's', ...over });
  const reply = (content: unknown, finish = 'stop', usage: Record<string, number> = { prompt_tokens: 10, completion_tokens: 5 }) => (async () => Response.json({ choices: [{ finish_reason: finish, message: { content } }], usage })) as unknown as typeof fetch;
  const audio = { mode: 'audio' as const, bytes: Buffer.from('audio'), mime: 'audio/ogg', seconds: 10 };
  const photo = { mode: 'immagine' as const, bytes: Buffer.from('foto'), mime: 'image/jpeg' };

  it('il prompt è quello dell\'incarico e il modello è mimo-v2.6-flash', () => {
    expect(MIMO_MODEL).toBe('mimo-v2.6-flash');
    expect(MIMO_PROMPT).toMatch(/^Trascrivi fedelmente/);
    expect(MIMO_PROMPT).toMatch(/Restituisci solo il JSON previsto/);
  });

  it('la richiesta porta solo prompt, modalità e media: niente strumenti, catalogo o cronologia', () => {
    const request = buildRequest(audio, { audioFormat: 'ogg' }) as { model: string; messages: { role: string; content: unknown }[]; tools?: unknown };
    expect(request.model).toBe(MIMO_MODEL);
    expect(request).not.toHaveProperty('tools');
    expect(request).not.toHaveProperty('tool_choice');
    expect(request.messages).toHaveLength(2);
    expect(request.messages[0]).toEqual({ role: 'system', content: MIMO_PROMPT });
    expect(request.messages[1].content).toEqual([{ type: 'text', text: 'Modalità: audio' }, { type: 'input_audio', input_audio: { data: audio.bytes.toString('base64'), format: 'ogg' } }]);
    const image = buildRequest(photo, { audioFormat: 'ogg' }) as { messages: { content: { type: string; image_url?: { url: string } }[] }[] };
    expect(image.messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${photo.bytes.toString('base64')}` } });
  });

  it('tetto di output proporzionato alla fonte', () => {
    expect(outputBudget({ ...audio, seconds: 5 })).toBeLessThan(outputBudget({ ...audio, seconds: 100 }));
    expect(outputBudget({ ...audio, seconds: 10_000 })).toBe(3000);
    // Il minimo per le foto non dipende dal peso del file: un DDT fitto può stare in pochi kB.
    expect(outputBudget(photo)).toBe(4000);
    expect(outputBudget({ ...photo, bytes: Buffer.alloc(4_000_000) })).toBe(8000);
  });

  it('valida il JSON: campi in più, stati sconosciuti o testo libero non passano', () => {
    expect(parseTranscript('{"text":"40 brioche","issues":[],"status":"leggibile"}')).toEqual({ text: '40 brioche', issues: [], status: 'leggibile' });
    expect(parseTranscript('```json\n{"text":"x","issues":[],"status":"parziale"}\n```')?.status).toBe('parziale');
    expect(parseTranscript('Ecco: 40 brioche')).toBeNull();
    expect(parseTranscript('{"text":"x","issues":[],"status":"ottimo"}')).toBeNull();
    expect(parseTranscript('{"text":"x","issues":[],"status":"leggibile","azione":"crea_fornitore"}')).toBeNull();
    expect(parseTranscript('{"text":"x","issues":[{"where":"a","kind":"inventato"}],"status":"parziale"}')).toBeNull();
    expect(parseTranscript({ text: 'x' })).toBeNull();
  });

  it('zona di una segnalazione: facoltativa, e un valore non previsto non fa scartare la trascrizione', () => {
    expect(MIMO_PROMPT).toMatch(/"zone": "tabella \| intestazione \| piede \| fuori_dal_documento"/);
    expect(MIMO_PROMPT).toMatch(/Un’area coperta o oscurata non è un taglio/);
    const parsed = (issue: string) => parseTranscript(`{"text":"x","issues":[${issue}],"status":"parziale"}`)?.issues[0];
    expect(parsed('{"where":"sfondo","kind":"fonte_tagliata","zone":"fuori_dal_documento"}')).toEqual({ where: 'sfondo', kind: 'fonte_tagliata', zone: 'fuori_dal_documento' });
    expect(parsed('{"where":"bordo","kind":"fonte_tagliata"}')).toEqual({ where: 'bordo', kind: 'fonte_tagliata' });
    expect(parsed('{"where":"bordo","kind":"fonte_tagliata","zone":"altrove"}')).toEqual({ where: 'bordo', kind: 'fonte_tagliata', zone: null });
    expect(parsed('{"where":"bordo","kind":"fonte_tagliata","zone":null}')).toEqual({ where: 'bordo', kind: 'fonte_tagliata', zone: null });
    // Il tipo di segnalazione resta chiuso: la tolleranza vale solo per la zona.
    expect(parseTranscript('{"text":"x","issues":[{"where":"a","kind":"inventato","zone":"tabella"}],"status":"parziale"}')).toBeNull();
  });

  it('esiti distinti: leggibile, parziale, vuoto, troncato, tecnico', async () => {
    const ok = JSON.stringify({ text: '40 brioche', issues: [], status: 'leggibile' });
    expect(await transcribe(audio, deps(reply(ok)))).toMatchObject({ outcome: 'leggibile', transcript: { text: '40 brioche' }, usage: { inputTokens: 10, outputTokens: 5 } });
    const partial = JSON.stringify({ text: 'due [inaudibile]', issues: [{ where: 'dopo due', kind: 'inaudibile' }], status: 'leggibile' });
    expect((await transcribe(audio, deps(reply(partial)))).outcome).toBe('parziale');
    expect((await transcribe(audio, deps(reply(JSON.stringify({ text: '', issues: [], status: 'senza_contenuto_leggibile' }))))).outcome).toBe('senza_contenuto_leggibile');
    expect((await transcribe(photo, deps(reply('{"text":"DDT\\nBurro 10', 'length')))).outcome).toBe('troncata');
    // Anche se il JSON troncato fosse per caso valido, non è la fonte completa.
    expect((await transcribe(photo, deps(reply(ok, 'length')))).outcome).toBe('troncata');
    expect(await transcribe(audio, deps(reply('testo libero')))).toMatchObject({ outcome: 'errore_tecnico', reason: 'risposta_non_valida' });
    expect(await transcribe(audio, deps((async () => new Response('no', { status: 500 })) as unknown as typeof fetch))).toMatchObject({ outcome: 'errore_tecnico', reason: 'http' });
    expect(await transcribe(audio, deps((async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }) as unknown as typeof fetch))).toMatchObject({ outcome: 'errore_tecnico', reason: 'timeout' });
    expect(await transcribe(audio, deps((async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch))).toMatchObject({ outcome: 'errore_tecnico', reason: 'rete' });
    expect(await transcribe(audio, deps((async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch))).toMatchObject({ outcome: 'errore_tecnico', reason: 'risposta_non_valida' });
  });

  it('senza endpoint o chiave configurati non parte nessuna richiesta (nessun indirizzo predefinito)', async () => {
    let called = 0;
    const fetcher = (async () => { called++; return new Response('{}'); }) as unknown as typeof fetch;
    expect(await transcribe(audio, deps(fetcher, { baseUrl: undefined }))).toMatchObject({ outcome: 'errore_tecnico', reason: 'non_configurato' });
    expect(await transcribe(audio, deps(fetcher, { apiKey: undefined }))).toMatchObject({ outcome: 'errore_tecnico', reason: 'non_configurato' });
    expect(called).toBe(0);
    expect(isMimoConfigured({ baseUrl: undefined, apiKey: 'x' })).toBe(false);
  });

  it('la chiamata va all\'endpoint configurato, con la chiave solo nell\'intestazione', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => { seen = { url, init }; return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"text":"x","issues":[],"status":"leggibile"}' } }] }); }) as unknown as typeof fetch;
    await transcribe(audio, deps(fetcher));
    expect(seen!.url).toBe('https://opencode.example.test/v1/chat/completions');
    expect((seen!.init.headers as Record<string, string>).authorization).toBe('Bearer chiave-sintetica');
    expect(String(seen!.init.body)).not.toContain('chiave-sintetica');
  });
});

describe('durata del vocale', () => {
  const page = (flags: number, granule: bigint, sequence: number, payload: Buffer) => {
    const head = Buffer.alloc(27 + 1);
    head.write('OggS', 0, 'ascii'); head[4] = 0; head[5] = flags;
    head.writeBigInt64LE(granule, 6); head.writeUInt32LE(7, 14); head.writeUInt32LE(sequence, 18);
    head[26] = 1; head[27] = payload.length;
    return Buffer.concat([head, payload]);
  };
  const opusHead = (preSkip: number) => { const b = Buffer.alloc(19); b.write('OpusHead', 0, 'ascii'); b[8] = 1; b[9] = 1; b.writeUInt16LE(preSkip, 10); return b; };

  it('ultimo granule meno il pre-skip, a 48 kHz', () => {
    const stream = Buffer.concat([page(2, BigInt(0), 0, opusHead(312)), page(0, BigInt(0), 1, Buffer.from('OpusTags')), page(4, BigInt(312 + 48_000 * 12), 2, Buffer.alloc(40))]);
    expect(opusSeconds(stream)).toBe(12);
  });

  it('byte che non sono un Ogg/Opus completo: null, non una durata inventata', () => {
    expect(opusSeconds(Buffer.from('non un audio'))).toBeNull();
    expect(opusSeconds(Buffer.alloc(0))).toBeNull();
    const cut = Buffer.concat([page(2, BigInt(0), 0, opusHead(312)), page(0, BigInt(48_000), 1, Buffer.alloc(10))]);
    expect(opusSeconds(cut)).toBeNull();
  });
});

describe('lingua', () => {
  it('date nelle frasi: «di oggi» e «oggi», mai «del oggi» o «il oggi»', () => {
    expect(ofDate('2026-12-02', '2026-12-02')).toBe('di oggi, mercoledì 2 dicembre');
    expect(ofDate('2026-12-03', '2026-12-02')).toBe('di domani, giovedì 3 dicembre');
    expect(ofDate('2026-11-30', '2026-12-02')).toBe('del lunedì 30 novembre');
    expect(onDate('2026-12-02', '2026-12-02')).toBe('oggi, mercoledì 2 dicembre');
    expect(onDate('2026-11-30', '2026-12-02')).toBe('il lunedì 30 novembre');
  });

  const vocabulary = buildVocabulary(['Brioche', 'Burro', 'Cornetti vuoti']);
  it('corregge i refusi delle parole, mai le parole che cambiano il senso', () => {
    expect(correctWord('buro', vocabulary)).toEqual({ norm: 'burro', corrected: true });
    for (const word of PROTECTED_WORDS) expect(correctWord(word, vocabulary), word).toEqual({ norm: word, corrected: false });
    for (const word of ['senza', 'tranne', 'gia', 'forse', 'annulla', 'invece']) expect(PROTECTED_WORDS.has(word), word).toBe(true);
  });

  it('cifre, decimali, lotti e codici restano com\'erano; l\'originale si conserva', () => {
    const tokens = tokenize('Buro lotto BU26-1201 12,5 kg DDT-2026-0090', vocabulary);
    expect(tokens.map((t) => t.raw).join(' ')).toBe('Buro lotto BU26-1201 12,5 kg DDT-2026-0090');
    for (const code of ['BU26-1201', 'DDT-2026-0090']) {
      const token = tokens.find((t) => t.raw === code)!;
      expect(token.kind).toBe('code');
      expect(token.corrected ?? false).toBe(false);
    }
    expect(tokens.find((t) => t.raw === '12,5')).toMatchObject({ kind: 'num' });
    expect(tokens.find((t) => t.raw === 'Buro')).toMatchObject({ norm: 'burro', corrected: true });
  });
});
