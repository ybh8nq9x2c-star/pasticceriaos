import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTelegramClient, type TelegramSendFailure } from '../telegram';

const client = createTelegramClient('test', 'https://telegram.example.test');
const send = (onFailure?: (reason: TelegramSendFailure) => void) => client.sendHtml(42, '<b>Prova</b>', undefined, onFailure);

afterEach(() => vi.unstubAllGlobals());

describe('Consegna dei messaggi Telegram', () => {
  it('conserva il risultato booleano e segnala soltanto i fallimenti', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 1 } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    const report = vi.fn();
    expect(await send(report)).toBe(true);
    expect(report).not.toHaveBeenCalled();
    expect(await send()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([429, 200])('per il limite di invio restituisce solo il codice e i secondi richiesti (HTTP %i)', async status => {
    const response = Response.json({
      ok: false, error_code: 429, description: 'Testo da scartare',
      parameters: { retry_after: 14, migrate_to_chat_id: 321 },
    }, { status });
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetch);
    const report = vi.fn();
    expect(await send(report)).toBe(false);
    expect(report.mock.calls).toEqual([[{ kind: 'rate_limit', status: 429, retryAfterSeconds: 14 }]]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, 0.9, '20', null, 2_147_484])('scarta le attese non valide come %j', async retry_after => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: false, parameters: { retry_after } }, { status: 429 })));
    const report = vi.fn();
    expect(await send(report)).toBe(false);
    expect(report.mock.calls).toEqual([[{ kind: 'rate_limit', status: 429 }]]);
  });

  it.each([[400, 'rejected'], [403, 'rejected'], [408, 'timeout'], [429, 'rate_limit'], [502, 'server'], [200, 'unknown']] as const)(
    'riconosce HTTP %i anche se la risposta è illeggibile', async (status, kind) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Errore', { status })));
      const report = vi.fn();
      expect(await send(report)).toBe(false);
      expect(report.mock.calls).toEqual([[{ kind, status }]]);
    },
  );

  it('distingue un timeout da un guasto di rete senza esporre i dettagli', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new DOMException('Dettagli riservati', 'TimeoutError'))
      .mockRejectedValueOnce(new TypeError('Dettagli riservati')));
    const report = vi.fn();
    expect(await send(report)).toBe(false);
    expect(await send(report)).toBe(false);
    expect(report.mock.calls).toEqual([[{ kind: 'timeout' }], [{ kind: 'network' }]]);
  });

  it('anche se il gestore fallisce, segnala un solo errore e restituisce false', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: false, error_code: '429' })));
    const report = vi.fn(() => { throw new Error('gestore non disponibile'); });
    expect(await send(report)).toBe(false);
    expect(report.mock.calls).toEqual([[{ kind: 'unknown', status: 200 }]]);
  });
});
