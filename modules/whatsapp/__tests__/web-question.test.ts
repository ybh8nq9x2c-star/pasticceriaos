import { beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireInbound, processAcquired, type EngineDeps } from '../engine';
import { parseButtonId } from '../render';
import { webQuestion } from '../web-question';
import { CATALOG } from './fixtures';

vi.mock('server-only', () => ({}));
vi.mock('../catalog', () => ({ loadCatalog: async () => CATALOG }));
vi.mock('../session', () => ({ runAsMember: async (_who: unknown, run: () => Promise<unknown>) => run() }));

const now = new Date('2026-12-02T10:00:00Z');
const link = { id: 'web-a', channel: 'web', status: 'active', user_id: 'a', organization_id: 'org', wa_user_id: 'web:a' } as const;
const first = { id: '11111111-1111-4111-8111-111111111111', revision: 3 };
const second = { id: '22222222-2222-4222-8222-222222222222', revision: 1 };
const proposal = {
  ...first, user_id: link.user_id, organization_id: link.organization_id, link_id: link.id,
  status: 'open' as const, kind: 'question' as const, expires_at: '2026-12-02T10:10:00Z', summary: 'Come vuoi procedere?',
  payload: {}, pending: { field: 'cut', options: [{ label: 'Rimando la foto del foglio', value: 'resend' }] },
};

describe('domanda web scelta da Da confermare', () => {
  it('trasmette solo testo e pulsanti vincolati alla revisione, compresa la correzione di una proposta', () => {
    const q = webQuestion(link, proposal, first, now);
    expect(q).toEqual({ ...first, acceptsText: true, body: proposal.summary, buttons: [
      { id: `p:${first.id}:3:answer:0`, title: 'Rimando la foto del foglio' },
    ] });
    expect(webQuestion(link, { ...proposal, kind: 'write', pending: { field: 'amend' } }, first, now)?.acceptsText).toBe(true);
    const choice = webQuestion(link, { ...proposal, kind: 'choice' }, first, now);
    expect(choice?.acceptsText).toBe(false);
    expect(parseButtonId(choice!.buttons[0].id)).toEqual({ proposalId: first.id, revision: first.revision, verb: 'choice', index: 0 });
  });

  it('esclude domande di un altro utente, pasticceria, collegamento o canale', () => {
    for (const change of [{ user_id: 'b' }, { organization_id: 'org-b' }, { link_id: 'web-b' }, { link_id: null }]) {
      expect(webQuestion(link, { ...proposal, ...change }, first, now)).toBeNull();
    }
    expect(webQuestion({ ...link, channel: 'telegram' }, proposal, first, now)).toBeNull();
    expect(webQuestion({ ...link, status: 'revoked' }, proposal, first, now)).toBeNull();
  });

  it('rifiuta revisioni superate, scadenze, conferme e domande chiuse', () => {
    for (const change of [{ ...second }, { revision: 4 }, { status: 'cancelled' as const }, { expires_at: now.toISOString() },
      { expires_at: 'data non valida' }, { kind: 'write' as const }, { pending: null }]) {
      expect(webQuestion(link, { ...proposal, ...change }, first, now)).toBeNull();
    }
    expect(webQuestion(link, null, first, now)).toBeNull();
  });
});

// Il motore vero, con la sola persistenza in memoria. Due domande aperte, la prima più vecchia.
const transition = vi.fn();
const memberRole = vi.fn();
const send = vi.fn();
let acquired: unknown;
vi.mock('../repository', () => ({
  memberOpenWork: async () => [], findActiveLink: async () => link, getLink: async () => link,
  getMemberRole: async () => ({ role: 'baker', email: 'baker@example.test' }),
  getMembershipRole: () => memberRole(), touchLink: async () => {}, countRecentEvents: async () => 1,
  insertEvent: async (row: { acquired: unknown }) => { acquired = row.acquired; return { event: { id: 'e' }, duplicate: false }; },
  claimEvent: async () => ({ event: { id: 'e', link_id: link.id, organization_id: link.organization_id, kind: 'text', transcript: { acquired } }, retake: false }),
  getProposal: async (id: string) => [{ ...proposal, ...second }, proposal].find(p => p.id === id),
  transitionProposal: (...args: unknown[]) => transition(...args), revokeOpenProposals: async () => {},
  patchEvent: async () => {}, completeClaimed: async () => true,
}));

const message = { kind: 'text', text: 'Rimando la foto', userId: link.wa_user_id, phone: null, wamid: 'web:a:m',
  phoneNumberId: 'web', profileName: null, buttonId: null, media: null, rawType: 'text' } as const;
const deps: EngineDeps = { channel: 'web', now: () => now, transport: { send, media: async () => null }, mimo: null };

describe('risposta indirizzata anche dopo un’interruzione', () => {
  beforeEach(() => {
    transition.mockReset().mockResolvedValue(proposal);
    memberRole.mockReset().mockResolvedValue('baker');
    send.mockReset().mockResolvedValue(true);
  });

  it('usa la domanda e il testo acquisiti insieme, mai la domanda più recente', async () => {
    await acquireInbound(message, deps, first);
    expect(acquired).toMatchObject({ text: message.text, replyTo: first });
    await processAcquired({ ...message, text: 'Altra richiesta' }, 'e', deps);
    expect(transition).toHaveBeenCalledTimes(1);
    expect(transition).toHaveBeenCalledWith(first.id, { status: 'open', revision: 3 }, { status: 'superseded' });
    expect(send.mock.lastCall?.[1].body).toContain('aspetto la nuova foto');
  });

  it('se cambia la revisione non interpreta la risposta come una richiesta libera', async () => {
    await acquireInbound(message, deps, { ...first, revision: 2 });
    await processAcquired(message, 'e', deps);
    expect(transition).not.toHaveBeenCalled();
    expect(send.mock.lastCall?.[1].body).toContain('non è più disponibile');
  });

  it('non prosegue se una seconda scheda ha già risposto', async () => {
    transition.mockResolvedValue(null);
    await acquireInbound(message, deps, first);
    await processAcquired(message, 'e', deps);
    expect(send.mock.lastCall?.[1].body).toContain('già cambiata');
  });

  it('ricontrolla l’appartenenza prima della risposta', async () => {
    await acquireInbound(message, deps, first);
    memberRole.mockResolvedValue(null);
    await processAcquired(message, 'e', deps);
    expect(transition).not.toHaveBeenCalled();
    expect(send.mock.lastCall?.[1].body).not.toContain('aspetto la nuova foto');
  });
});
