// =============================================================================
// Una chat Telegram finta per i collaudi d'integrazione: consegna aggiornamenti
// al banco di prova (`handleTelegramUpdate`) con un client Telegram finto e
// raccoglie le risposte. Nessuna configurazione di chat o pasticceria: come nel
// banco vero, chi scrive è riconosciuto dal PROPRIO collegamento.
// =============================================================================
import { telegramUpdateSchema, type TelegramButton, type TelegramClient } from '@/modules/agent-capture/telegram';
import { handleTelegramUpdate } from '../telegram-updates';
import { siteLink } from '../site-link';
import type { ClaudeDeps } from '../claude';
import type { Chat, MimoScript } from './world';

export interface TelegramSent { chatId: number; text: string; buttons: TelegramButton[] }

/** I confronti fra canali riguardano il riepilogo. Si toglie solo l’indirizzo
 * esatto della proposta confermabile, dopo averne verificato id e revisione.
 * Nei messaggi lunghi i pulsanti vengono consegnati nella parte successiva. */
export function tgSummary<T extends Pick<TelegramSent, 'text' | 'buttons'>>(out: T[]): T[] {
  return out.map((m, i) => {
    if (!m.text.includes('Apri lo stesso riepilogo nell’app · ')) return m;
    const buttons = m.buttons.length ? m.buttons : out[i + 1]?.buttons;
    const tap = buttons?.find(b => b.callback_data.endsWith(':confirm'));
    const [, id, revision] = tap?.callback_data.split(':') ?? [];
    const link = tap && siteLink(`/activity?coda=oggi&proposta=${id}&revisione=${revision}`);
    const suffix = `\nApri lo stesso riepilogo nell’app · ${link}`;
    if (!link || !m.text.endsWith(suffix)) throw new Error('Il link deve indicare la stessa proposta e revisione del pulsante');
    return { ...m, text: m.text.slice(0, -suffix.length) };
  });
}

const CONFIG = { token: '730000001:sintetico-collaudo', apiUrl: 'http://127.0.0.1:1' };
let nextUpdate = Math.floor(Math.random() * 1e9);

export class TelegramTestChat {
  readonly sent: TelegramSent[] = [];
  readonly answered: string[] = [];
  dropReplies = false;
  /** Claude finto per le frasi libere: assente = spento, come in produzione senza impostazioni. */
  claude: ClaudeDeps | undefined = undefined;
  /** `engine` presta la lettura finta (MiMo) e i media di una chat del mondo. */
  constructor(readonly chatId: number, private readonly engine: Chat) {}

  private plain = (html: string) => html.replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
  readonly client: TelegramClient = {
    send: async (chatId, text) => { if (this.dropReplies) return false; this.sent.push({ chatId, text, buttons: [] }); return true; },
    sendHtml: async (chatId, html, rows) => { if (this.dropReplies) return false; this.sent.push({ chatId, text: this.plain(html), buttons: (rows ?? []).flat() }); return true; },
    answer: async (id) => { this.answered.push(id); return true; },
    download: async (id) => this.engine.media.get(id)?.bytes ?? null,
  };

  async deliver(update: Record<string, unknown>): Promise<TelegramSent[]> {
    const from = this.sent.length;
    await handleTelegramUpdate(CONFIG, telegramUpdateSchema.parse(update), { client: this.client, mimo: this.engine.deps().mimo, ratePerMinute: 100_000, ...(this.engine.clock ? { now: this.engine.clock } : {}), ...(this.claude ? { claude: this.claude } : {}) });
    return this.sent.slice(from);
  }
  message(part: Record<string, unknown>, chat: { id: number; type: string } = { id: this.chatId, type: 'private' }) {
    return { update_id: ++nextUpdate, message: { chat, ...part } };
  }
  say(text: string) { return this.deliver(this.message({ text })); }
  /** Un vocale: la trascrizione finta (MiMo) restituisce `script`, senza punteggiatura se così è scritto. */
  voice(script: MimoScript) {
    const media = this.engine.voiceMessage(script).media!;
    return this.deliver(this.message({ voice: { file_id: media.id, duration: 4, file_size: 64 } }));
  }
  tap(data: string) {
    return this.deliver({ update_id: ++nextUpdate, callback_query: { id: `cb-${nextUpdate}`, message: { chat: { id: this.chatId, type: 'private' } }, data } });
  }
}

export const tgText = (messages: TelegramSent[]) => messages.map((m) => m.text).join('\n---\n');
export const tgVerb = (messages: TelegramSent[], verb: 'confirm' | 'fix' | 'cancel') => {
  const found = [...messages].reverse().flatMap((m) => m.buttons).find((b) => b.callback_data.endsWith(`:${verb}`));
  if (!found) throw new Error(`Nessun pulsante «${verb}» in: ${tgText(messages)}`);
  return found.callback_data;
};
