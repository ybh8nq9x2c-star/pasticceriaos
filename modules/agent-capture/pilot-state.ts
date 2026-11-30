import { randomBytes } from 'node:crypto';
import type { Reservation } from './contract';

const MINUTE = 60_000;
const UPDATE_TTL = 10 * MINUTE;
const PROPOSAL_TTL = 15 * MINUTE;
const MAX_TRACKED_IDS = 4096;

const BUTTONS = { confirm: 'Confermo', correct: 'Correggi', cancel: 'Annulla' } as const;
type Action = keyof typeof BUTTONS;

type Proposal = {
  version: number;
  token: string;
  reservation: Reservation;
};

type ChatState = {
  expiresAt: number;
  version: number;
  pending?: Proposal;
  correcting?: boolean;
  busy?: boolean;
};

export function pilotChatAllowed(type: string, chatId: number, allowlist: ReadonlySet<number>) {
  return type === 'private' && allowlist.has(chatId);
}

export function proposalButtons(proposal: Proposal) {
  return (Object.keys(BUTTONS) as Action[]).map((action) => ({
    text: BUTTONS[action],
    callback_data: 'm1t:' + proposal.version + ':' + proposal.token + ':' + action,
  }));
}

export class PilotState {
  private seen = new Map<number, number>();
  private rates = new Map<number, { until: number; count: number }>();
  private chats = new Map<number, ChatState>();

  constructor(private now: () => number = Date.now) {}

  admitUpdate(id: number) {
    const now = this.now();
    const expiresAt = this.seen.get(id);
    if (expiresAt !== undefined && expiresAt > now) return false;
    for (const [key, until] of this.seen) {
      if (until > now && this.seen.size < MAX_TRACKED_IDS) break;
      this.seen.delete(key);
    }
    this.seen.set(id, now + UPDATE_TTL);
    return true;
  }

  rate(chatId: number) {
    const now = this.now();
    let rate = this.rates.get(chatId);
    if (!rate || rate.until <= now) {
      if (this.rates.size >= MAX_TRACKED_IDS) {
        this.rates.delete(this.rates.keys().next().value!);
      }
      rate = { until: now + MINUTE, count: 0 };
      this.rates.set(chatId, rate);
    }
    return ++rate.count;
  }

  beginMessage(chatId: number) {
    const state = this.chat(chatId);
    if (state.busy) return null;
    state.busy = true;
    delete state.pending;
    return { correcting: state.correcting === true };
  }

  finishMessage(chatId: number) {
    const state = this.chat(chatId);
    state.busy = false;
  }

  propose(chatId: number, reservation: Reservation): Proposal {
    const state = this.chat(chatId);
    const proposal = { version: ++state.version, token: randomBytes(12).toString('base64url'), reservation };
    state.pending = proposal;
    state.correcting = false;
    state.expiresAt = this.now() + PROPOSAL_TTL;
    return proposal;
  }

  dropProposal(chatId: number, proposal: Proposal) {
    const state = this.chat(chatId);
    if (state.pending === proposal) delete state.pending;
  }

  consume(chatId: number, data: string): { action: Action; reservation: Reservation } | null {
    const state = this.chats.get(chatId);
    const proposal = state?.pending;
    const match = /^m1t:(\d+):([\w-]{16}):(confirm|correct|cancel)$/u.exec(data);
    if (!match || !state || !proposal || state.expiresAt <= this.now() ||
        match[1] !== String(proposal.version) || match[2] !== proposal.token) return null;
    delete state.pending;
    const action = match[3] as Action;
    if (action === 'correct') {
      state.correcting = true;
      state.expiresAt = this.now() + PROPOSAL_TTL;
    }
    return { action, reservation: proposal.reservation };
  }

  private chat(chatId: number) {
    let chat = this.chats.get(chatId);
    if (!chat || (!chat.busy && chat.expiresAt <= this.now())) {
      for (const [id, state] of this.chats) {
        if (!state.busy && state.expiresAt <= this.now()) this.chats.delete(id);
      }
      chat = { expiresAt: this.now() + PROPOSAL_TTL, version: 0 };
      this.chats.set(chatId, chat);
    }
    return chat;
  }
}
