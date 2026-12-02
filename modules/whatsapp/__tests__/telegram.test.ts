import { describe, expect, it } from 'vitest';
import { telegramUpdateSchema } from '@/modules/agent-capture/telegram';
import { proposalMessage } from '../render';
import { createTelegramTransport, readTelegramBenchConfig, telegramButtons, telegramHtml, telegramToInbound } from '../telegram';

const ORG = '11111111-1111-4111-8111-111111111111';
const env = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test', TELEGRAM_TEST_ENGINE: '1', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  TELEGRAM_BOT_TOKEN: '123456:sintetico_token-di-prova', TELEGRAM_TEST_CHAT_ID: '4242', TELEGRAM_TEST_ORG_ID: ORG, ...extra,
}) as NodeJS.ProcessEnv;
const update = (part: object) => telegramUpdateSchema.parse({ update_id: 7, ...part });
const chat = { id: 4242, type: 'private' };

describe('banco di prova Telegram: acceso solo in un ambiente locale', () => {
  it('con tutte le variabili e Supabase locale è acceso', () => {
    expect(readTelegramBenchConfig(env())).toEqual({ token: '123456:sintetico_token-di-prova', chatId: 4242, organizationId: ORG, apiUrl: 'https://api.telegram.org' });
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

  it('serve UNA chat e UNA pasticceria: elenchi, zeri e id non validi non valgono', () => {
    for (const id of ['', '0', '-5', '4242,4343', 'abc', undefined]) expect(readTelegramBenchConfig(env({ TELEGRAM_TEST_CHAT_ID: id }))).toBeNull();
    expect(readTelegramBenchConfig(env({ TELEGRAM_TEST_ORG_ID: 'non-uuid' }))).toBeNull();
    expect(readTelegramBenchConfig(env({ TELEGRAM_BOT_TOKEN: 'senza-forma' }))).toBeNull();
  });

  it('un indirizzo alternativo dell\'API vale solo se è su questa macchina', () => {
    expect(readTelegramBenchConfig(env({ TELEGRAM_API_URL: 'http://127.0.0.1:4793/' }))?.apiUrl).toBe('http://127.0.0.1:4793');
    expect(readTelegramBenchConfig(env({ TELEGRAM_API_URL: 'https://proxy.example.test' }))).toBeNull();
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
