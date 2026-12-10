// =============================================================================
// CANALE WHATSAPP (ADR 014) — dal webhook firmato all'effetto visibile nel sito.
//
// Meta e OpenCode qui sono SIMULATI: due server HTTP locali (Graph :4791,
// OpenCode :4792) a cui l'app dello stack locale è puntata da scripts/e2e/local.sh.
// Nessuna chiamata esce dalla macchina, nessun numero reale. Quello che la spec
// prova davvero è il percorso dell'app: route, firma sul corpo originale,
// collegamento avviato dal sito, proposta → conferma → dato nel gestionale.
// Pasticceria dedicata (seed: «Pasticceria WhatsApp E2E»): nessun effetto sulla
// giornata operativa delle altre spec.
// =============================================================================

import { test, expect, type APIRequestContext } from '@playwright/test';
import { createHmac, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import { WHATSAPP_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { note, snap } from '../helpers/audit';

const APP_SECRET = process.env.E2E_WHATSAPP_APP_SECRET?.trim() ?? '';
const VERIFY_TOKEN = process.env.E2E_WHATSAPP_VERIFY_TOKEN?.trim() ?? '';
const PHONE_ID = process.env.E2E_WHATSAPP_PHONE_NUMBER_ID?.trim() ?? '';
const WABA_ID = process.env.E2E_WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() ?? '';
const WEBHOOK = '/api/webhooks/whatsapp';
const SENDER = `39333${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
const RECIPE = `Frolla WhatsApp ${Math.floor(Math.random() * 9000 + 1000)}`;

type Sent = { to?: string; type: string; text?: { body: string }; interactive?: { body: { text: string }; action: { buttons: { reply: { id: string; title: string } }[] } } };
const sent: Sent[] = [];
const media = new Map<string, Buffer>();
const mimo = { calls: 0, withTools: 0, models: new Set<string>(), next: '' };
let graph: http.Server;
let opencode: http.Server;

const readBody = (req: http.IncomingMessage) => new Promise<string>((resolve) => { let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => resolve(data)); });
const listen = (server: http.Server, port: number) => new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
const close = (server?: http.Server) => new Promise<void>((resolve) => { if (!server) return resolve(); server.close(() => resolve()); });

test.describe.configure({ mode: 'serial' });

test.describe('canale WhatsApp — webhook, collegamento, conferma', () => {
  test.skip(!APP_SECRET || !VERIFY_TOKEN || !PHONE_ID || !WABA_ID || !WHATSAPP_OWNER, 'canale WhatsApp non configurato in questo ambiente (solo stack locale: scripts/e2e/local.sh)');

  test.beforeAll(async () => {
    graph = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:4791');
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.method === 'POST' && /^\/v[\d.]+\/\d+\/messages$/.test(url.pathname)) {
        sent.push(JSON.parse(await readBody(req)) as Sent);
        return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.out.${randomUUID()}` }] });
      }
      const file = /^\/file\/(.+)$/.exec(url.pathname);
      if (file && media.has(file[1])) { res.writeHead(200, { 'content-type': 'audio/ogg' }); return res.end(media.get(file[1])); }
      const meta = /^\/v[\d.]+\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && meta && media.has(meta[1])) {
        return json(200, { url: `http://127.0.0.1:4791/file/${meta[1]}`, mime_type: 'audio/ogg', file_size: media.get(meta[1])!.length, id: meta[1] });
      }
      json(404, { error: 'non previsto dal collaudo' });
    });
    opencode = http.createServer(async (req, res) => {
      const body = JSON.parse(await readBody(req)) as { model?: string; tools?: unknown; tool_choice?: unknown };
      mimo.calls++;
      if (body.tools || body.tool_choice) mimo.withTools++;
      if (body.model) mimo.models.add(body.model);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ text: mimo.next, issues: [], status: 'leggibile' }) } }], usage: { prompt_tokens: 900, completion_tokens: 40 } }));
    });
    await listen(graph, 4791);
    await listen(opencode, 4792);
  });

  test.afterAll(async () => { await close(graph); await close(opencode); });

  const envelope = (message: Record<string, unknown>, waba = WABA_ID, phoneId = PHONE_ID) => JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: waba, changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: phoneId, display_phone_number: '390000000000' },
      contacts: [{ wa_id: SENDER, profile: { name: 'Titolare Sintetico' } }], messages: [message],
    } }] }],
  });
  const sign = (raw: string, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  const post = (request: APIRequestContext, raw: string, signature: string | null = sign(raw)) => request.post(WEBHOOK, {
    data: raw, headers: { 'content-type': 'application/json', ...(signature ? { 'x-hub-signature-256': signature } : {}) },
  });
  /** Consegna un messaggio firmato e restituisce le risposte inviate a Graph in quel turno. */
  const deliver = async (request: APIRequestContext, message: Record<string, unknown>) => {
    const from = sent.length;
    const response = await post(request, envelope({ id: `wamid.${randomUUID()}`, from: SENDER, timestamp: String(Math.floor(Date.now() / 1000)), ...message }));
    expect(response.status()).toBe(200);
    return sent.slice(from);
  };
  const say = (request: APIRequestContext, body: string) => deliver(request, { type: 'text', text: { body } });
  const tap = (request: APIRequestContext, id: string) => deliver(request, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'x' } } });
  const textOf = (messages: Sent[]) => messages.map((m) => m.text?.body ?? m.interactive?.body.text ?? '').join('\n');
  const buttons = (messages: Sent[]) => messages.flatMap((m) => m.interactive?.action.buttons ?? []).map((b) => b.reply);

  test('W1 · verifica di sottoscrizione: challenge solo con il token giusto', async ({ request }) => {
    const ok = await request.get(`${WEBHOOK}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VERIFY_TOKEN)}&hub.challenge=4815162342`);
    expect(ok.status()).toBe(200);
    expect(await ok.text()).toBe('4815162342');
    const wrong = await request.get(`${WEBHOOK}?hub.mode=subscribe&hub.verify_token=sbagliato&hub.challenge=1`);
    expect(wrong.status()).toBe(403);
  });

  test('W2 · firma sul corpo originale, account e numero di destinazione', async ({ request }) => {
    const raw = envelope({ id: `wamid.${randomUUID()}`, from: SENDER, type: 'text', text: { body: 'Quanto burro abbiamo?' } });
    expect((await post(request, raw, null)).status()).toBe(401);
    expect((await post(request, raw, sign(raw, 'un-altro-segreto'))).status()).toBe(401);
    // Stesso JSON, byte diversi (uno spazio in più): la firma del primo non vale.
    expect((await post(request, `${raw} `, sign(raw))).status()).toBe(401);
    expect(sent).toHaveLength(0);
    // Firma valida ma evento di un altro account business o di un altro numero: ignorato.
    for (const foreign of [envelope({ id: `wamid.${randomUUID()}`, from: SENDER, type: 'text', text: { body: 'ciao' } }, '999999'), envelope({ id: `wamid.${randomUUID()}`, from: SENDER, type: 'text', text: { body: 'ciao' } }, WABA_ID, '999999')]) {
      const response = await post(request, foreign);
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ ignored: true });
    }
    expect(sent).toHaveLength(0);
  });

  test('W3 · numero non collegato: nessun dato, solo l\'invito a collegarsi dal sito', async ({ request }) => {
    const out = await say(request, 'Quanto burro abbiamo?');
    expect(out).toHaveLength(1);
    expect(out[0].to).toBe(SENDER);
    expect(textOf(out)).toContain('non è collegato a BakeryOs');
    expect(textOf(out)).not.toMatch(/\d\s*kg/);
    const wrong = await say(request, 'COLLEGA 0000 0000');
    expect(textOf(wrong)).toMatch(/Codice non valido/);
  });

  test('W4 · collegamento avviato dal sito (Impostazioni) e completato in chat', async ({ page, request }) => {
    await login(page, WHATSAPP_OWNER!.email, WHATSAPP_OWNER!.password);
    await page.goto('/settings');
    const card = page.getByTestId('whatsapp-link-card');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('whatsapp-not-configured')).toHaveCount(0);
    await card.getByRole('button', { name: 'Collega il mio WhatsApp' }).click();
    const shown = (await page.getByTestId('whatsapp-link-code-value').innerText()).trim();
    expect(shown).toMatch(/^COLLEGA \d{4} \d{4}$/);
    await snap(page, 'W4-codice-collegamento');

    const out = await say(request, shown);
    expect(textOf(out)).toMatch(/Collegamento riuscito/);
    // Il codice si usa una volta sola.
    expect(textOf(await say(request, shown))).toMatch(/già collegato/);

    await page.reload();
    await expect(page.getByTestId('whatsapp-link-active')).toBeVisible();
    await expect(page.getByTestId('whatsapp-link-active')).toContainText(SENDER.slice(-4));
    await snap(page, 'W4-collegato');
  });

  test('W5 · messaggio → proposta → un tap di conferma → ricetta visibile nel sito (0 letture MiMo)', async ({ page, request }) => {
    const out = await say(request, ['Importa questa ricetta:', `${RECIPE} (10 porzioni)`, '500 g farina 00', '250 g burro', '200 g zucchero'].join('\n'));
    expect(textOf(out)).toContain(RECIPE);
    const confirm = buttons(out).find((b) => b.id.endsWith(':confirm'));
    expect(confirm?.title).toBe('Importa ricetta');

    // Un «ok» scritto non conferma.
    const typed = await say(request, 'ok');
    expect(textOf(typed)).not.toMatch(/Ricetta .*(creata|importata)/i);

    await login(page, WHATSAPP_OWNER!.email, WHATSAPP_OWNER!.password);
    await page.goto('/recipes');
    await expect(page.getByText(RECIPE)).toHaveCount(0);

    const done = await tap(request, confirm!.id);
    note(`W5: ricevuta = ${textOf(done).split('\n')[0]}`);
    expect(textOf(done)).toContain(RECIPE);
    // Doppio tap: la ricevuta originale, nessuna seconda ricetta.
    expect(textOf(await tap(request, confirm!.id))).toMatch(/Già fatto/);

    await page.reload();
    await expect(page.getByText(RECIPE).first()).toBeVisible();
    await snap(page, 'W5-ricetta-nel-sito');
    expect(mimo.calls).toBe(0);
  });

  test('W6 · i due divieti valgono anche per il titolare', async ({ page, request }) => {
    expect(textOf(await say(request, 'Imposta la soglia minima della farina a 5 kg'))).toContain('Da questa chat non si possono modificare le impostazioni.');
    const supplier = await say(request, 'Aggiungi il fornitore Rossi Nuovo');
    expect(textOf(supplier)).toContain('Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente.');
    expect(buttons(supplier)).toHaveLength(0);
    await login(page, WHATSAPP_OWNER!.email, WHATSAPP_OWNER!.password);
    await page.goto('/suppliers');
    await expect(page.getByText('Rossi Nuovo')).toHaveCount(0);
  });

  test('W7 · vocale: una sola lettura MiMo, senza strumenti; la riconsegna non ne costa un\'altra', async ({ request }) => {
    const mediaId = `media-${randomUUID()}`;
    media.set(mediaId, Buffer.from(`vocale sintetico ${randomUUID()}`));
    mimo.next = 'quanta farina zero zero abbiamo';
    const raw = envelope({ id: `wamid.${randomUUID()}`, from: SENDER, type: 'audio', audio: { id: mediaId, mime_type: 'audio/ogg; codecs=opus', voice: true } });
    const from = sent.length;
    expect((await post(request, raw)).status()).toBe(200);
    // Vocali e foto si elaborano dopo la risposta al webhook.
    await expect.poll(() => textOf(sent.slice(from)), { timeout: 30_000 }).toContain('Ho sentito: «quanta farina zero zero abbiamo»');
    expect(mimo.calls).toBe(1);
    expect(mimo.withTools).toBe(0);
    expect([...mimo.models]).toEqual(['mimo-v2.6-flash']);
    // Riconsegna dello stesso evento da parte di Meta.
    expect((await post(request, raw)).status()).toBe(200);
    await new Promise((r) => setTimeout(r, 3_000));
    expect(mimo.calls).toBe(1);
  });

  test('W8 · scollegato dal sito: il numero non può più nulla', async ({ page, request }) => {
    const open = await say(request, ['Importa questa ricetta:', `${RECIPE} bis (10 porzioni)`, '500 g farina 00', '250 g burro'].join('\n'));
    const confirm = buttons(open).find((b) => b.id.endsWith(':confirm'));
    expect(confirm).toBeTruthy();

    await login(page, WHATSAPP_OWNER!.email, WHATSAPP_OWNER!.password);
    await page.goto('/settings');
    await page.getByTestId('whatsapp-link-card').getByRole('button', { name: 'Scollega il numero' }).click();
    await expect(page.getByTestId('whatsapp-link-active')).toHaveCount(0);

    expect(textOf(await say(request, 'Quanta farina abbiamo?'))).toContain('non è collegato a BakeryOs');
    // La proposta rimasta aperta in chat non vale più.
    const late = await tap(request, confirm!.id);
    expect(textOf(late)).not.toContain(`${RECIPE} bis`);
    await page.goto('/recipes');
    await expect(page.getByText(`${RECIPE} bis`)).toHaveCount(0);
  });
});
