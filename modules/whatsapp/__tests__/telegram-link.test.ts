import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkIntent } from '../telegram-link';
import { POST } from '@/app/api/webhooks/telegram/route';

vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ after: vi.fn() }));
const db = vi.hoisted(() => ({
  insertEvent: vi.fn(), findActiveLink: vi.fn(), findLastRevokedLink: vi.fn(), claimLink: vi.fn(),
}));
vi.mock('../repository', () => db);

const digits = '10498536'; // sintetico, mai inviato in rete
const command = 'collega ' + digits;
const secret = 'fixture-local'.repeat(3);
let chat = 10500;
const sends: string[] = [];
const log = vi.fn();
const network = vi.fn<typeof fetch>();
function request(text: string, id = 1, extra: object = {}, key = secret) {
  const message = { text, chat: { type: 'private', id: chat }, from: { id: chat, is_bot: false }, ...extra };
  return POST(new Request('https://local.invalid', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': key },
    body: JSON.stringify({ update_id: id, message }),
  }));
}

// Conta anche il metodo eseguito da Telegram nel corpo HTTP. Il 200 del
// webhook non equivale a una ricevuta del messaggio.
async function post(...args: Parameters<typeof request>) {
  const res = await request(...args);
  const payload = await res.clone().json();
  if (payload.method === 'sendMessage') {
    expect(Object.keys(payload).sort()).toEqual(['chat_id', 'method', 'text']);
    expect(payload.chat_id).toBe(chat);
    expect(res.headers.get('cache-control')).toBe('no-store');
    sends.push(payload.text);
  }
  return res;
}

