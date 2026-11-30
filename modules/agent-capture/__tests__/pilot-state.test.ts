import { describe, expect, it } from 'vitest';
import type { Reservation } from '../contract';
import { PilotState, pilotChatAllowed, proposalButtons } from '../pilot-state';
import { readBoundedBody, readPilotConfig, telegramUpdateSchema, validWebhookSecret } from '../telegram';

const reservation: Reservation = {
  product: { id: 'one', name: 'Sacher' }, quantity: { amount: 1, unit: 'pezzi' },
  date: '2025-12-06', slot: null, servings: null,
};

describe('M1T · sessione pilota', () => {
  it('mappa i tre pulsanti, lega il token alla chat e consuma una sola conferma', () => {
    const state = new PilotState();
    const [confirm, correct, cancel] = proposalButtons(state.propose(1, reservation));
    expect([confirm.text, correct.text, cancel.text]).toEqual(['Confermo', 'Correggi', 'Annulla']);
    expect(Buffer.byteLength(confirm.callback_data)).toBeLessThanOrEqual(64);
    expect(state.consume(2, confirm.callback_data)).toBeNull();
    expect(state.consume(1, confirm.callback_data)).toEqual({ action: 'confirm', reservation });
    expect(state.consume(1, confirm.callback_data)).toBeNull();
    expect(state.consume(1, correct.callback_data)).toBeNull();
  });

  it('scarta la proposta precedente alla correzione e ne incrementa la revisione', () => {
    const state = new PilotState();
    const proposal = state.propose(1, reservation);
    const [confirm, correct] = proposalButtons(proposal);
    expect(state.consume(1, correct.callback_data)?.action).toBe('correct');
    expect(state.beginMessage(1)).toEqual({ correcting: true });
    expect(state.beginMessage(1)).toBeNull();
    const changed = { ...reservation, date: '2025-12-07' };
    const next = state.propose(1, changed);
    state.finishMessage(1);
    expect(next.version).toBe(proposal.version + 1);
    expect(state.consume(1, confirm.callback_data)).toBeNull();
    expect(state.consume(1, proposalButtons(next)[0].callback_data)).toEqual({
      action: 'confirm', reservation: changed,
    });
  });

  it('annulla, scade e invalida anche se parte un nuovo comando', () => {
    let now = 0;
    const state = new PilotState(() => now);
    const [first, , cancel] = proposalButtons(state.propose(1, reservation));
    expect(state.consume(1, cancel.callback_data)?.action).toBe('cancel');
    expect(state.consume(1, first.callback_data)).toBeNull();
    const [stale] = proposalButtons(state.propose(1, reservation));
    now += 15 * 60_000;
    expect(state.consume(1, stale.callback_data)).toBeNull();
    const [replacement] = proposalButtons(state.propose(1, reservation));
    expect(state.beginMessage(1)).toEqual({ correcting: false });
    expect(state.consume(1, replacement.callback_data)).toBeNull();
  });

  it('deduplica gli update e separa il rate limit per chat e per minuto', () => {
    let now = 0;
    const state = new PilotState(() => now);
    expect(state.admitUpdate(42)).toBe(true);
    expect(state.admitUpdate(42)).toBe(false);
    expect(state.admitUpdate(43)).toBe(true);
    for (let count = 1; count <= 21; count++) expect(state.rate(1)).toBe(count);
    expect(state.rate(2)).toBe(1);
    now += 60_000;
    expect(state.rate(1)).toBe(1);
    expect(state.admitUpdate(42)).toBe(false);
    now += 9 * 60_000;
    expect(state.admitUpdate(42)).toBe(true);
  });
});

describe('M1T · confine Telegram', () => {
  it('confronta il segreto, richiede configurazione completa e ammette solo ID privati in allowlist', () => {
    expect(validWebhookSecret(undefined, 'test')).toBe(false);
    expect(validWebhookSecret('test', null)).toBe(false);
    expect(validWebhookSecret('test', 'test1')).toBe(false);
    expect(validWebhookSecret('test', 'test')).toBe(true);
    const env = {
      TELEGRAM_BOT_TOKEN: '123:token-di-test',
      TELEGRAM_PILOT_ORG_ID: 'd0d41c86-e99b-420b-9598-af277351bdaa',
      TELEGRAM_PILOT_CHAT_IDS: '1, 5',
    };
    expect(readPilotConfig({ ...env, TELEGRAM_BOT_TOKEN: '' })).toBeNull();
    expect(readPilotConfig({ ...env, TELEGRAM_PILOT_CHAT_IDS: '1, gruppi' })).toBeNull();
    expect(readPilotConfig({ ...env, TELEGRAM_PILOT_ORG_ID: 'assente' })).toBeNull();
    const { allowlist } = readPilotConfig(env)!;
    expect(pilotChatAllowed('private', 5, allowlist)).toBe(true);
    expect(pilotChatAllowed('private', 2, allowlist)).toBe(false);
    expect(pilotChatAllowed('group', 5, allowlist)).toBe(false);
  });

  it('valida update, dimensione del callback e buffer anche senza Content-Length', async () => {
    const callback = { id: 'callback-id', message: { chat: { id: 1, type: 'private' } }, data: 'test' };
    expect(telegramUpdateSchema.safeParse({ update_id: 1, callback_query: callback }).success).toBe(true);
    expect(telegramUpdateSchema.safeParse({
      update_id: 1, callback_query: { ...callback, data: 'x'.repeat(65) },
    }).success).toBe(false);
    expect((await readBoundedBody(new Response('piccolo'), 10))?.toString()).toBe('piccolo');
    expect(await readBoundedBody(new Response('eccede il limite'), 10)).toBeNull();
  });
});
