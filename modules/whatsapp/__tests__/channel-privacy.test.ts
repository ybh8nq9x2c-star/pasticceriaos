import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import type { Database } from '@/lib/database.types';
import { findActiveLink, findLastRevokedLink, findTranscriptBySha, getEventByWamid } from '../repository';
import { DatabaseError } from '@/lib/errors';
import { channelFetch } from '../../agent-capture/channel-fetch';
import { createTelegramClient } from '../../agent-capture/telegram';
import { diagnosticKind, logTechnical } from '../errors';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Riservatezza del canale', () => {
  it('usa solo POST senza parametri di ricerca e senza ripiego su GET se il gateway riflette i dati', async () => {
    const requests: { url: string; method: string; body: string }[] = [];
    const client = createClient<Database>('https://example.invalid', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (url, init) => {
        requests.push({ url: String(url), method: String(init?.method), body: String(init?.body) });
        return Response.json({ message: init?.body, details: init?.body }, { status: 403 });
      } },
    });
    vi.mocked(createAdminClient).mockReturnValue(client);
    const sender = { channel: 'telegram' as const, waUserId: 'telegram:91001021', waPhone: null };
    for (const lookup of [
      () => findActiveLink(sender), () => findLastRevokedLink(sender),
      () => getEventByWamid('telegram:91001021:10'), () => findTranscriptBySha('link', 'b7'.repeat(32)),
    ]) {
      await expect(lookup()).rejects.toThrow(/^Ricerca del canale non riuscita\.$/);
    }
    expect(requests).toHaveLength(4);
    for (const req of requests) {
      expect(req.method).toBe('POST');
      expect(req.url).toMatch(/^https:\/\/example\.invalid\/rest\/v1\/rpc\/channel_(sender|delivery|media)_lookup$/);
      expect(req.body).toMatch(/91001021|(?:b7){32}/);
    }
  });

  it('chat, callback e riferimento del file viaggiano nel corpo, fuori dagli span con URL di Next', async () => {
    const raw = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockImplementation(async () => Response.json({ ok: true, result: true }));
    const wrapper = Object.assign(vi.fn(), { __nextPatched: true, _nextOriginalFetch: raw });
    vi.stubGlobal('fetch', wrapper);
    const client = createTelegramClient('test-token');
    await client.send(91001021, 'messaggio-riservato');
    await client.answer('riservato-callback');
    await client.download('riservato-allegato');
    expect(wrapper).not.toHaveBeenCalled();
    expect(raw).toHaveBeenCalledTimes(3);
    for (const [url, init] of raw.mock.calls) {
      expect(url).not.toMatch(/91001021|riservato/);
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
      expect(init.body).toContain('riservato');
    }
  });

  it('non ripiega sul tracciamento completo se manca il trasporto originario', async () => {
    const wrapper = Object.assign(vi.fn(), { __nextPatched: true });
    vi.stubGlobal('fetch', wrapper);
    await expect(channelFetch('https://example.invalid')).rejects.toThrow('non disponibile');
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('lascia visibili tipo ed esito senza copiare eccezioni, percorso o parametri', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = Object.assign(new Error('segreto'), { name: 'segreto' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(channelFetch('https://example.invalid/segreto')).rejects.toThrow('Richiesta al canale non riuscita');
    expect(diagnosticKind(failure)).toBe('Error');
    logTechnical('lettura', 'test', new DatabaseError('segreto', 'segreto'));
    logTechnical('lettura', 'test', new DatabaseError('segreto', '42501'));
    expect(log).toHaveBeenCalledOnce();
    expect(db).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(db.mock.calls)).toContain('42501');
    expect(JSON.stringify([log.mock.calls, db.mock.calls])).not.toContain('segreto');
  });
});
