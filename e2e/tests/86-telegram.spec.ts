// =============================================================================
// TELEGRAM COME BANCO DI PROVA DEL MOTORE — dalla route all'effetto nel sito.
//
// Telegram non è un canale clienti: serve a provare dal telefono lo stesso motore
// di WhatsApp (modules/whatsapp/telegram.ts). Qui l'API di Telegram e OpenCode
// sono SIMULATE da due server locali (Telegram :4793, OpenCode :4792) a cui l'app
// dello stack locale è puntata da scripts/e2e/local.sh. Nessuna chiamata esce
// dalla macchina. Vero è tutto il resto: route, segreto, motore, servizi, sito.
// Pasticceria dedicata del seed («Pasticceria Telegram E2E») con un ordine
// inviato a Bianchi Latticini di 10 kg di burro, e la chat ammessa già collegata.
// =============================================================================

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import * as http from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import { TELEGRAM_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { note, snap } from '../helpers/audit';

const SECRET = process.env.E2E_TELEGRAM_WEBHOOK_SECRET?.trim() ?? '';
const TOKEN = process.env.E2E_TELEGRAM_BOT_TOKEN?.trim() ?? '';
const CHAT = Number(process.env.E2E_TG_CHAT_ID ?? 0);
const WEBHOOK = '/api/webhooks/telegram';
const PHRASE = 'Del burro ne aspettavo dieci chili, ne sono arrivati otto';

type Sent = { chat_id: number; text: string; parse_mode?: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } };
const sent: Sent[] = [];
const answered: string[] = [];
const files = new Map<string, Buffer>();
const mimo = { calls: 0, withTools: 0, next: { text: '', issues: [] as { where: string; kind: string }[], status: 'leggibile' } };
let telegram: http.Server;
let opencode: http.Server;
let updateId = Math.floor(Date.now() / 1000) % 1_000_000_000;

const readBody = (req: http.IncomingMessage) => new Promise<string>((resolve) => { let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => resolve(data)); });
const listen = (server: http.Server, port: number) => new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
const close = (server?: http.Server) => new Promise<void>((resolve) => { if (!server) return resolve(); server.close(() => resolve()); });

/** PNG 1×1 valido: il file che finisce allegato al documento passa dai controlli veri dell'upload. */
function png(seed: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([0, seed & 255, (seed >> 8) & 255, (seed >> 16) & 255]))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

test.describe.configure({ mode: 'serial' });

