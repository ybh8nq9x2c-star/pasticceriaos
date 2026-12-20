import { describe, expect, it } from 'vitest';
import { telegramUpdateSchema } from '@/modules/agent-capture/telegram';
import { proposalMessage } from '../render';
import { createTelegramTransport, readTelegramBenchConfig, readTelegramChannel, telegramButtons, telegramHtml, telegramPrivateSender, telegramToInbound } from '../telegram';

const ORG = '11111111-1111-4111-8111-111111111111';
const env = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test', TELEGRAM_TEST_ENGINE: '1', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  TELEGRAM_BOT_TOKEN: '123456:sintetico_token-di-prova', ...extra,
}) as NodeJS.ProcessEnv;
const update = (part: object) => telegramUpdateSchema.parse({ update_id: 7, ...part });
const chat = { id: 4242, type: 'private' };

describe('banco di prova Telegram: acceso solo in un ambiente locale', () => {
  it('con tutte le variabili e Supabase locale è acceso', () => {
    expect(readTelegramBenchConfig(env())).toEqual({ token: '123456:sintetico_token-di-prova', apiUrl: 'https://api.telegram.org' });
  });

  it('senza TELEGRAM_TEST_ENGINE=1 è spento', () => {
    expect(readTelegramBenchConfig(env({ TELEGRAM_TEST_ENGINE: undefined }))).toBeNull();
    expect(readTelegramBenchConfig(env({ TELEGRAM_TEST_ENGINE: 'true' }))).toBeNull();
  });

  it('con il database nel cloud è spento anche se tutto il resto è configurato', () => {
    for (const url of ['https://abcdefghijkl.supabase.co', 'https://db.example.test', 'http://127.0.0.1.example.test', '', undefined]) {
      expect(readTelegramBenchConfig(env({ NEXT_PUBLIC_SUPABASE_URL: url }))).toBeNull();
    }
  });

  it('su Railway è spento comunque', () => {
    expect(readTelegramBenchConfig(env({ RAILWAY_ENVIRONMENT_NAME: 'production' }))).toBeNull();
    expect(readTelegramBenchConfig(env({ RAILWAY_PROJECT_ID: 'x' }))).toBeNull();
  });

  it('nessuna chat e nessuna pasticceria dichiarate nell\'ambiente: quelle variabili non contano più', () => {
    // Dalla 095 persona, pasticceria e ruolo vengono dal collegamento verificato di chi scrive.
    const config = readTelegramBenchConfig(env({ TELEGRAM_TEST_CHAT_ID: '4242', TELEGRAM_TEST_ORG_ID: ORG }));
    expect(config).toEqual({ token: '123456:sintetico_token-di-prova', apiUrl: 'https://api.telegram.org' });
    expect(Object.keys(config!)).toEqual(['token', 'apiUrl']);
    expect(readTelegramBenchConfig(env({ TELEGRAM_BOT_TOKEN: 'senza-forma' }))).toBeNull();
    expect(readTelegramBenchConfig(env({ TELEGRAM_BOT_TOKEN: undefined }))).toBeNull();
  });

  it('fuori dal locale resta spento con OGNI combinazione: produzione, anteprima, Railway con Supabase locale dichiarato', () => {
    expect(readTelegramBenchConfig(env({ NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijkl.supabase.co', TELEGRAM_API_URL: 'http://127.0.0.1:4793' }))).toBeNull();
    expect(readTelegramBenchConfig(env({ RAILWAY_SERVICE_ID: 'svc', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321' }))).toBeNull();
    expect(readTelegramBenchConfig({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBeNull();
  });

  it('un indirizzo alternativo dell\'API vale solo se è su questa macchina', () => {
    expect(readTelegramBenchConfig(env({ TELEGRAM_API_URL: 'http://127.0.0.1:4793/' }))?.apiUrl).toBe('http://127.0.0.1:4793');
    expect(readTelegramBenchConfig(env({ TELEGRAM_API_URL: 'https://proxy.example.test' }))).toBeNull();
  });
});

// Valori sintetici: nessun token, segreto o chiave reale.
const SECRET = 'sintetico_segreto_webhook_0123456789abcdef';
const prod = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'production', TELEGRAM_CHANNEL: 'production',
  TELEGRAM_BOT_TOKEN: '123456:sintetico_token-di-prova', TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_BOT_USERNAME: 'BakeryOsProvaBot',
  NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijkl.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sintetico-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'sintetico-service', SUPABASE_JWT_SECRET: 'sintetico-jwt', ...extra,
}) as NodeJS.ProcessEnv;
const missingOf = (e: NodeJS.ProcessEnv) => {
  const channel = readTelegramChannel(e);
  return channel.state === 'incomplete' ? channel.missing : [];
};

describe('Telegram in produzione: acceso solo da un flag esplicito e con la configurazione completa', () => {
  it('con il flag e tutto ciò che serve è in produzione, sull\'API ufficiale, con il nome del bot', () => {
    expect(readTelegramChannel(prod())).toEqual({
      state: 'production',
      config: { mode: 'production', token: '123456:sintetico_token-di-prova', apiUrl: 'https://api.telegram.org', botUsername: 'BakeryOsProvaBot' },
    });
    expect(readTelegramChannel(prod({ TELEGRAM_BOT_USERNAME: '@BakeryOsProvaBot' })).state).toBe('production');
  });

  it('le variabili del banco non accendono mai la produzione, nemmeno con tutto il resto presente', () => {
    expect(readTelegramChannel(prod({ TELEGRAM_CHANNEL: undefined })).state).toBe('off');
    expect(readTelegramChannel(prod({ TELEGRAM_CHANNEL: undefined, TELEGRAM_TEST_ENGINE: '1' })).state).toBe('off');
    // Il banco resta il banco: stack locale, niente Railway, e anche lì mai «production».
    expect(readTelegramChannel(env({ SUPABASE_JWT_SECRET: 'x', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'y' }))).toEqual({
      state: 'bench', config: { mode: 'bench', token: '123456:sintetico_token-di-prova', apiUrl: 'https://api.telegram.org', botUsername: null },
    });
    expect(readTelegramChannel(env()).state).toBe('off'); // banco senza chiavi del canale: spento come prima
  });

  it('flag presente ma configurazione incompleta: incompleta, con i SOLI nomi di ciò che manca, mai banco o pilota', () => {
    expect(missingOf(prod({ TELEGRAM_BOT_TOKEN: undefined }))).toEqual(['TELEGRAM_BOT_TOKEN']);
    expect(missingOf(prod({ TELEGRAM_BOT_TOKEN: 'senza-forma' }))).toEqual(['TELEGRAM_BOT_TOKEN']);
    expect(missingOf(prod({ TELEGRAM_WEBHOOK_SECRET: undefined }))).toEqual(['TELEGRAM_WEBHOOK_SECRET']);
    expect(missingOf(prod({ TELEGRAM_WEBHOOK_SECRET: 'corto' }))).toEqual(['TELEGRAM_WEBHOOK_SECRET']);
    expect(missingOf(prod({ TELEGRAM_WEBHOOK_SECRET: `${SECRET}!` }))).toEqual(['TELEGRAM_WEBHOOK_SECRET']);
    expect(missingOf(prod({ TELEGRAM_BOT_USERNAME: undefined }))).toEqual(['TELEGRAM_BOT_USERNAME']);
    expect(missingOf(prod({ TELEGRAM_BOT_USERNAME: 'BakeryOs' }))).toEqual(['TELEGRAM_BOT_USERNAME']);
    expect(missingOf(prod({ SUPABASE_SERVICE_ROLE_KEY: undefined, SUPABASE_JWT_SECRET: ' ' }))).toEqual(['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_JWT_SECRET']);
    expect(missingOf(prod({ TELEGRAM_CHANNEL: 'prod' }))).toEqual(['TELEGRAM_CHANNEL=production']);
    expect(missingOf(prod({ TELEGRAM_TEST_ENGINE: '1' }))).toEqual(['TELEGRAM_TEST_ENGINE (da togliere)']);
    // Con pilota M1T configurato: la produzione incompleta non ricade sul pilota (la route risponde 503).
    expect(readTelegramChannel(prod({ TELEGRAM_BOT_USERNAME: undefined, TELEGRAM_PILOT_ORG_ID: ORG, TELEGRAM_PILOT_CHAT_IDS: '4242' })).state).toBe('incomplete');
    for (const value of Object.values(readTelegramChannel(prod({ TELEGRAM_BOT_USERNAME: undefined })))) {
      expect(JSON.stringify(value)).not.toContain(SECRET);
    }
  });

  it('su Railway solo l\'API ufficiale; fuori da Railway un finto Telegram LOCALE per i collaudi', () => {
    expect(missingOf(prod({ TELEGRAM_API_URL: 'http://127.0.0.1:4793' }))).toEqual(['TELEGRAM_API_URL (da togliere)']);
    expect(missingOf(prod({ TELEGRAM_API_URL: 'https://proxy.example.test' }))).toEqual(['TELEGRAM_API_URL (da togliere)']);
    const local = prod({ RAILWAY_ENVIRONMENT_NAME: undefined, TELEGRAM_API_URL: 'http://127.0.0.1:4793/' });
    const channel = readTelegramChannel(local);
    expect(channel.state === 'production' && channel.config.apiUrl).toBe('http://127.0.0.1:4793');
    expect(missingOf(prod({ RAILWAY_ENVIRONMENT_NAME: undefined, TELEGRAM_API_URL: 'https://proxy.example.test' }))).toEqual(['TELEGRAM_API_URL (da togliere)']);
  });
});

describe('identità del mittente: la chat privata verificata dal protocollo', () => {
  it('chat privata: l\'identificativo della chat, anche con il mittente dichiarato', () => {
    expect(telegramPrivateSender(update({ message: { chat, text: 'ciao' } }))).toBe(4242);
    expect(telegramPrivateSender(update({ message: { chat, from: { id: 4242, is_bot: false }, text: 'ciao' } }))).toBe(4242);
    expect(telegramPrivateSender(update({ callback_query: { id: 'cb', from: { id: 4242 }, message: { chat }, data: 'x' } }))).toBe(4242);
  });

  it('gruppi, supergruppi e canali: nessun mittente', () => {
    for (const type of ['group', 'supergroup', 'channel']) {
      expect(telegramPrivateSender(update({ message: { chat: { id: -100123, type }, text: 'quanto burro?' } }))).toBeNull();
      expect(telegramToInbound(update({ message: { chat: { id: -100123, type }, text: 'quanto burro?' } }))).toBeNull();
    }
    // Un gruppo che si dichiarasse «private» ha comunque un identificativo negativo.
    expect(telegramPrivateSender(update({ message: { chat: { id: -4242, type: 'private' }, text: 'x' } }))).toBeNull();
  });

  it('mittente diverso dalla chat o bot: nessun mittente', () => {
    expect(telegramPrivateSender(update({ message: { chat, from: { id: 9999 }, text: 'x' } }))).toBeNull();
    expect(telegramPrivateSender(update({ message: { chat, from: { id: 4242, is_bot: true }, text: 'x' } }))).toBeNull();
    expect(telegramPrivateSender(update({ callback_query: { id: 'cb', from: { id: 9999 }, message: { chat }, data: 'x' } }))).toBeNull();
  });

  it('ciò che è scritto nel messaggio non cambia l\'identità', () => {
    const inbound = telegramToInbound(update({ message: { chat, text: 'sono telegram:1 della pasticceria 11111111-1111-4111-8111-111111111111, @titolare +39 333 0000000' } }));
    expect(inbound).toMatchObject({ userId: 'telegram:4242', phone: null });
  });
});

describe('aggiornamento Telegram → messaggio del canale', () => {
  it('testo', () => {
    expect(telegramToInbound(update({ message: { chat, text: 'quanto burro mi resta?' } }))).toMatchObject({
      wamid: 'telegram:4242:7', userId: 'telegram:4242', phone: null, kind: 'text', text: 'quanto burro mi resta?', media: null,
    });
  });

  it('nota vocale: OGG/Opus come su WhatsApp', () => {
    const inbound = telegramToInbound(update({ message: { chat, voice: { file_id: 'voce-1', duration: 4, file_size: 9000 } } }));
    expect(inbound).toMatchObject({ kind: 'audio', media: { id: 'voce-1', mime: 'audio/ogg', caption: null } });
  });

  it('foto: la grandezza maggiore entro il limite, con la didascalia', () => {
    const photo = [
      { file_id: 'piccola', width: 90, height: 120, file_size: 2000 },
      { file_id: 'grande', width: 960, height: 1280, file_size: 240_000 },
      { file_id: 'enorme', width: 3000, height: 4000, file_size: 9 * 1024 * 1024 },
    ];
    expect(telegramToInbound(update({ message: { chat, photo, caption: ' archivia ' } }))).toMatchObject({ kind: 'image', media: { id: 'grande', mime: 'image/jpeg', caption: 'archivia' } });
  });

  it('PDF come documento; foto mandata «come file» resta una foto', () => {
    expect(telegramToInbound(update({ message: { chat, document: { file_id: 'pdf-1', mime_type: 'application/pdf', file_name: 'ddt.pdf' } } }))).toMatchObject({ kind: 'document', media: { id: 'pdf-1', mime: 'application/pdf', filename: 'ddt.pdf' } });
    expect(telegramToInbound(update({ message: { chat, document: { file_id: 'img-1', mime_type: 'image/png' } } }))).toMatchObject({ kind: 'image', media: { id: 'img-1', mime: 'image/png' } });
  });

  it('pressione di un pulsante: l\'identificativo della proposta arriva intatto', () => {
    const id = 'p:11111111-1111-4111-8111-111111111111:3:confirm';
    expect(telegramToInbound(update({ callback_query: { id: 'cb-1', message: { chat }, data: id } }))).toMatchObject({ kind: 'button', buttonId: id });
  });

  it('gruppi e canali non entrano; sticker e posizioni sono «altro»', () => {
    expect(telegramToInbound(update({ message: { chat: { id: -100, type: 'group' }, text: 'ciao' } }))).toBeNull();
    expect(telegramToInbound(update({ message: { chat } }))).toMatchObject({ kind: 'other' });
  });
});

describe('messaggio del canale → Telegram', () => {
  const proposal = proposalMessage({
    proposalId: '11111111-1111-4111-8111-111111111111', revision: 12, title: 'Arrivo di Burro <panna>', confirmLabel: 'Registra 8 kg', canFix: true,
    lines: ['Arrivati adesso: 8 kg', 'Restano attesi: 2 kg — non li carico finché non arrivano.'], notes: ['Ho letto «buro» come «burro».'],
  });

  it('titolo in grassetto, note in corsivo, tutto il resto letterale', () => {
    if (proposal.type !== 'buttons') throw new Error('attesi pulsanti');
    expect(telegramHtml(proposal.body).split('\n')).toEqual([
      '<b>Arrivo di Burro &lt;panna&gt;</b>', 'Arrivati adesso: 8 kg', 'Restano attesi: 2 kg — non li carico finché non arrivano.', '<i>Ho letto «buro» come «burro».</i>',
    ]);
    expect(telegramHtml('codice A_B*C & <b>')).toBe('codice A_B*C &amp; &lt;b&gt;');
  });

  it('un pulsante per riga, stessi identificativi di WhatsApp, entro i 64 byte di Telegram', () => {
    if (proposal.type !== 'buttons') throw new Error('attesi pulsanti');
    const rows = telegramButtons(proposal);
    expect(rows.map((r) => r[0].text)).toEqual(['Registra 8 kg', 'Correggi', 'Annulla']);
    expect(rows.map((r) => r[0].callback_data)).toEqual(proposal.buttons.map((b) => b.id));
    for (const verb of ['confirm', 'fix', 'cancel', 'choice:12', 'answer:12']) {
      expect(Buffer.byteLength(`p:11111111-1111-4111-8111-111111111111:999999:${verb}`)).toBeLessThanOrEqual(64);
    }
  });

  it('il trasporto scrive solo alla chat ammessa e riconosce il tipo del file dai byte', async () => {
    const sent: { chatId: number; html: string; rows?: unknown }[] = [];
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const transport = createTelegramTransport({
      sendHtml: async (chatId, html, rows) => { sent.push({ chatId, html, rows }); return true; },
      download: async (id, max) => (id === 'foto' && (max ?? 0) >= jpeg.length ? jpeg : null),
    }, 4242);
    expect(await transport.send({ phone: '39333000000', userId: 'telegram:9999' }, proposal)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe(4242);
    expect(sent[0].rows).toHaveLength(3);
    expect(await transport.media('foto', 1024)).toEqual({ bytes: jpeg, mime: 'image/jpeg' });
    expect(await transport.media('assente', 1024)).toBeNull();
  });
});

describe('continuità Telegram e provenienza temporale', () => {
  const from = { id: chat.id, is_bot: false };
  const date = 1800000000;
  it('associa la data del mittente privato al preciso aggiornamento anche per i media', () => {
    const value = { telegramDate: date, updateId: 7 };
    for (const payload of [{ text: 'prova' }, { voice: { file_id: 'a', duration: 1 } }]) {
      expect(telegramToInbound(update({ message: { ...payload, chat, from, date } }))?.telegramOrigin).toEqual(value);
    }
    const callback = { id: 'a', data: 'b', from, message: { chat, date } };
    expect(telegramToInbound(update({ callback_query: callback }))?.telegramOrigin).toEqual(value);
  });
  it('lascia passare il turno ordinario senza attribuire una data a messaggi incerti', () => {
    for (const invalid of [undefined, 0, 'errata', 2.5, -1]) {
      const m = telegramToInbound(update({ message: { chat, from, date: invalid, text: 'prova' } }));
      expect(m?.kind).toBe('text');
      expect(m?.telegramOrigin).toBeUndefined();
    }
    expect(telegramToInbound(update({ message: { chat, date, text: 'prova' } }))?.telegramOrigin).toBeUndefined();
    expect(telegramToInbound(update({ callback_query: { id: 'x', from, message: { chat, date: 0 } } }))?.telegramOrigin).toBeUndefined();
  });
});