beforeEach(() => {
  chat++;
  sends.length = 0;
  vi.resetAllMocks();
  vi.stubEnv('TELEGRAM_TEST_ENGINE', '');
  vi.stubEnv('TELEGRAM_BOT_USERNAME', 'fixture_bot');
  for (const name of ['SUPABASE_JWT_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) vi.stubEnv(name, 'fixture');
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', secret);
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456:sintetico_token-di-prova');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('TELEGRAM_CHANNEL', 'production');
  for (const level of ['warn', 'info', 'error'] as const) vi.spyOn(console, level).mockImplementation(log);
  network.mockImplementation(async () => Response.json({ ok: true, result: { message_id: 1 } }));
  vi.stubGlobal('fetch', (input: string, opts: RequestInit) => {
    sends.push(JSON.parse(String(opts.body)).text);
    return network(input, opts);
  });
  // Un conflitto di unicità restituisce la riga originale, anche se la chat
  // si è collegata nell'intervallo tra due consegne dello stesso messaggio.
  const seen = new Map();
  db.insertEvent.mockImplementation(async row => {
    const duplicate = seen.has(row.wamid);
    if (!duplicate) seen.set(row.wamid, { ...row, link_id: row.linkId });
    return { event: seen.get(row.wamid), duplicate };
  });
  db.findActiveLink.mockResolvedValue(null);
  db.findLastRevokedLink.mockResolvedValue(null);
  db.claimLink.mockImplementation(async ({ codeHash }) => {
    if (codeHash !== createHash('sha256').update(digits).digest('hex')) return { outcome: 'unknown_code' };
    db.findActiveLink.mockResolvedValue({ id: 'active', channel: 'telegram' });
    return { outcome: 'linked' };
  });
});
afterEach(() => {
  const direct = network.mock.calls.length;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(direct).toBe(0);
  const output = JSON.stringify([log.mock.calls, sends, db.insertEvent.mock.calls]);
  expect(output.replace(/\s/gu, '').includes(digits)).toBe(false);
  expect(JSON.stringify(log.mock.calls).includes('telegram:' + chat)).toBe(false);
});
describe('REAL-002 · collegamento Telegram dal webhook', () => {
  it('affida il solo avviso al webhook, senza riusare il codice', async () => {
    network.mockRejectedValueOnce(new Error('rete'));
    const res = await post(command);
    expect(res.status).toBe(200);
    expect(db.claimLink).toHaveBeenCalledTimes(1);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatch(/Collegamento riuscito/);
    const body = await res.json();
    expect(body.method).toBe('sendMessage');
    expect(body.chat_id).toBe(chat);
    expect(body.text).toMatch(/Collegamento riuscito/);
    expect(await (await post(command)).json()).toEqual({ ok: true });
    expect(db.claimLink).toHaveBeenCalledTimes(1);
    expect(sends).toHaveLength(1);
  });
  it('un solo collegamento e un solo avviso per due consegne concorrenti', async () => {
    const results = await Promise.all([post(command), post(command)]);
    const bodies = await Promise.all(results.map(r => r.json()));
    expect(bodies.filter(b => b.method === 'sendMessage')).toHaveLength(1);
    expect(bodies.filter(b => b.ok === true)).toHaveLength(1);
    expect(db.claimLink).toHaveBeenCalledTimes(1);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatch(/Collegamento riuscito/);
  });
  it('accetta spazi multipli, tabulazioni e spazi non separabili senza cambiare le cifre', async () => {
    const code = digits.slice(0, 4) + '\u00a0  \t' + digits.slice(4);
    await post('  /CoLLeGa \n  ' + code + '  ');
    expect(db.claimLink).toHaveBeenCalledTimes(1);
    expect(sends[0]).toMatch(/Collegamento riuscito/);
  });
  it('spiega gli errori anche subito dopo le istruzioni, senza interpretare un refuso come consenso', async () => {
    const bad = ['collega', '/collega', 'COLLEGA 12', 'collega abcdefgh', 'colega', 'collegga', 'colleag',
      'collega' + digits, digits, 'colelga ' + digits, command + ' grazie', 'il codice Telegram è ' + digits];
    await post('ciao');
    for (const [i, value] of bad.entries()) await post(value, 2 + i);
    expect(sends).toHaveLength(bad.length + 1);
    expect(sends.slice(1).every(t => t.includes('otto cifre'))).toBe(true);
    expect(db.claimLink).not.toHaveBeenCalled();
  });
  it.each([
    ['unknown_code', /non valido o già utilizzato/], ['expired_code', /scaduto/],
    ['not_member', /non valido/], ['sender_already_linked', /già collegata/],
    ['too_many_attempts', /Troppi tentativi/], ['no_identity', /Non posso verificare/],
  ] as const)('risposta neutra per %s', async (outcome, expected) => {
    db.claimLink.mockResolvedValueOnce({ outcome });
    await post(command);
    expect(sends[0]).toMatch(expected);
    expect(sends[0]).not.toMatch(/titolare|pasticceria|utente|membro/i);
  });
  it('il sesto tentativo fallito non raggiunge la verifica SQL', async () => {
    db.claimLink.mockResolvedValue({ outcome: 'unknown_code' });
    for (let i = 1; i <= 6; i++) await post(command, i);
    expect(sends[5]).toMatch(/Troppi tentativi/);
    expect(db.claimLink).toHaveBeenCalledTimes(5);
  });
  it('con chat già attiva esclude testo, refuso e didascalia dal flusso gestionale e da Learning', async () => {
    db.findActiveLink.mockResolvedValue({ id: 'sin', organization_id: 'lab', channel: 'telegram' });
    await post(command);
    await post('colega ' + digits, 2);
    await post('', 3, { text: undefined, caption: command, photo: [{ file_id: 'fake', width: 1, height: 1 }] });
    expect(sends[0]).toMatch(/già collegata/);
    expect(sends).toHaveLength(3);
    expect(db.claimLink).not.toHaveBeenCalled();
    for (const [row] of db.insertEvent.mock.calls) {
      expect(row).toEqual({ wamid: expect.any(String), linkId: null, organizationId: null, kind: 'text' });
    }
  });
  it('senza deduplica chiede la riconsegna e non usa il codice', async () => {
    db.insertEvent.mockRejectedValueOnce(new Error(command));
    expect((await post(command)).status).toBe(503);
    expect(sends).toHaveLength(0);
    expect(db.claimLink).not.toHaveBeenCalled();
    await post(command);
    expect(sends).toHaveLength(1);
    expect(db.claimLink).toHaveBeenCalledTimes(1);
  });
  it('se si perde la risposta dopo la prenotazione non duplica e un nuovo /start funziona', async () => {
    db.insertEvent.mockRejectedValueOnce(new Error(command)).mockResolvedValueOnce({ duplicate: true });
    expect((await post('/start')).status).toBe(503);
    await post('/start');
    expect(sends).toHaveLength(0);
    await post('/start', 2);
    expect(sends).toHaveLength(1);
  });
  it.each(['findActiveLink', 'claimLink'] as const)('guasto %s, nessun falso positivo', async key => {
    db[key].mockRejectedValueOnce(new Error(command));
    const r = await post(command);
    expect(r.status).toBe(200);
    expect(sends[0]).toMatch(/Non posso verificare/);
    expect(db.claimLink.mock.calls.length).toBeLessThanOrEqual(1);
  });
  it('esito incerto della verifica SQL, la riconsegna non ritenta il codice', async () => {
    db.claimLink.mockRejectedValueOnce(new Error(command));
    await post(command);
    await post(command);
    expect(db.claimLink).toHaveBeenCalledTimes(1);
    expect(sends).toHaveLength(1);
  });
  it('per un codice scaduto non registra il metodo richiesto come consegna confermata', async () => {
    db.claimLink.mockResolvedValueOnce({ outcome: 'expired_code' });
    const res = await (await post(command)).json();
    expect(res.text).toMatch(/scaduto/);
    expect(res.text.includes(digits)).toBe(false);
    expect(res).not.toHaveProperty('sent');
    expect(log.mock.calls.some(args => args[0]?.includes('confermato'))).toBe(false);
  });
  it('la limitazione delle istruzioni generiche non blocca un nuovo comando esplicito', async () => {
    await post('ciao');
    await post('altro', 2);
    expect(sends).toHaveLength(1);
    await post('/help', 3);
    await post('/start', 4);
    await post(command, 5);
    expect(sends).toHaveLength(4);
    expect(sends.at(-1)).toMatch(/Collegamento riuscito/);
  });
  it('il messaggio già trattato da scollegato non entra nel motore dopo il collegamento', async () => {
    await post('ciao');
    await post(command, 2);
    expect(await (await post('ciao')).json()).toEqual({ ok: true });
    expect(sends).toHaveLength(2);
    expect(db.claimLink).toHaveBeenCalledTimes(1);
  });
  it('due /start volontari distinti funzionano anche a chat collegata', async () => {
    db.findActiveLink.mockResolvedValue({ id: 'sin', organization_id: 'lab', channel: 'telegram' });
    await Promise.all([post('/start'), post('/start'), post('/start', 2)]);
    expect(sends).toHaveLength(2);
    expect(sends.every(t => t.includes('questa chat è collegata'))).toBe(true);
    expect(db.claimLink).not.toHaveBeenCalled();
  });
  it('un errore sullo stato non equivale a una chat scollegata', async () => {
    db.findActiveLink.mockRejectedValueOnce(new Error('offline'));
    await post('/start');
    expect(sends[0]).toMatch(/Non posso verificare/);
  });
  it('nessuna risposta o azione fuori da una chat privata autenticata', async () => {
    await post(command, 1, { chat: { id: chat, type: 'group' } });
    await post(command, 2, { from: { id: chat + 1 } });
    await post(command, 3, { from: { id: chat, is_bot: true } });
    expect((await post(command, 4, {}, 'invalid')).status).toBe(403);
    expect(db.insertEvent).not.toHaveBeenCalled();
    expect(sends).toHaveLength(0);
  });
  it('un comando sconosciuto riceve aiuto anche nella finestra di attesa', async () => {
    await post('ciao');
    await post('/comando_inesistente', 2);
    expect(sends).toHaveLength(2);
    expect(sends[1]).toMatch(/Impostazioni → Telegram/);
    expect(db.claimLink).not.toHaveBeenCalled();
  });
  it('non confonde richieste gestionali e date con un comando', () => {
    for (const t of ['Collega il DDT all’ordine', 'Il collega ha già chiuso?', 'Quali vendite il 12/11/2026?', 'Ordine 12345678']) {
      expect(linkIntent(t)).toBeNull();
    }
  });
});

describe('REAL-002 · verifica della consegna al destinatario', () => {
  for (const fault of ['ok', 'prima', 'risposta persa', 'timeout dopo accettazione', 'risposta troncata']) {
    it(fault, async () => {
      // Il bot fittizio registra il messaggio prima di restituire la risposta HTTP.
      const delivered: string[] = [];
      network.mockImplementation(async (_url, init) => {
        if (fault === 'prima') throw new TypeError('offline');
        delivered.push(JSON.parse(String(init?.body)).text);
        if (fault === 'risposta persa') throw new TypeError('offline');
        if (fault === 'timeout dopo accettazione') throw new DOMException('timeout', 'TimeoutError');
        if (fault === 'risposta troncata') return new Response('{"ok":true,', { status: 200 });
        return Response.json({ ok: true, result: { message_id: 1 } });
      });
      // Simula Telegram che esegue il metodo anche se non può comunicarne l'esito.
      for (const res of await Promise.all([request(command), request(command)])) {
        const payload = await res.json();
        if (payload.method === 'sendMessage') {
          expect(payload.chat_id).toBe(chat);
          expect(Object.keys(payload).sort()).toEqual(['chat_id', 'method', 'text']);
          expect(payload.text.includes(digits)).toBe(false);
          expect(res.headers.get('cache-control')).toBe('no-store');
          delivered.push(payload.text);
        }
      }
      expect(db.claimLink).toHaveBeenCalledTimes(1);
      expect(new Set(delivered).size).toBe(1);
      expect(delivered.length).toBe(1);
    });
  }
});

describe('REAL-002 · avvisi ricevuti due volte dal webhook', () => {
  for (const [label, msg] of [['aiuto', '/help'], ['avvio', '/start'], ['istruzioni', 'ciao']]) {
    it(label, async () => {
      network.mockRejectedValue(new TypeError('offline'));
      const events = await Promise.all([request(msg), request(msg)]);
      const payloads = await Promise.all(events.map(ev => ev.json()));
      expect(db.claimLink).not.toHaveBeenCalled();
      expect(payloads.filter(p => p.method === 'sendMessage').length).toBe(1);
    });
  }
});

describe('Banco locale con polling', () => {
  it('usa soltanto il client del banco e non risponde nel corpo', async () => {
    const { acceptTelegramUpdate } = await import('../telegram-updates');
    const send = vi.fn().mockResolvedValue(true);
    const client = { send } as unknown as import('@/modules/agent-capture/telegram').TelegramClient;
    const chatInfo = { type: 'private', id: chat };
    const update = { update_id: 1, message: { text: command, chat: chatInfo, from: { id: chat, is_bot: false } } };
    const config = { mode: 'bench' as const, token: 'fixture', apiUrl: 'http://127.0.0.1' };
    for (let i = 0; i < 2; i++) {
      expect(await acceptTelegramUpdate(config, update, { client })).toEqual({ outcome: 'done', job: null });
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(chat, expect.stringMatching(/Collegamento riuscito/));
    expect(db.claimLink).toHaveBeenCalledTimes(1);
  });
});