test.describe('Telegram di prova — stesso motore, effetto nel sito', () => {
  test.skip(!SECRET || !TOKEN || !CHAT || !TELEGRAM_OWNER, 'banco di prova Telegram non configurato in questo ambiente (solo stack locale: scripts/e2e/local.sh)');

  test.beforeAll(async () => {
    telegram = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:4793');
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const method = new RegExp(`^/bot${TOKEN.replace(/[^\w:-]/g, '')}/(\\w+)$`).exec(url.pathname);
      if (req.method === 'POST' && method) {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        if (method[1] === 'sendMessage') { sent.push(body as unknown as Sent); return json(200, { ok: true, result: { message_id: sent.length } }); }
        if (method[1] === 'answerCallbackQuery') { answered.push(String(body.callback_query_id)); return json(200, { ok: true, result: true }); }
        if (method[1] === 'getFile' && files.has(String(body.file_id))) {
          return json(200, { ok: true, result: { file_id: body.file_id, file_size: files.get(String(body.file_id))!.length, file_path: `photos/${String(body.file_id)}.png` } });
        }
        return json(400, { ok: false, description: 'non previsto dal collaudo' });
      }
      const file = new RegExp(`^/file/bot${TOKEN.replace(/[^\w:-]/g, '')}/photos/([\\w-]+)\\.png$`).exec(url.pathname);
      if (req.method === 'GET' && file && files.has(file[1])) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(files.get(file[1])); }
      json(404, { ok: false });
    });
    opencode = http.createServer(async (req, res) => {
      const body = JSON.parse(await readBody(req)) as { tools?: unknown; tool_choice?: unknown };
      mimo.calls++;
      if (body.tools || body.tool_choice) mimo.withTools++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(mimo.next) } }], usage: { prompt_tokens: 900, completion_tokens: 60 } }));
    });
    await listen(telegram, 4793);
    await listen(opencode, 4792);
  });

  test.afterAll(async () => { await close(telegram); await close(opencode); });

  const post = (request: APIRequestContext, update: Record<string, unknown>, secret: string | null = SECRET) => request.post(WEBHOOK, {
    data: JSON.stringify(update), headers: { 'content-type': 'application/json', ...(secret ? { 'x-telegram-bot-api-secret-token': secret } : {}) },
  });
  const deliver = async (request: APIRequestContext, update: Record<string, unknown>) => {
    const from = sent.length;
    expect((await post(request, update)).status()).toBe(200);
    return sent.slice(from);
  };
  const say = (request: APIRequestContext, text: string, chatId = CHAT, type = 'private') =>
    deliver(request, { update_id: ++updateId, message: { message_id: updateId, chat: { id: chatId, type }, text } });
  const tapUpdate = (data: string) => ({ update_id: ++updateId, callback_query: { id: `cb-${updateId}`, message: { message_id: 1, chat: { id: CHAT, type: 'private' } }, data } });
  const tap = (request: APIRequestContext, data: string) => deliver(request, tapUpdate(data));
  const textOf = (messages: Sent[]) => messages.map((m) => m.text.replace(/<\/?[bi]>/g, '')).join('\n');
  const buttons = (messages: Sent[]) => messages.flatMap((m) => m.reply_markup?.inline_keyboard ?? []).flat();
  const confirmOf = (messages: Sent[]) => buttons(messages).find((b) => b.callback_data.endsWith(':confirm'));

  const burroRow = (page: Page) => page.getByTestId('inventory-row').filter({ hasText: 'Burro' });
  /** La riga del magazzino: nome, quantità e unità, senza altre cifre in mezzo («Burro 8 kg», non 18 né 80). */
  const STOCK = (kg: number) => new RegExp(`Burro\\s*${kg}\\s*kg`);
  // L'ordine si apre dalla lista finché è da gestire; una volta ricevuto finisce nello
  // storico (chiuso): da lì in poi si torna al suo indirizzo.
  let orderUrl = '';
  const openOrder = async (page: Page) => {
    if (orderUrl) { await page.goto(orderUrl); return; }
    await page.goto('/orders');
    await page.getByRole('link', { name: 'Bianchi Latticini' }).first().click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}/);
    orderUrl = new URL(page.url()).pathname;
  };

  test('T1 · senza il segreto del webhook non entra nulla', async ({ request }) => {
    const update = { update_id: ++updateId, message: { chat: { id: CHAT, type: 'private' }, text: 'quanto burro mi resta?' } };
    expect((await post(request, update, null)).status()).toBe(403);
    expect((await post(request, update, 'un-altro-segreto')).status()).toBe(403);
    expect(sent).toHaveLength(0);
  });

  test('T2 · solo la chat privata ammessa: le altre ricevono un avviso, i gruppi niente', async ({ request }) => {
    const stranger = await say(request, 'quanto burro mi resta?', CHAT + 1);
    expect(stranger).toHaveLength(1);
    expect(stranger[0].chat_id).toBe(CHAT + 1);
    expect(textOf(stranger)).toContain('non è aperto ad altre chat');
    expect(textOf(stranger)).not.toMatch(/\d\s*kg/);
    expect(await say(request, 'quanto burro mi resta?', -1001234, 'supergroup')).toHaveLength(0);
  });

  test('T3 · «Del burro ne aspettavo dieci chili, ne sono arrivati otto» → riepilogo, un tap, 8 kg nel sito; il secondo tap non duplica', async ({ page, request }) => {
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/inventory?vista=tutti');
    await expect(page.getByTestId('inventory-row').filter({ hasText: STOCK(8) })).toHaveCount(0);

    const out = await say(request, PHRASE);
    expect(out.every((m) => m.chat_id === CHAT)).toBe(true);
    expect(textOf(out)).toContain('Arrivo di Burro');
    expect(textOf(out)).toContain('Ordine a Bianchi Latticini');
    expect(textOf(out)).toContain('Arrivati adesso: 8 kg');
    expect(textOf(out)).toContain('Ordine a Bianchi Latticini di oggi, ');
    expect(textOf(out)).toContain('Restano attesi: 2 kg');
    expect(buttons(out).map((b) => b.text)).toEqual(['Registra 8 kg', 'Correggi', 'Annulla']);
    note(`T3: riepilogo = ${textOf(out).split('\n').slice(0, 5).join(' | ')}`);

    // Prima del tap nel sito non c'è ancora nulla; un «ok» scritto non conferma.
    expect(textOf(await say(request, 'ok'))).toContain('tocca il pulsante «Registra 8 kg»');
    await page.reload();
    await expect(page.getByTestId('inventory-row').filter({ hasText: STOCK(8) })).toHaveCount(0);

    const confirm = confirmOf(out)!.callback_data;
    const done = await tap(request, confirm);
    expect(textOf(done)).toContain('Burro: 8 kg caricati a magazzino');
    expect(textOf(done)).toContain('restano attesi 2 kg');
    expect(answered).toHaveLength(1);

    await page.reload();
    await expect(burroRow(page)).toContainText(STOCK(8));
    await expect(burroRow(page)).toContainText('Atteso 2 kg');
    await snap(page, 'T3-magazzino-8kg');
    await openOrder(page);
    await expect(page.getByTestId('order-residual-summary')).toContainText('Mancano');
    await expect(page.getByTestId('order-residual-summary')).toContainText('2 kg');
    await expect(page.getByTestId('order-residual-summary')).toContainText('1 riga');
    await snap(page, 'T3-ordine-residuo-2kg');

    // Secondo tap sullo stesso pulsante: la ricevuta originale, nessun secondo carico.
    const again = await tap(request, confirm);
    expect(textOf(again)).toContain('Già fatto, non lo ripeto');
    await page.goto('/inventory?vista=tutti');
    await expect(burroRow(page)).toContainText(STOCK(8));
    await expect(burroRow(page)).toContainText('Atteso 2 kg');
    await openOrder(page);
    await expect(page.getByTestId('order-residual-summary')).toContainText('2 kg');
    expect(mimo.calls).toBe(0);
  });

  test('T4 · testo con refusi: «sono arivati gli altri 2 kili di buro» → solo il residuo, e dice cosa ha letto', async ({ page, request }) => {
    const out = await say(request, 'sono arivati gli altri 2 kili di buro');
    expect(textOf(out)).toContain('Arrivati adesso: 2 kg');
    expect(textOf(out)).toContain('Con questo arrivo la riga è completa');
    expect(textOf(out)).toContain('«arivati» come «arrivati»');
    expect(textOf(out)).toContain('«buro» come «burro»');
    expect(confirmOf(out)?.text).toBe('Registra 2 kg');
    await tap(request, confirmOf(out)!.callback_data);

    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/inventory?vista=tutti');
    await expect(burroRow(page)).toContainText(STOCK(10));
    await openOrder(page);
    await expect(page.getByText('L’ordine è stato ricevuto.')).toBeVisible();
    await snap(page, 'T4-ordine-ricevuto');
  });

  test('T5 · DDT fotografato con una quantità illeggibile: la chiede, poi archivia senza toccare il magazzino', async ({ page, request }) => {
    const fileId = `ddt${Date.now()}`;
    files.set(fileId, png(Date.now() % 16_000_000));
    mimo.next = {
      text: [
        'BIANCHI LATTICINI - Ingrosso alimentare', 'DOCUMENTO DI TRASPORTO (DDT)', 'Numero: DDT-2026-0886    Data: 01/12/2026', '',
        'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
        '1     Burro lotto BU26-1201        10 kg    8,50      85,00',
        '2     Latte intero                 [illeggibile] l      1,10      [illeggibile]',
      ].join('\n'),
      issues: [{ where: 'riga 2, quantità', kind: 'illeggibile' }, { where: 'riga 2, totale', kind: 'illeggibile' }],
      status: 'parziale',
    };
    const from = sent.length;
    const photo = { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, caption: 'archivia', photo: [{ file_id: fileId, width: 960, height: 1280, file_size: files.get(fileId)!.length }] } };
    expect((await post(request, photo)).status()).toBe(200);
    // Le foto si elaborano dopo la risposta al webhook.
    await expect.poll(() => textOf(sent.slice(from)), { timeout: 30_000 }).toContain('Riga 2 «Latte intero»: la quantità non si legge');
    expect(confirmOf(sent.slice(from))).toBeUndefined();
    expect(mimo.calls).toBe(1);
    expect(mimo.withTools).toBe(0);

    const answeredBy = await say(request, '4 l');
    expect(textOf(answeredBy)).toContain('• Burro: 10 kg');
    expect(textOf(answeredBy)).toContain('• Latte intero: 4 l');
    expect(confirmOf(answeredBy)?.text).toBe('Archivia DDT');
    const done = await tap(request, confirmOf(answeredBy)!.callback_data);
    expect(textOf(done)).toContain('DDT-2026-0886 di Bianchi Latticini archiviato');
    expect(textOf(done)).toContain('Nessun movimento di magazzino');
    expect(mimo.calls).toBe(1);

    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    // Un DDT archiviato sta sotto «Archiviati»; la pagina ha anche la copia per telefono, nascosta su desktop.
    await page.goto('/documents?stato=archived');
    const archived = page.locator('table tbody tr', { hasText: 'DDT-2026-0886' });
    await expect(archived).toHaveCount(1);
    await expect(archived).toContainText('Bianchi Latticini');
    await snap(page, 'T5-ddt-archiviato');
    // Il DDT parlava di 10 kg di burro: il magazzino resta quello dei carichi confermati.
    await page.goto('/inventory?vista=tutti');
    await expect(burroRow(page)).toContainText(STOCK(10));
  });

  test('T6 · i due divieti valgono anche da Telegram', async ({ page, request }) => {
    expect(textOf(await say(request, 'Imposta la soglia minima del burro a 5 kg'))).toContain('Da WhatsApp non si possono modificare le impostazioni.');
    const supplier = await say(request, 'Aggiungi il fornitore Rossi Telegram');
    expect(textOf(supplier)).toContain('Da WhatsApp non si possono aggiungere nuovi fornitori, neppure indirettamente.');
    expect(buttons(supplier)).toHaveLength(0);
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/suppliers');
    await expect(page.getByText('Rossi Telegram')).toHaveCount(0);
  });
});
