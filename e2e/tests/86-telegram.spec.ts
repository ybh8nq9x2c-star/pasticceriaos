// =============================================================================
// TELEGRAM COME BANCO DI PROVA DEL MOTORE — dalla route all'effetto nel sito.
//
// Telegram non è un canale clienti: serve a provare dal telefono lo stesso motore
// di WhatsApp (modules/whatsapp/telegram.ts). Qui l'API di Telegram e OpenCode
// sono SIMULATE da due server locali (Telegram :4793, OpenCode :4792) a cui l'app
// dello stack locale è puntata da scripts/e2e/local.sh. Nessuna chiamata esce
// dalla macchina. Vero è tutto il resto: route, segreto, motore, servizi, sito.
// Pasticceria dedicata del seed («Pasticceria Telegram E2E») con un ordine
// inviato a Bianchi Latticini di 10 kg di burro, la chat del titolare già collegata e
// il fornitore di prova collegato su BakeryOs (per l'ordine dal catalogo condiviso, T7).
// =============================================================================

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import * as http from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import { SUPPLIER_STATE, TELEGRAM_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { note, snap } from '../helpers/audit';
import { db, freshChatWindow, homeFixturesAvailable, telegramCountFixture } from '../helpers/home-fixtures';
import { practiceDdt } from '../../modules/whatsapp/__tests__/ddt-practice.fixture';
import { businessToday, addDays } from '../../lib/business-calendar';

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

// Ogni prova ha un mittente riconoscibile e foto proprie. Gli ordini parziali delle altre prove restano aperti.
function ddtSupplier(orgId: string, label: 'Tiglio' | 'Quercia') {
  const bytes = randomBytes(6);
  const suffix = String.fromCharCode(...bytes.map((b) => 65 + b % 26));
  const name = `Molino ${label} ${suffix}`;
  const supplier = db(`insert into suppliers (organization_id, name, email)
    values ('${orgId}', '${name}', '${label}.${suffix}@example.test') returning id`);
  return { supplier, header: `${name.toUpperCase()} S.R.L.`, seed: bytes.readUIntBE(0, 3) };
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

  // Durante lo streaming la stessa riga può trovarsi anche nel segmento ancora nascosto.
  const burroRow = (page: Page) => page.getByTestId('inventory-row').filter({ visible: true, hasText: 'Burro' });
  /** La riga del magazzino: nome, quantità e unità, senza altre cifre in mezzo («Burro 8 kg», non 18 né 80). */
  // Nome, poi il fornitore se l'anagrafica lo ha (sempre visibile da ac44250: testo senza cifre), poi
  // ESATTAMENTE la quantità: «Burro · Bianchi Latticini · 8 kg» sì, «… 18 kg» no.
  const STOCK = (kg: number) => new RegExp(`Burro(?:[^\\d]*?)\\s*${kg}\\s*kg`);
  // L'ordine si apre dalla lista finché è da gestire; una volta ricevuto finisce nello
  // storico (chiuso): da lì in poi si torna al suo indirizzo.
  let orderUrl = '';
  const openOrder = async (page: Page) => {
    if (orderUrl) { await page.goto(orderUrl); return; }
    await page.goto('/orders');
    const detail = page.getByRole('link', { name: 'Bianchi Latticini' })
      .and(page.locator('a[href^="/orders/"]:not([href*="?"])')).first();
    await expect(detail).toHaveAttribute('href', /^\/orders\/[0-9a-f-]{36}$/);
    await detail.click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}/);
    orderUrl = new URL(page.url()).pathname;
  };

  test('T1 · senza il segreto del webhook non entra nulla', async ({ request }) => {
    const update = { update_id: ++updateId, message: { chat: { id: CHAT, type: 'private' }, text: 'quanto burro mi resta?' } };
    expect((await post(request, update, null)).status()).toBe(403);
    expect((await post(request, update, 'un-altro-segreto')).status()).toBe(403);
    expect(sent).toHaveLength(0);
  });

  test('T2 · solo le chat private collegate: le altre ricevono le istruzioni per collegarsi, i gruppi niente', async ({ request }) => {
    const stranger = await say(request, 'quanto burro mi resta?', CHAT + 1);
    expect(stranger).toHaveLength(1);
    expect(stranger[0].chat_id).toBe(CHAT + 1);
    // 095: non c'è più una sola chat ammessa. Chi non ha collegato la propria chat riceve solo come collegarsi.
    expect(textOf(stranger)).toContain('Questa chat non è collegata a BakeryOs');
    expect(textOf(stranger)).toContain('apri Impostazioni → Telegram, genera il codice');
    // Le parole valgono anche in produzione: mai «sito di prova» in un messaggio del canale.
    expect(textOf(stranger)).not.toContain('di prova');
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
    const residual = page.getByTestId('order-residual-summary').filter({ visible: true });
    await expect(residual).toContainText('Mancano');
    await expect(residual).toContainText('2 kg');
    await expect(residual).toContainText('1 riga');
    await snap(page, 'T3-ordine-residuo-2kg');

    // Secondo tap sullo stesso pulsante: la ricevuta originale, nessun secondo carico.
    const again = await tap(request, confirm);
    expect(textOf(again)).toContain('Già fatto, non lo ripeto');
    await page.goto('/inventory?vista=tutti');
    await expect(burroRow(page)).toContainText(STOCK(8));
    await expect(burroRow(page)).toContainText('Atteso 2 kg');
    await openOrder(page);
    await expect(residual).toContainText('2 kg');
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
    // Un DDT archiviato sta sotto «Archiviati».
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
    expect(textOf(await say(request, 'Imposta la soglia minima del burro a 5 kg'))).toContain('Da questa chat non si possono modificare le impostazioni.');
    const supplier = await say(request, 'Aggiungi il fornitore Rossi Telegram');
    expect(textOf(supplier)).toContain('Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente.');
    expect(buttons(supplier)).toHaveLength(0);
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/suppliers');
    await expect(page.getByText('Rossi Telegram')).toHaveCount(0);
  });

  test('T7 · ordine a un fornitore collegato a BakeryOs: dal suo catalogo condiviso al suo sito, poi annullo', async ({ page, request, browser }) => {
    // Il seed collega la pasticceria Telegram al fornitore di prova (stessa RPC del sito).
    const LINKED = process.env.E2E_SUPPLIER_ORG_NAME;
    test.skip(!LINKED, 'fornitore collegato assente (manca il seed locale)');
    test.setTimeout(120_000);
    // Le prove sopra hanno già scritto alla stessa chat in questo minuto: il limite dei messaggi riparte da qui.
    const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    if (homeFixturesAvailable && TG_ORG) freshChatWindow(TG_ORG);
    const supplierSide = await browser.newContext({ storageState: SUPPLIER_STATE });
    const sp = await supplierSide.newPage();
    const received = sp.locator('table tbody tr', { hasText: 'Pasticceria Telegram E2E' });
    await sp.goto('/supplier/orders?stato=in_attesa');
    const before = await received.count();

    // Il titolare nomina i propri ingredienti; l'ordine si fa con le voci e i prezzi del fornitore.
    const out = await say(request, `Ordina 5 kg di burro e 25 kg di farina 00 a ${LINKED}`);
    const summary = textOf(out);
    expect(summary).toContain(`Ordine a ${LINKED} (collegato a BakeryOs)`);
    expect(summary).toMatch(/• Burro 82% m\.g\. \(hai scritto «Burro»\): 5 kg × €\d+,\d{2}\/kg = €[\d.]+,\d{2}/);
    expect(summary).toMatch(/• farina 00: 25 kg × €\d+,\d{2}\/kg = €[\d.]+,\d{2}/);
    expect(summary).toMatch(/Totale: €[\d.]+,\d{2}/);
    expect(summary).toContain('non c\'è una bozza');
    expect(confirmOf(out)?.text).toBe('Invia ordine');
    note(`T7: riepilogo = ${summary.split('\n').slice(0, 4).join(' | ')}`);

    // Prima del tap al fornitore non arriva nulla; un «ok» scritto non invia.
    expect(textOf(await say(request, 'ok'))).toContain('tocca il pulsante «Invia ordine»');
    await sp.reload();
    await expect(received).toHaveCount(before);

    const confirm = confirmOf(out)!.callback_data;
    const done = textOf(await tap(request, confirm));
    expect(done).toContain(`Ordine inviato a ${LINKED} su BakeryOs (inviato)`);
    expect(done).toContain('• Burro 82% m.g.: 5 kg');
    expect(done).toContain('• farina 00: 25 kg');

    // Sul sito del fornitore: un ordine in attesa in più, con le sue voci.
    await sp.reload();
    await expect(received).toHaveCount(before + 1);
    await received.first().getByRole('link', { name: /Apri/ }).click();
    await sp.waitForURL(/\/supplier\/orders\/[0-9a-f-]{36}/);
    const supplierOrderUrl = new URL(sp.url()).pathname;
    await expect(sp.getByText('Burro 82% m.g.').filter({ visible: true }).first()).toBeVisible();
    await expect(sp.getByText('farina 00').filter({ visible: true }).first()).toBeVisible();
    await expect(sp.getByText('Totale ordine').filter({ visible: true }).first()).toBeVisible();
    await snap(sp, 'T7-fornitore-ordine-ricevuto');

    // Secondo tap: la ricevuta originale, nessun secondo ordine.
    expect(textOf(await tap(request, confirm))).toContain('Già fatto, non lo ripeto');
    await sp.goto('/supplier/orders?stato=in_attesa');
    await expect(received).toHaveCount(before + 1);

    // Lato pasticceria: l'ordine è fra quelli ai collegati e nello stato ordini in chat.
    expect(textOf(await say(request, 'A che punto sono gli ordini?'))).toContain(`${LINKED} · su BakeryOs · inviato`);
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/marketplace/orders');
    await expect(page.locator('table tbody tr', { hasText: LINKED! }).filter({ hasText: 'Inviato' })).toHaveCount(1);
    await snap(page, 'T7-pasticceria-ordine-inviato');

    // Finché il fornitore non lo accetta si annulla dalla chat, sempre con conferma.
    const cancel = await say(request, `Annulla l'ordine a ${LINKED}`);
    expect(textOf(cancel)).toContain(`Annullare l'ordine a ${LINKED} su BakeryOs (inviato)`);
    await sp.goto(supplierOrderUrl);
    await expect(sp.getByText('Annullato', { exact: true }).filter({ visible: true })).toHaveCount(0);
    expect(textOf(await tap(request, confirmOf(cancel)!.callback_data))).toContain('annullato');
    await sp.reload();
    await expect(sp.getByText('Annullato', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await snap(sp, 'T7-fornitore-ordine-annullato');
    await sp.goto('/supplier/orders?stato=in_attesa');
    await expect(received).toHaveCount(before);
    await supplierSide.close();
  });
  test('T8 · R1: conteggio proposto su Telegram, visto e confermato dal SITO; il pulsante in chat risulta consumato', async ({ page, request }) => {
    const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    if (homeFixturesAvailable && TG_ORG) freshChatWindow(TG_ORG);
    // Fixture propria: Farina 00 alla scorta del seed (0 kg, senza lotti) e nessuna proposta aperta
    // lasciata da giri precedenti. Senza, un secondo giro sullo stesso DB trovava già «Farina 00 30 kg».
    if (homeFixturesAvailable && TG_ORG) telegramCountFixture(TG_ORG, TELEGRAM_OWNER!.email);
    const readings = mimo.calls;
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    const farina30 = (p: Page) => p.getByTestId('inventory-row').filter({ hasText: /Farina 00(?:[^\d]*?)\s*30\s*kg/ });
    await page.goto('/inventory?vista=tutti');
    await expect(page.getByTestId('inventory-row').first()).toBeVisible();
    await expect(farina30(page)).toHaveCount(0);

    const out = await say(request, 'ho contato 30 kg di farina 00');
    expect(textOf(out)).toContain('Conteggio di Farina 00');
    const confirm = confirmOf(out)!.callback_data;
    const [, proposalId, revision] = confirm.split(':');
    const linked = `/activity?coda=oggi&proposta=${proposalId}&revisione=${revision}`;
    expect(textOf(out).replaceAll('&amp;', '&')).toContain(linked);
    await page.goto(linked);
    await expect(page.getByTestId('channel-proposal')).toHaveCount(1);
    await expect(page.getByTestId('channel-proposal')).toContainText('Conteggio di Farina 00');
    await expect(page.getByRole('button', { name: 'Registra 30 kg' })).toBeVisible();

    // La stessa proposta, nello stesso stato, nella coda «Da confermare» del sito.
    await page.goto('/activity?coda=oggi');
    const card = page.getByTestId('channel-proposal').filter({ hasText: 'Conteggio di Farina 00' });
    await expect(card).toHaveCount(1);
    for (const line of textOf(out).split('\n').filter((l) => /30\s?kg/.test(l)).slice(0, 1)) await expect(card).toContainText(line.replace(/^[•\s]+/, ''));
    await snap(page, 'T8-da-confermare-proposta-dalla-chat');
    await card.getByRole('button', { name: 'Registra 30 kg' }).click();
    await expect(card.getByTestId('channel-proposal-outcome').first()).toContainText('conteggio salvato');
    // Dopo la rilettura del server la proposta non è più aperta, ma l'esito resta sulla carta confermata qui.
    await expect(page.getByTestId('channel-proposals')).toHaveAttribute('data-open', '0');
    await expect(card.getByTestId('channel-proposal-outcome').first()).toContainText('conteggio salvato');
    await expect(page.getByTestId('recent-receipts')).toHaveCount(0);
    await expect(page.getByTestId('mobile-decisions-link')).not.toContainText('proposta pronta qui');
    await snap(page, 'T8-confermata-dal-sito');
    await page.getByRole('navigation', { name: 'Decisioni e ricevute' }).getByRole('link', { name: 'Ricevute' }).click();
    await expect(page.getByTestId('recent-receipts')).toContainText(/conteggio salvato/i);
    await expect(page.getByTestId('channel-proposal')).toHaveCount(0);

    // Il pulsante in chat non applica una seconda volta: risponde con la ricevuta di allora.
    expect(textOf(await tap(request, confirm))).toContain('Già fatto, non lo ripeto');
    await page.goto(linked);
    await expect(page.getByRole('heading', { name: 'Ricevuta', exact: true })).toBeVisible();
    await expect(page.getByText(/conteggio salvato/i).first()).toBeVisible();
    await expect(page.getByTestId('channel-proposal')).toHaveCount(0);
    await page.goto('/inventory?vista=tutti');
    await expect(farina30(page)).toHaveCount(1);
    await page.goto('/activity?coda=oggi');
    await expect(page.getByTestId('channel-proposal')).toHaveCount(0);
    // Testo digitato e tap: nessuna chiamata al modello.
    expect(mimo.calls).toBe(readings);
  });

  test('T9 · DDT → «merce arrivata», apertura e conferma del carico, il sito mostra documento, provenienza e riga rimasta aperta', async ({ page, request }) => {
    test.setTimeout(120_000);
    const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    if (homeFixturesAvailable && TG_ORG) {
      freshChatWindow(TG_ORG);
      // Se il test gira da solo, manca il conteggio iniziale di Farina 00 eseguito in T8.
      db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by)
          select p.organization_id, p.id, 'manual_adjustment', 30, 'kg', 'T9 · conteggio di prova', m.user_id
          from ingredient_products p join org_members m on m.organization_id = p.organization_id and m.role = 'owner'
          where p.organization_id = '${TG_ORG}' and lower(p.name) = 'farina 00'
            and not exists (select 1 from inventory_movements where ingredient_product_id = p.id) limit 1`);
    }
    const readings = mimo.calls;
    const fileId = `arrivo${Date.now()}`;
    files.set(fileId, png((Date.now() + 7) % 16_000_000));
    // Documento sintetico a colonne: 4 colli, U.M. KG, quantità 40,0; una riga in un'unità non convertibile.
    mimo.next = {
      text: [
        'MOLINO VERDI S.R.L.', 'Via dei Mulini 12 - 00000 Città Sintetica (XX)', 'P. IVA 00000000000 - SDI: XXXX0XX', 'Documento di Trasporto',
        'Codice Cliente: 0000000009999 | Data Documento: 03/12/2026 | Numero Documento: 7790',
        'Pagamento: 30 giorni fine mese | Causale del trasporto: Vendita | Pag. 1', '',
        'Codice | Descrizione | Colli | U.M. | Quantità',
        'FC10 | FARINA PER CROISSANT 10KG | 4 | KG | 40,0',
        'VAN0250 | PASTA VANIGLIA BARATTOLO 250GR | 1 | CFZ | 1',
        '', 'Trasporto a mezzo ______ Vettore',
        'N Colli 5 | Peso Netto | Peso Lordo | Data e Ora del Trasporto 03/12/2026 05:00 | Aspetto esterno dei beni',
        'Firma conducente', 'Annotazioni', 'Firma destinatario',
      ].join('\n'),
      issues: [],
      status: 'leggibile',
    };
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    const croissant = (p: Page) => p.getByTestId('inventory-row').filter({ visible: true, hasText: 'Farina per croissant 10kg' });
    await page.goto('/inventory?vista=tutti');
    await expect(page.getByTestId('inventory-row').first()).toBeVisible();
    await expect(croissant(page)).toHaveCount(0);
    const farina00 = (p: Page) => p.getByTestId('inventory-row').filter({ visible: true, hasText: 'Farina 00' });
    const farinaBefore = (await farina00(page).first().innerText()).replace(/\s+/g, ' ');

    const from = sent.length;
    const docs = await page.context().newPage();
    await docs.setViewportSize({ width: 390, height: 844 });
    await docs.goto('/documents?q=7790');
    const main = docs.getByRole('main');
    await expect(main.getByTestId('documents-empty')).toBeVisible();
    await docs.evaluate(() => window.dispatchEvent(new Event('blur')));
    const photo = { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, photo: [{ file_id: fileId, width: 960, height: 1280, file_size: files.get(fileId)!.length }] } };
    expect((await post(request, photo)).status()).toBe(200);
    await expect.poll(() => buttons(sent.slice(from)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(mimo.calls).toBe(readings + 1);

    // Un tocco su «Merce arrivata» salva il file prima della conferma delle quantità.
    const opening = buttons(sent.slice(from)).find(b => b.text === 'Merce arrivata');
    expect(opening).toBeTruthy();
    let step = await tap(request, opening!.callback_data);
    expect(textOf(step)).toContain('Magazzino › Documenti › Attivi');
    const documentPath = /\/documents\/[0-9a-f-]{36}/u.exec(textOf(step))?.[0];
    expect(documentPath).toBeTruthy();
    await docs.evaluate(() => window.dispatchEvent(new Event('focus')));
    const card = main.getByTestId('document-card');
    await expect(card).toHaveAttribute('href', documentPath! + '?ritorno=' + encodeURIComponent('/documents?q=7790'));
    await snap(docs, 'T9-documenti-prima-del-carico');
    await docs.goto('/documents?stato=archived&q=7790');
    await docs.getByRole('link', { name: 'Cerca nei DDT attivi' }).click();
    await expect(card).toHaveAttribute('href', documentPath! + '?ritorno=' + encodeURIComponent('/documents?tipo=delivery_note&q=7790'));
    await card.click();
    await expect(main.getByAltText('Documento allegato')).toBeVisible();
    await expect(main.getByTestId('doc-link-receipt')).toBeVisible();
    await expect(main.getByTestId('doc-line-quantity')).toHaveText([/40\s*kg/, /1\s*CFZ\s*Da verificare/]);
    await snap(docs, 'T9-ddt-prima-del-carico');
    await docs.close();
    // Due scelte necessarie, nessun
    // «Registra carico» finché restano: la farina somiglia a «Farina 00» (non la collego da solo) e la riga in
    // CFZ non ha una quantità che posso caricare. Ogni risposta si salva nella pratica con «Salva».
    const chosen: string[] = [];
    const asked: string[] = [];
    for (let i = 0; i < 8 && confirmOf(step)?.text !== 'Registra carico'; i++) {
      const save = buttons(step).find((b) => b.text === 'Salva');
      const choice = save ?? buttons(step).find((b) => b.text === 'Prodotti nuovi' || b.text === 'Prodotto nuovo' || b.text === 'Lascia aperta' || b.text === 'Arrivo effettivo');
      expect(choice, textOf(step)).toBeTruthy();
      asked.push(textOf(step));
      if (!save) chosen.push(choice!.text);
      step = await tap(request, choice!.callback_data);
    }
    expect([...chosen].sort()).toEqual(['Arrivo effettivo', 'Lascia aperta', 'Prodotti nuovi']);
    // Su uno stack già usato la stessa pratica si riprende, non se ne apre una seconda.
    expect(asked.join('\n')).toMatch(/Pratica aperta: DDT 7790|Il DDT 7790 di Molino Verdi del 03\/12\/2026 ha già una pratica/);
    expect(asked.join('\n')).toContain('r.1 Farina per croissant 10kg → «Farina 00» (kg)');
    expect(asked.join('\n')).toMatch(/sul DDT 1 CFZ/);
    // Il prodotto nuovo nasce al «Salva» dei collegamenti, e quel passo lo dichiara (scorta 0, nessun carico).
    expect(asked.join('\n')).toContain('Creo il prodotto «Farina per croissant 10kg» (fornitore Molino Verdi, senza prezzo, scorta 0).');

    const summary = textOf(step);
    expect(summary).toContain('• r.1 Farina per croissant 10kg · 40 kg');
    expect(summary).toContain('Restano aperte, non le carico (1)');
    expect(summary).not.toMatch(/· 4 kg|· 400 kg|· 10 kg/);
    expect(confirmOf(step)?.text).toBe('Registra carico');
    note(`T9: riepilogo = ${summary.split('\n').slice(0, 6).join(' | ')}`);

    // Il DDT è già visibile. Il nuovo prodotto non ha ancora una giacenza.
    await page.reload();
    await expect(farina00(page)).toHaveCount(1);
    await expect(croissant(page)).toHaveCount(0);

    const confirm = confirmOf(step)!.callback_data;
    const done = textOf(await tap(request, confirm));
    expect(done).toContain('Farina per croissant 10kg');
    expect(done).toContain('Righe ancora aperte (1)');
    expect(done).toContain('Pratica aperta per ciò che manca');

    // Sul sito: il prodotto nuovo con 40 kg; «Farina 00» non ha ricevuto nulla da questo documento.
    await page.reload();
    await expect(croissant(page)).toHaveCount(1);
    await expect(croissant(page)).toContainText(/40\s*kg/);
    await expect(farina00(page)).toHaveCount(1);
    expect((await farina00(page).innerText()).replace(/\s+/g, ' ')).toBe(farinaBefore);
    await snap(page, 'T9-magazzino-prodotto-nuovo-40kg');

    // Lo stesso lavoro nella pagina del ricevimento: documento, provenienza e riga rimasta aperta.
    await page.goto('/receipts?tab=open');
    await page.locator('a[href^="/receipts/"]', { hasText: 'DDT 7790' }).first().click();
    await page.waitForURL(/\/receipts\/[0-9a-f-]{36}/);
    await expect(page.getByText('1 riga del DDT da verificare', { exact: false })).toBeVisible();
    // Una riga aperta contiene anche il menu dei prodotti: le righe si riconoscono da ciò che riporta il documento.
    const row = (documented: string) => page.locator('li[id^="receipt-line-"]').filter({ has: page.getByTestId('receipt-line-document').filter({ hasText: documented }) });
    const flour = row('Sul DDT: 40 kg');
    await expect(flour).toHaveCount(1);
    await expect(flour).toContainText('Farina per croissant 10kg');
    await expect(flour.getByTestId('receipt-line-document')).toContainText('ricevuto come da DDT');
    await expect(flour.getByTestId('receipt-line-open')).toHaveCount(0);
    const vanilla = row('Sul DDT: 1 CFZ');
    await expect(vanilla).toHaveCount(1);
    await expect(vanilla).toContainText('PASTA VANIGLIA BARATTOLO 250GR');
    await expect(vanilla.getByTestId('receipt-line-document')).not.toContainText('ricevuto');
    await expect(vanilla.getByTestId('receipt-line-open')).toContainText('Da collegare.');
    await expect(vanilla.getByTestId('receipt-line-open')).toContainText('Lasciata aperta: confezione da convertire');
    await snap(page, 'T9-ricevimento-documento-e-riga-aperta');

    // Secondo tap: la ricevuta di allora, nessun secondo carico né un secondo prodotto.
    expect(textOf(await tap(request, confirm))).toContain('Già fatto, non lo ripeto');
    await page.goto('/inventory?vista=tutti');
    await expect(croissant(page)).toHaveCount(1);
    await expect(croissant(page)).toContainText(/40\s*kg/);
    expect(mimo.calls).toBe(readings + 1);
  });

  test('T10 · due DDT dello stesso ordine: un ricevimento, due pratiche e due foto; ogni «Registra carico» carica solo il suo DDT', async ({ page, request }) => {
    test.setTimeout(180_000);
    const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    test.skip(!homeFixturesAvailable || !TG_ORG, 'serve il database dello stack locale per l\'ordine di prova');
    freshChatWindow(TG_ORG);
    const one = (sql: string) => db(sql).split('\n')[0] ?? '';
    const { supplier, header, seed: photoSeed } = ddtSupplier(TG_ORG, 'Tiglio');
    const owner = one(`select user_id from org_members where organization_id = '${TG_ORG}' and role = 'owner' limit 1`);
    expect(supplier && owner).toBeTruthy();
    const ingredient = (name: string) => one(`select id from ingredient_products where organization_id = '${TG_ORG}' and lower(name) = lower('${name}') limit 1`)
      || one(`insert into ingredient_products (organization_id, supplier_id, name, unit) values ('${TG_ORG}', '${supplier}', '${name}', 'kg') returning id`);
    const flourId = ingredient('Farina 00');
    const sugarId = ingredient('Zucchero');
    const orderId = one(`insert into purchase_orders (organization_id, supplier_id, status, order_date, sent_at, created_by) values ('${TG_ORG}', '${supplier}', 'sent', (now() at time zone 'Europe/Rome')::date, now(), '${owner}') returning id`);
    db(`insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values ('${orderId}', '${flourId}', 10, 0, 'kg'), ('${orderId}', '${sugarId}', 10, 0, 'kg')`);
    const stock = (id: string) => Number(one(`select coalesce((select current_quantity from inventory_levels where ingredient_product_id = '${id}'), 0)`));
    const flour0 = stock(flourId);
    const sugar0 = stock(sugarId);

    const n1 = String(60_000 + (Date.now() % 9_999));
    const n2 = String(Number(n1) + 1);
    // Date diverse: il pannello e la pagina del documento devono mostrare ciascuno la sua.
    const dates: Record<string, string> = { [n1]: '28/11/2026', [n2]: '27/11/2026' };
    const ddt = (number: string, rows: string[]) => [
      header, 'Via dei Mulini 12 - 00000 Città Sintetica (XX)', 'P. IVA 00000000000 - SDI: XXXX0XX', 'Documento di Trasporto',
      `Codice Cliente: 0000000009999 | Data Documento: ${dates[number]} | Numero Documento: ${number}`, '',
      'Codice | Descrizione | Colli | U.M. | Quantità | Scadenza', ...rows, '', 'Firma conducente', 'Firma destinatario',
    ].join('\n');
    const photos: Record<string, Buffer> = { [n1]: png(photoSeed), [n2]: png(photoSeed + 1) };
    expect(photos[n1].equals(photos[n2])).toBe(false);
    const sendPhoto = async (number: string, rows: string[]) => {
      const fileId = `ddt${number}x${Date.now()}`;
      files.set(fileId, photos[number]);
      mimo.next = { text: ddt(number, rows), issues: [], status: 'leggibile' };
      const from = sent.length;
      const update = { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, caption: 'merce arrivata', photo: [{ file_id: fileId, width: 960, height: 1280, file_size: photos[number].length }] } };
      expect((await post(request, update)).status()).toBe(200);
      await expect.poll(() => buttons(sent.slice(from)).length, { timeout: 30_000 }).toBeGreaterThan(0);
      const out = sent.slice(from);
      const opening = confirmOf(out);
      return opening?.text === 'Apri pratica' ? tap(request, opening.callback_data) : out;
    };
    /** «Salva» e «Collega» finché arriva «Registra carico»; dove serve sceglie `choose` (es. «Lascia aperta»). */
    const drive = async (step: Sent[], choose: string[] = []) => {
      for (let i = 0; i < 10 && confirmOf(step)?.text !== 'Registra carico'; i++) {
        const b = buttons(step).find((x) => x.text === 'Salva' || x.text === 'Collega' || x.text === 'Arrivo effettivo') ?? buttons(step).find((x) => choose.includes(x.text));
        expect(b, textOf(step)).toBeTruthy();
        step = await tap(request, b!.callback_data);
      }
      expect(confirmOf(step)?.text, textOf(step)).toBe('Registra carico');
      return step;
    };

    // 1) DDT n1: zucchero 8 su 10 caricato; la farina (4 CFZ) resta aperta.
    let step = await drive(await sendPhoto(n1, ['FAR1 | FARINA 00 | 4 | CFZ | 4,0 | 31/03/2027', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0 | 30/06/2027']), ['Lascia aperta']);
    expect(textOf(step)).toMatch(/Pronte da caricare \(1\):\n• r\.2 Zucchero · 8 kg/);
    const firstDone = textOf(await tap(request, confirmOf(step)!.callback_data));
    expect(firstDone).toContain('• Zucchero: 8 kg');
    const receiptId = /\/receipts\/([0-9a-f-]{36})/.exec(firstDone)![1];
    // 2) Ripresa del n1: la farina arrivata è 4 kg → «Salva» = bozza; NON si conferma.
    expect(textOf(await say(request, `riprendi DDT ${n1}`))).toMatch(/Farina 00: sul DDT 4 CFZ/);
    step = await drive(await say(request, '4 kg'));
    expect(textOf(step)).toMatch(new RegExp(`Registra carico · DDT ${n1}[\\s\\S]*Farina 00[^\\n]*4 kg`));
    // 3) DDT n2 sulla stessa sessione: solo il suo zucchero, la farina del n1 resta al collega.
    step = await drive(await sendPhoto(n2, ['ZUC1 | ZUCCHERO | 1 | KG | 5,0 | 30/06/2027']));
    const preview = textOf(step);
    expect(preview).toContain('questo DDT entra nella stessa sessione dell\'ordine');
    expect(preview).toMatch(/2 kg sull'ordine \+ 3 kg fuori ordine/);
    expect(preview).toContain(`• Farina 00 · 4 kg (DDT ${n1})`);
    const done = textOf(await tap(request, confirmOf(step)!.callback_data));
    expect(done).toMatch(/Caricato \(2 righe\):\n• Zucchero: 2 kg[^\n]*\n• Zucchero: 3 kg[^\n]*fuori ordine/);
    expect(done).not.toContain('Farina');
    expect(done).toContain(`/receipts/${receiptId}`);
    expect(stock(sugarId)).toBe(sugar0 + 13);
    expect(stock(flourId)).toBe(flour0);
    note(`T10: ricevuta ${n2} = ${done.split('\n').slice(0, 4).join(' | ')}`);

    // 4) Ciò che vede chi lavora: una pagina, due pratiche, due documenti, due foto diverse.
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    const deepLink = done.match(/\/receipts\/[0-9a-f-]{36}\?ddt=[0-9a-f-]{36}#pratica-in-chat/u)?.[0];
    expect(deepLink).toBeTruthy();
    // Dopo il login può mancare il frammento. Il DDT richiamato dalla chat deve comunque essere il primo.
    await page.goto(deepLink!.split('#')[0]);
    const panels = page.getByTestId('receipt-practice');
    await expect(panels.first()).toContainText(`Pratica del DDT ${n2}`);
    await expect(panels.first()).toContainText('DDT aperto dalla chat');
    // Visibili davvero (non il segmento ancora nascosto dietro lo scheletro): è ciò che vede chi lavora.
    await expect(panels.first()).toBeVisible();
    await expect(panels).toHaveCount(2);
    const p1 = panels.filter({ hasText: `Pratica del DDT ${n1} del 28 nov` });
    const p2 = panels.filter({ hasText: `Pratica del DDT ${n2} del 27 nov` });
    await expect(p1).toHaveCount(1);
    await expect(p2).toHaveCount(1);
    await expect(p1.getByTestId('practice-line')).toHaveCount(2);
    const flourLine = p1.getByTestId('practice-line').filter({ hasText: 'Farina 00' });
    await expect(flourLine).toContainText('Sul DDT: 4 CFZ');
    await expect(flourLine.getByTestId('practice-line-pending')).toBeVisible();
    await expect(flourLine.getByTestId('practice-line-pending')).toContainText('Da confermare: 4 kg');
    await expect(p1.getByTestId('practice-line').filter({ hasText: 'Zucchero' })).toContainText('caricate 8 kg');
    await expect(p2.getByTestId('practice-line')).toHaveCount(1);
    await expect(p2.getByTestId('practice-line')).toContainText('Ricevute: 5 kg');
    await expect(p2.getByTestId('practice-line')).toContainText('caricate 5 kg');
    await expect(p2.getByTestId('practice-line-pending')).toHaveCount(0);
    await expect(p1.getByTestId('receipt-document')).toBeVisible();
    await expect(p2.getByTestId('receipt-other-document')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Apri documento →' })).toHaveCount(2);
    await p2.scrollIntoViewIfNeeded();
    await snap(page, 'T10-ricevimento-due-pratiche');

    const openDocument = async (link: ReturnType<Page['getByTestId']>, number: string, day: string, rows: string[]) => {
      await page.goto(`/receipts/${receiptId}`);
      await expect(link).toBeVisible();
      await link.getByRole('link', { name: 'Apri documento →' }).click();
      await page.waitForURL(/\/documents\/[0-9a-f-]{36}/);
      await expect(page.locator('h1')).toContainText(number);
      await expect(page.getByText(day).first()).toBeVisible();
      for (const r of rows) await expect(page.getByText(r, { exact: false }).first()).toBeVisible();
      const img = page.getByRole('img', { name: 'Documento allegato' });
      await expect(img).toBeVisible();
      const src = await img.getAttribute('src');
      const file = await request.get(src!);
      expect(file.ok()).toBe(true);
      await snap(page, number === n1 ? 'T10-documento-1' : 'T10-documento-2');
      // Anche il secondo DDT deve riaprire lo stesso ricevimento con la sua pratica in testa.
      const documentId = new URL(page.url()).pathname.split('/').pop()!;
      const back = page.getByTestId('doc-link-receipt').getByRole('link');
      const href = `/receipts/${receiptId}?ddt=${documentId}&da=documenti#pratica-documento`;
      await expect(back).toHaveAttribute('href', href);
      await back.click();
      await expect(page).toHaveURL(new URL(href, page.url()).href);
      await expect(panels).toHaveCount(2);
      await expect(panels.first().locator('#pratica-documento')).toContainText(`Pratica del DDT ${number}`);
      await expect(panels.first()).not.toContainText('DDT aperto dalla chat');
      await expect(panels.first().getByRole('link', { name: 'Apri documento →' })).toHaveAttribute('href', `/documents/${documentId}`);
      return Buffer.from(await file.body());
    };
    const first = await openDocument(page.getByTestId('receipt-document'), n1, '28 novembre 2026', ['FARINA 00', 'ZUCCHERO']);
    const second = await openDocument(page.getByTestId('receipt-other-document').filter({ hasText: `n. ${n2}` }), n2, '27 novembre 2026', ['ZUCCHERO']);
    expect(first.equals(photos[n1])).toBe(true);
    expect(second.equals(photos[n2])).toBe(true);
  });

  test('T11 · più lotti sulla stessa riga del DDT oltre il residuo: una foto in Telegram, poi il tablet registra il DDT; LZA e LZB ritrovati, la ricevuta dice dove sono i 5 kg', async ({ page, request }) => {
    test.setTimeout(180_000);
    const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    test.skip(!homeFixturesAvailable || !TG_ORG, 'serve il database dello stack locale per l\'ordine di prova');
    freshChatWindow(TG_ORG);
    const one = (sql: string) => db(sql).split('\n')[0] ?? '';
    const { supplier, header, seed: photoSeed } = ddtSupplier(TG_ORG, 'Quercia');
    const owner = one(`select user_id from org_members where organization_id = '${TG_ORG}' and role = 'owner' limit 1`);
    expect(supplier && owner).toBeTruthy();
    const ingredient = (name: string) => one(`select id from ingredient_products where organization_id = '${TG_ORG}' and lower(name) = lower('${name}') limit 1`)
      || one(`insert into ingredient_products (organization_id, supplier_id, name, unit) values ('${TG_ORG}', '${supplier}', '${name}', 'kg') returning id`);
    const flourId = ingredient('Farina 00');
    const sugarId = ingredient('Zucchero');
    const orderId = one(`insert into purchase_orders (organization_id, supplier_id, status, order_date, sent_at, created_by) values ('${TG_ORG}', '${supplier}', 'sent', (now() at time zone 'Europe/Rome')::date, now(), '${owner}') returning id`);
    db(`insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values ('${orderId}', '${flourId}', 10, 0, 'kg'), ('${orderId}', '${sugarId}', 10, 0, 'kg')`);
    const stock = (id: string) => Number(one(`select coalesce((select current_quantity from inventory_levels where ingredient_product_id = '${id}'), 0)`));
    const sugarOrder = () => Number(one(`select quantity_received from order_line_items where purchase_order_id = '${orderId}' and ingredient_product_id = '${sugarId}'`));
    const flour0 = stock(flourId);
    const sugar0 = stock(sugarId);

    const n1 = String(70_000 + (Date.now() % 20_000));
    const n2 = String(Number(n1) + 1);
    const ddt = (number: string, rows: string[]) => [
      header, 'Via dei Mulini 12 - 00000 Città Sintetica (XX)', 'P. IVA 00000000000 - SDI: XXXX0XX', 'Documento di Trasporto',
      `Codice Cliente: 0000000009999 | Data Documento: 28/11/2026 | Numero Documento: ${number}`, '',
      'Codice | Descrizione | Colli | U.M. | Quantità | Lotto | Scadenza', ...rows, '', 'Firma conducente', 'Firma destinatario',
    ].join('\n');
    const sendPhoto = async (number: string, rows: string[], seed: number) => {
      const fileId = `ddt${number}x${Date.now()}`;
      files.set(fileId, png(seed));
      mimo.next = { text: ddt(number, rows), issues: [], status: 'leggibile' };
      const from = sent.length;
      const update = { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, caption: 'merce arrivata', photo: [{ file_id: fileId, width: 960, height: 1280, file_size: 2048 }] } };
      expect((await post(request, update)).status()).toBe(200);
      await expect.poll(() => buttons(sent.slice(from)).length, { timeout: 30_000 }).toBeGreaterThan(0);
      const out = sent.slice(from);
      const opening = confirmOf(out);
      return opening?.text === 'Apri pratica' ? tap(request, opening.callback_data) : out;
    };
    /** I tocchi di chi riceve («Salva», «Collega», poi `choose`) finché il testo dice `until`. */
    const drive = async (step: Sent[], until: RegExp, choose: string[] = []) => {
      for (let i = 0; i < 10 && !until.test(textOf(step)); i++) {
        const b = buttons(step).find((x) => x.text === 'Salva' || x.text === 'Collega' || x.text === 'Arrivo effettivo') ?? buttons(step).find((x) => choose.includes(x.text));
        expect(b, textOf(step)).toBeTruthy();
        step = await tap(request, b!.callback_data);
      }
      expect(textOf(step)).toMatch(until);
      return step;
    };

    // 1) DDT n1: zucchero 8 su 10 caricato; la farina resta in bozza (4 kg). Restano 2 kg di zucchero.
    let step = await drive(await sendPhoto(n1, ['FAR1 | FARINA 00 | 4 | CFZ | 4,0 | LF1 | 31/03/2027', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0 | LZ0 | 30/06/2027'], photoSeed), /Registra carico/, ['Lascia aperta']);
    const firstDone = textOf(await tap(request, confirmOf(step)!.callback_data));
    expect(firstDone).toContain('• Zucchero: 8 kg');
    const receiptId = /\/receipts\/([0-9a-f-]{36})/.exec(firstDone)![1];
    expect(textOf(await say(request, `riprendi DDT ${n1}`))).toMatch(/Farina 00: sul DDT 4 CFZ/);
    await drive(await say(request, '4 kg'), new RegExp(`Registra carico · DDT ${n1}`));
    expect(sugarOrder()).toBe(8);

    // 2) DDT n2: 5 kg di zucchero, 1 kg lotto LZA + 4 kg lotto LZB. L'indicazione all'operatore: i lotti.
    step = await drive(await sendPhoto(n2, ['ZUC1 | ZUCCHERO | 1 | KG | 5,0 | LZA + LZB | 31/03/2027 + 30/09/2027'], photoSeed + 1), /in 2 lotti/);
    expect(textOf(step)).toMatch(/Zucchero: 5 kg sul DDT in 2 lotti — LZA \(scad\. 31\/03\/2027\) e LZB \(scad\. 30\/09\/2027\)/);
    step = await say(request, '1 + 4');
    expect(textOf(step)).toContain('1 kg lotto LZA (scad. 31/03/2027) + 4 kg lotto LZB (scad. 30/09/2027) = 5 kg');
    step = await drive(step, /Registra carico · DDT/);
    const preview = textOf(step);
    note(`T11: anteprima ${n2} =\n${preview}`);
    expect(preview).toMatch(/• r\.1 Zucchero · 5 kg sul DDT \(ordinati 10 kg\) \(2 kg sull'ordine \+ 3 kg fuori ordine\)/);
    expect(preview).toMatch(/sull'ordine 2 kg: 1 kg lotto LZA[^\n]*scad\. 31\/03\/2027[^\n]*\+ 1 kg lotto LZB[^\n]*scad\. 30\/09\/2027/);
    expect(preview).toMatch(/3 kg fuori ordine, dalla riga del DDT: 3 kg lotto LZB[^\n]*scad\. 30\/09\/2027/);
    expect(preview).toContain(`• Farina 00 · 4 kg (DDT ${n1})`);
    expect(preview).not.toMatch(/non si legge|si divide dall'app/);

    // 2b) Da qui il turno passa al tablet: tutto nell'app. Prima del tocco il pannello della pratica del n2 mostra la
    // stessa anteprima della chat: 5 kg ricevuti, 2 sull'ordine e 3 fuori ordine, i due lotti e le scadenze. La barra
    // della conferma intera rimanda a questo pannello (il n2, non il n1 che ha la prima riga dello zucchero).
    const aiBefore = mimo.calls;
    await page.setViewportSize({ width: 768, height: 1024 });
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto(`/receipts/${receiptId}`);
    await expect(page.getByTestId('receipt-over-residual-practice')).toContainText(`Dal DDT ${n2}: usa «Registra questo DDT» nel pannello della pratica`);
    await expect(page.getByTestId('receipt-over-residual-practice')).not.toContainText(n1);
    const p2 = page.getByTestId('receipt-practice').filter({ hasText: `Pratica del DDT ${n2}` });
    await expect(p2).toHaveCount(1);
    // Il n1 ha solo la farina in bozza (la sua riga non è di questo DDT): il suo pannello non registra lo zucchero.
    const register = p2.getByTestId('practice-register');
    const sitePreview = register.getByTestId('practice-register-preview');
    await expect(sitePreview).toContainText('Zucchero · 5 kg sul DDT (ordinati 10 kg) (2 kg sull\'ordine + 3 kg fuori ordine)');
    await expect(sitePreview).toContainText(/sull'ordine 2 kg: 1 kg lotto LZA[^\n]*scad\. 31\/03\/2027[^\n]*\+ 1 kg lotto LZB[^\n]*scad\. 30\/09\/2027/);
    await expect(sitePreview).toContainText(/3 kg fuori ordine, dalla riga del DDT: 3 kg lotto LZB[^\n]*scad\. 30\/09\/2027/);
    await expect(sitePreview).toContainText(`Farina 00 · 4 kg (DDT ${n1})`);
    const registerButton = register.getByTestId('practice-register-button');
    await expect(registerButton).toHaveText(`Registra questo DDT · DDT ${n2} del 28 nov`);
    await register.scrollIntoViewIfNeeded();
    await snap(page, 'T11-tablet-prima-del-tocco');

    // 2c) Il residuo dell'ordine cambia dopo che la pagina ha mostrato l'anteprima (ordine portato a 11): il tocco non
    // registra nulla e mostra la ripartizione aggiornata (3 + 2). Riportato a 10, un tocco mostra di nuovo 2 + 3.
    const movesBefore = db(`select count(*) from inventory_movements where reference_type = 'purchase_receipt' and reference_id = '${receiptId}'`);
    db(`update order_line_items set quantity_ordered = 11 where purchase_order_id = '${orderId}' and ingredient_product_id = '${sugarId}'`);
    await registerButton.click();
    await expect(register.getByTestId('practice-register-note')).toContainText('non ho registrato nulla');
    await expect(sitePreview).toContainText('(3 kg sull\'ordine + 2 kg fuori ordine)');
    expect(db(`select count(*) from inventory_movements where reference_type = 'purchase_receipt' and reference_id = '${receiptId}'`)).toBe(movesBefore);
    await register.scrollIntoViewIfNeeded();
    await snap(page, 'T11-tablet-residuo-cambiato');
    db(`update order_line_items set quantity_ordered = 10 where purchase_order_id = '${orderId}' and ingredient_product_id = '${sugarId}'`);
    await registerButton.click();
    await expect(sitePreview).toContainText('(2 kg sull\'ordine + 3 kg fuori ordine)');
    expect(db(`select count(*) from inventory_movements where reference_type = 'purchase_receipt' and reference_id = '${receiptId}'`)).toBe(movesBefore);

    // 3) Il tocco sul tablet: magazzino +5, ordine +2, LZA 1 e LZB 4 con le scadenze, farina ancora in bozza. La pagina
    // si rilegge: la riga dice «caricate 5 kg», l'avviso oltre il residuo sparisce e la ricevuta resta.
    await registerButton.click();
    const siteReceipt = p2.getByTestId('practice-register-receipt');
    await expect(siteReceipt).toBeVisible({ timeout: 30_000 });
    await expect(p2.getByTestId('practice-line').filter({ hasText: 'Zucchero' })).toContainText('caricate 5 kg', { timeout: 30_000 });
    await expect(page.getByTestId('receipt-over-residual')).toHaveCount(0);
    await expect(siteReceipt).toBeVisible();
    const done = (await siteReceipt.locator('p').allInnerTexts()).map((x) => x.trim()).join('\n');
    note(`T11: ricevuta ${n2} dal tablet =\n${done}`);
    expect(done).toMatch(/Caricato \(3 righe\):\n• Zucchero: 1 kg · lotto LZA · scad\. 31\/03\/2027 · sull'ordine[^\n]*\n• Zucchero: 1 kg · lotto LZB · scad\. 30\/09\/2027 · sull'ordine[^\n]*\n• Zucchero: 3 kg · lotto LZB · scad\. 30\/09\/2027 · fuori ordine/);
    expect(done).toContain('Dalla stessa riga del DDT, Zucchero 5 kg: 2 kg sull\'ordine (1 kg lotto LZA + 1 kg lotto LZB) + 3 kg fuori ordine (3 kg lotto LZB).');
    expect(done).not.toContain('Farina');
    await siteReceipt.scrollIntoViewIfNeeded();
    await snap(page, 'T11-tablet-ricevuta');
    expect(stock(sugarId)).toBe(sugar0 + 13);
    expect(stock(flourId)).toBe(flour0);
    expect(sugarOrder()).toBe(10);
    const batches = db(`select b.lot_number || ' ' || b.expiry_date || ' ' || b.quantity_received::numeric(12,1) || ' ' || (l.part_of is null or l.part_of = p.id)
                          from ingredient_batches b join purchase_receipt_lines l on l.id = b.receipt_line_id
                          join purchase_receipt_lines p on p.receipt_id = l.receipt_id and p.document_key = '${n2}·code:zuc1'
                         where l.receipt_id = '${receiptId}' and l.document_key like '${n2}·%' order by b.lot_number, b.quantity_received`);
    expect(batches.split('\n')).toEqual(['LZA 2027-03-31 1.0 true', 'LZB 2027-09-30 1.0 true', 'LZB 2027-09-30 3.0 true']);
    expect(one(`select qty_received::numeric(12,1) || '/' || qty_posted::numeric(12,1) from purchase_receipt_lines where receipt_id = '${receiptId}' and document_key = '${n1}·code:far1'`)).toBe('4.0/0.0');
    const moves = db(`select quantity_delta::numeric(12,1) from inventory_movements where reference_type = 'purchase_receipt' and reference_id = '${receiptId}' order by created_at, quantity_delta`);
    note(`T11: movimenti = ${moves.split('\n').join(', ')}`);
    expect(moves.split('\n')).toEqual(['8.0', '1.0', '1.0', '3.0']);

    // 4) Il vecchio pulsante in chat restituisce l'esito già registrato; «riprendi» non ripropone nulla; nessun
    // conteggio cambia. Il passaggio all'app non ha fatto una seconda lettura AI e la foto resta consultabile.
    const confirm = confirmOf(step)!.callback_data;
    const old = textOf(await tap(request, confirm));
    note(`T11: vecchio pulsante in chat =\n${old}`);
    expect(old).toMatch(/^Già fatto, non lo ripeto\./);
    expect(old).toContain('Dalla stessa riga del DDT, Zucchero 5 kg');
    expect(textOf(await say(request, `riprendi DDT ${n2}`))).not.toMatch(/Registra carico/);
    expect(stock(sugarId)).toBe(sugar0 + 13);
    expect(sugarOrder()).toBe(10);
    expect(db(`select quantity_delta::numeric(12,1) from inventory_movements where reference_type = 'purchase_receipt' and reference_id = '${receiptId}' order by created_at, quantity_delta`)).toBe(moves);
    expect(mimo.calls).toBe(aiBefore);
    const doc2 = one(`select id from commercial_documents where organization_id = '${TG_ORG}' and supplier_id = '${supplier}' and document_number = '${n2}' limit 1`);
    const photoPage = await page.goto(`/documents/${doc2}`);
    expect(photoPage?.status()).toBe(200);
    const img = page.getByAltText('Documento allegato');
    await expect(img).toBeVisible();
    expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);

    // 5) Nel sito: la pratica del n2 con entrambi i lotti e la parte fuori ordine; le righe del ricevimento lo ripetono.
    await page.goto(`/receipts/${receiptId}`);
    await expect(p2).toHaveCount(1);
    await expect(p2.getByTestId('practice-register')).toHaveCount(0);
    const sugarLine = p2.getByTestId('practice-line').filter({ hasText: 'Zucchero' });
    await expect(sugarLine).toContainText('Ricevute: 5 kg');
    await expect(sugarLine).toContainText('caricate 5 kg');
    await expect(sugarLine).toContainText('1 kg lotto LZA');
    await expect(sugarLine).toContainText('1 kg lotto LZB');
    await expect(sugarLine.getByTestId('practice-line-off-order')).toContainText('Sull\'ordine 2 kg · 3 kg fuori ordine, dalla riga del DDT: 3 kg lotto LZB scad.');
    // Le righe caricate stanno fra le «Pronte» (chiuse se ci sono righe da verificare): le apre chi le cerca.
    await page.locator('summary', { hasText: /Pronte · \d+ righe? come attese/ }).click();
    const compares = page.getByTestId('receipt-line-compare');
    await expect(compares.filter({ hasText: '3 kg fuori ordine, dalla riga del DDT r.1' })).toBeVisible();
    await expect(compares.filter({ hasText: 'lotto LZB, dalla riga del DDT r.1' })).toBeVisible();
    await expect(compares.filter({ hasText: '3 kg fuori ordine, dalla riga del DDT r.1' })).toHaveCount(1);
    await expect(compares.filter({ hasText: 'lotto LZB, dalla riga del DDT r.1' })).toHaveCount(1);
    await expect(compares.filter({ hasText: 'sul DDT non si legge' })).toHaveCount(0);
    await sugarLine.scrollIntoViewIfNeeded();
    await snap(page, 'T11-pratica-lotti-fuori-ordine');
    await compares.filter({ hasText: '3 kg fuori ordine, dalla riga del DDT r.1' }).scrollIntoViewIfNeeded();
    await snap(page, 'T11-righe-ricevimento');
  });
  test('T12 · fornitore creato dalla pagina normale mentre la domanda Telegram è aperta (telefono): «Fornitore aggiunto», scelta, stessa pratica', async ({ browser, request }) => {
    test.setTimeout(150_000);
    const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    test.skip(!homeFixturesAvailable || !TG_ORG, 'serve il database dello stack locale');
    freshChatWindow(TG_ORG);
    const one = (sql: string) => db(sql).split('\n')[0] ?? '';
    const NAME = 'FORNITURE DOLCIARIE ESEMPIO S.r.I.';
    // Un giro precedente sullo stesso seed non deve creare omonimi.
    db(`update suppliers set name = 'Fornitore di un giro precedente ' || left(id::text, 8) where organization_id = '${TG_ORG}' and name ilike 'forniture dolciarie esempio%'`);
    const number = `T12-${String(Date.now() % 100_000)}`;
    const fileId = `t12x${Date.now()}`;
    files.set(fileId, png((Date.now() + 12) % 16_000_000));
    mimo.next = { text: practiceDdt({ number, date: '10/12/2026', supplier: '1 di 1\n\nFORNITURE DOLCIARIE ESEMPIO S.r.l.' }), issues: [], status: 'leggibile' };
    const from = sent.length;
    const photo = { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, photo: [{ file_id: fileId, width: 960, height: 1280, file_size: files.get(fileId)!.length }] } };
    expect((await post(request, photo)).status()).toBe(200);
    await expect.poll(() => buttons(sent.slice(from)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    let step = sent.slice(from);
    expect(textOf(step)).toContain(`DDT n. ${number} di FORNITURE DOLCIARIE ESEMPIO S.r.l., del 10/12/2026`);
    step = await tap(request, buttons(step).find((b) => b.text === 'Merce arrivata')!.callback_data);
    const question = textOf(step);
    note(`T12: domanda aperta =\n${question}`);
    expect(question).toMatch(new RegExp(`Pratica aperta: DDT ${number} del 10/12/2026 · 15 righe`));
    expect(question).toContain('Fornitore «FORNITURE DOLCIARIE ESEMPIO S.r.l.»');
    expect(question).not.toMatch(/1 di 1|WhatsApp/);
    const receipt = one(`select id from purchase_receipts where organization_id = '${TG_ORG}' and ddt_number = '${number}'`);
    expect(receipt).toBeTruthy();
    const readings = mimo.calls;
    const moves = () => one(`select count(*) from inventory_movements where organization_id = '${TG_ORG}'`);
    const moves0 = moves();
    const addedButton = buttons(step).find((b) => b.text === 'Fornitore aggiunto')!;

    // Il telefono: Fornitori › + Nuovo fornitore, la pagina ORDINARIA (non «Collega alla pratica»).
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'it-IT', timezoneId: 'Europe/Rome', hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/suppliers');
    await page.getByRole('link', { name: '+ Nuovo fornitore' }).click();
    await page.waitForURL(/\/suppliers\/new$/);
    await expect(page.getByLabel(/^Nome/)).toBeVisible();
    await snap(page, 'T12-telefono-nuovo-fornitore');
    await page.getByLabel(/^Nome/).fill(NAME);
    await page.getByLabel(/^Email/).fill(`forniture.t12.${Date.now()}@example.test`);
    await page.getByRole('button', { name: 'Salva fornitore' }).click();
    await page.waitForURL((u) => !u.pathname.endsWith('/suppliers/new'), { timeout: 30_000 });
    await snap(page, 'T12-telefono-fornitore-salvato');
    const supplier = one(`select id from suppliers where organization_id = '${TG_ORG}' and name = '${NAME}'`);
    expect(supplier).toBeTruthy();
    expect(one(`select coalesce(supplier_id::text, '') from purchase_receipts where id = '${receipt}'`)).toBe(''); // la sola creazione non collega

    // Di nuovo in Telegram: il pulsante della domanda rimasta aperta.
    step = await tap(request, addedButton.callback_data);
    const back = textOf(step);
    note(`T12: «Fornitore aggiunto» =\n${back}`);
    expect(back).toContain(`Il DDT ${number} del 10/12/2026 non è ancora collegato a un fornitore. In anagrafica c'è un fornitore con il nome letto sul DDT`);
    step = await tap(request, buttons(step).find((b) => b.text.startsWith('1 · FORNITURE'))!.callback_data);
    expect(textOf(step)).toContain(`Collega fornitore · DDT ${number} · ${NAME}`);
    step = await tap(request, confirmOf(step)!.callback_data);
    const linked = textOf(step);
    note(`T12: dopo «Collega» =\n${linked}`);
    expect(linked).toContain(`Pratica collegata a ${NAME}`);
    expect(linked).not.toContain('non è tra i tuoi fornitori');

    expect(one(`select supplier_id from purchase_receipts where id = '${receipt}'`)).toBe(supplier);
    expect(one(`select count(*) from suppliers where organization_id = '${TG_ORG}' and name ilike 'forniture dolciarie esempio%'`)).toBe('1');
    expect(one(`select count(*) from purchase_receipts where organization_id = '${TG_ORG}' and ddt_number = '${number}'`)).toBe('1');
    expect(one(`select count(*) from purchase_receipt_lines where receipt_id = '${receipt}'`)).toBe('15');
    expect(one(`select count(*) from inventory_movements where reference_id = '${receipt}'`)).toBe('0');
    expect(moves()).toBe(moves0);
    expect(mimo.calls).toBe(readings);

    // La pratica nel sito, sul telefono: collegata, ancora da caricare.
    await page.goto(`/receipts/${receipt}`);
    await expect(page.getByText(NAME).locator('visible=true').first()).toBeVisible();
    await snap(page, 'T12-telefono-pratica-collegata');
    await ctx.close();
  });

  test('T13 · fattura da Telegram, IVA e catalogo separati, carico unico e ritorno al documento', async ({ page, request }) => {
    test.setTimeout(120_000);
    const org = process.env.E2E_TELEGRAM_ORG_ID ?? '';
    test.skip(!homeFixturesAvailable || !org, 'Servono i dati locali del canale');
    freshChatWindow(org);
    const num = 'SIM-' + Date.now().toString().slice(-8);
    const fileId = 'ft' + num;
    files.set(fileId, png((Date.now() + 21) % 16_000_000));
    const moves = () => db(`select count(*) from inventory_movements where organization_id='${org}'`);
    const before = moves();
    mimo.next = { text: [
      'MOLINO VERDI',
      'FATTURA n. ' + num + ' del 01/12/2026', '',
      'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
      'X' + num + ' | MISCELA SPECIALE ' + num + ' | 1 | KG | 2,00 | 01/09/2028 | 10,00000 | -10,00 | 18,00 | 10',
      'Y' + num + ' | GRANO DOLCE ' + num + ' | 1 | KG | 1,00 | 01/08/2028 | 1,00000 | | 1,00 | 4',
      'Z' + num + ' | CREMA AL CACAO ' + num + ' | 1 | KG | 1,00 | 02/08/2028 | 2,00000 | | 2,00 | 22',
    ].join('\n'), issues: [], status: 'leggibile' };
    const from = sent.length;
    expect((await post(request, { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' },
      caption: 'archivia la fattura', photo: [{ file_id: fileId, width: 960, height: 1280, file_size: files.get(fileId)!.length }] } })).status()).toBe(200);
    await expect.poll(() => confirmOf(sent.slice(from))?.text, { timeout: 30_000 }).toBe('Archivia fattura');
    const archived = await tap(request, confirmOf(sent.slice(from))!.callback_data);
    const id = db(`select id from commercial_documents where organization_id='${org}' and document_number='${num}'`);
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    const menu = (messages: Sent[], text: string) => {
      const button = buttons(messages).find(b => b.text === text);
      expect(button, textOf(messages)).toBeTruthy();
      return tap(request, button!.callback_data);
    };
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/documents?stato=archived&q=' + num);
    const row = page.getByTestId('document-row').filter({
      has: page.locator('a[href^="/documents/' + id + '?ritorno="]'), visible: true,
    });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(num);
    await expect(row.getByTestId('doc-amount')).toHaveAttribute('data-source', 'estimated');
    await expect(row).toContainText('23,28');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/documents/' + id);
    const read = page.getByTestId('doc-read-price').filter({ visible: true }).first();
    await expect(read).toContainText('18,00');
    await expect(read).toContainText('10,00');
    await expect(page.getByTestId('doc-vat').filter({ visible: true })).toContainText('23,28');
    await snap(page, 'T13-fattura-stima');
    await page.getByTestId('agent-entry').filter({ visible: true }).click();
    await page.getByRole('button', { name: 'Apri le operazioni sulla fattura' }).click();
    await expect(page.getByTestId('agent-panel').filter({ visible: true })).toContainText('Verifica IVA');
    const vat = await menu(archived, 'Verifica IVA');
    const vatOk = await tap(request, confirmOf(vat)!.callback_data);
    expect(textOf(vatOk)).toContain('Riepilogo IVA salvato');
    let catalog = await menu(vatOk, 'Collega ingredienti');
    // Alla ripetizione le prove precedenti possono lasciare prodotti simili nel catalogo.
    for (let i = 0; i < 3; i++) {
      const create = buttons(catalog).find(b => ['Sono prodotti nuovi', 'Prodotto nuovo'].includes(b.text));
      if (!create) break;
      catalog = await tap(request, create.callback_data);
    }
    const linked = await menu(catalog, 'Salva collegamenti');
    expect(moves()).toBe(before);
    const receive = await menu(linked, 'Ricevi merce');
    const confirm = confirmOf(receive)!.callback_data;
    await tap(request, confirm);
    await tap(request, confirm);
    expect(Number(moves())).toBe(Number(before) + 3);
    const reopened = await say(request, 'Apri fattura ' + num);
    expect(textOf(reopened)).toContain('già un ricevimento');
    expect(buttons(reopened).map(b => b.text)).not.toContain('Ricevi merce');
    await page.goto('/documents/' + id);
    await page.getByRole('link', { name: /Apri ricevimento/ }).click();
    await expect(page.getByRole('link', { name: 'Apri fattura ' + num + ' →' })).toBeVisible();
    await snap(page, 'T13-ricevimento-fattura');
    await page.goto('/documents?stato=archived&q=' + num);
    await expect(page.getByTestId('doc-amount').filter({ visible: true })).toHaveAttribute('data-source', 'summary');
  });

  test('T14 · DDT arretrato, confezione, scadenza, residui e prezzi dal telefono', async ({ request, page }) => {
    test.setTimeout(150_000);
    const tag = String(Date.now()).slice(-8);
    const day = (delta: number) => addDays(businessToday(), delta).split('-').reverse().join('/');
    files.set(tag, png(Date.now() % 16_000_000));
    const text = practiceDdt({
      number: tag, date: day(-5), transport: day(-4), supplier: 'MOLINO VERDI S.R.L.', supplierDetails: [], footer: false,
      rows: [
        'V' + tag + ' | VASSOI ' + tag + ' PZ.2000 | 1 | n. | 1,00 | | | 10,00 | | 10,00',
        'B' + tag + ' | BACCHE ' + tag + ' | 1 | KG | 2,00 | B14 | ' + day(-1) + ' | 4,00 | | 8,00',
      ],
    });
    mimo.next = { text, issues: [], status: 'leggibile' };
    const from = sent.length;
    const photo = { update_id: ++updateId, message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, photo: [{ file_id: tag, width: 960, height: 1280, file_size: files.get(tag)!.length }] } };
    expect((await post(request, photo)).status()).toBe(200);
    await expect.poll(() => buttons(sent.slice(from)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    let opened = await tap(request, buttons(sent.slice(from)).find(b => b.text === 'Merce arrivata')!.callback_data);
    const receipt = textOf(opened).match(/\/receipts\/([0-9a-f-]{36})/)?.[1];
    expect(receipt).toBeTruthy();
    // Un test precedente sullo stesso stack può aver lasciato un articolo simile.
    const fresh = buttons(opened).find(b => b.text === 'Prodotti nuovi');
    if (fresh) {
      const links = await tap(request, fresh.callback_data);
      opened = await tap(request, buttons(links).find(b => b.text === 'Salva')!.callback_data);
    }
    expect(textOf(opened)).toContain('2000 pezzi');
    await page.setViewportSize({ width: 390, height: 860 });
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/receipts/' + receipt);
    await expect(page.getByTestId('practice-expired')).toContainText('Scadenza superata');
    await page.getByRole('button', { name: '2000 pezzi' }).click();
    await page.getByRole('button', { name: 'Salva formato in bozza' }).click();
    await page.getByRole('button', { name: 'Inserisci giacenze iniziali' }).click();
    await page.getByLabel(/Residuo Vassoi/i).fill('345');
    await page.getByRole('button', { name: 'Controlla giacenze' }).click();
    await expect(page.getByTestId('practice-register-note')).toContainText('Scrivi zero');
    await page.getByLabel(/Residuo Bacche/i).fill('0');
    await page.getByRole('button', { name: 'Controlla giacenze' }).click();
    await expect(page.getByTestId('practice-register-preview')).toContainText('345 pz');
    await page.getByRole('button', { name: 'Conferma giacenze iniziali' }).click();
    await page.getByRole('link', { name: 'Verifica i prezzi provvisori' }).click();
    await page.getByRole('button', { name: 'Usa 2 prezzi provvisori' }).click();
    await expect(page.getByTestId('ddt-prices')).toContainText('Nessun prezzo da aggiungere');
    await page.goto('/inventory?vista=tutti');
    await expect(page.getByTestId('inventory-row').filter({ hasText: 'Vassoi ' + tag })).toContainText(/345\s*pz/i);
  });
});
