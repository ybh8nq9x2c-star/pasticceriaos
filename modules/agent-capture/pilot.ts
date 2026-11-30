import 'server-only';

import { FACT_LABELS } from '@/lib/fact-state';
import { readPilotCatalog } from './catalog';
import { CAPTURE_COPY, extractReservation } from './extract';
import { PilotState, pilotChatAllowed, proposalButtons } from './pilot-state';
import { dryRunPayload, renderProposal } from './proposal';
import { createTelegramClient, type TelegramUpdate, type readPilotConfig } from './telegram';
import { MAX_VOICE_BYTES, MAX_VOICE_SECONDS, transcribeVoice } from './transcribe';

const state = new PilotState();
const EXPIRED = 'Questa proposta non è più valida, mandane una nuova.';
const CLOSED = 'Bot in prova: non ancora aperto ai clienti.';
const CORRECTION = 'Riscrivi il comando completo a testo con prodotto, quantità e data corretti.';
const RATE_LIMIT = 20;
const WAIT = 'Hai mandato molti messaggi. Riprova tra un minuto.';
const ASR_COPY = {
  too_long: 'La nota supera 90 secondi. Manda una nota più breve o scrivi il comando.',
  unavailable: 'Trascrizione non disponibile: riprova o scrivi il comando a testo.',
  invalid: 'Non riesco a leggere questa nota. Registra un vocale in Telegram o scrivi il comando.',
  unclear: FACT_LABELS.to_verify + ' · La nota contiene un passaggio poco chiaro. Ripetilo o scrivi il comando.',
} as const;

export function admitPilotUpdate(updateId: number) {
  return state.admitUpdate(updateId);
}

export async function processPilotUpdate(
  config: NonNullable<ReturnType<typeof readPilotConfig>>,
  update: TelegramUpdate,
  receivedAt: Date,
) {
  const telegram = createTelegramClient(config.token);
  const callback = update.callback_query;
  const message = update.message;
  const chat = message?.chat ?? callback?.message?.chat;
  if (!chat) {
    if (callback) await telegram.answer(callback.id, EXPIRED);
    return;
  }
  if (chat.type !== 'private') return;

  const count = state.rate(chat.id);
  if (!pilotChatAllowed(chat.type, chat.id, config.allowlist)) {
    if (count === 1) console.info('[telegram-pilot] chat_non_ammessa');
    if (callback) await telegram.answer(callback.id, CLOSED);
    else if (count <= RATE_LIMIT) await telegram.send(chat.id, CLOSED);
    return;
  }
  if (count > RATE_LIMIT) {
    if (callback) await telegram.answer(callback.id, WAIT);
    else if (count === RATE_LIMIT + 1) await telegram.send(chat.id, WAIT);
    return;
  }

  if (callback) {
    const consumed = state.consume(chat.id, callback.data ?? '');
    if (!consumed) {
      await telegram.answer(callback.id, EXPIRED);
      return;
    }
    await telegram.answer(callback.id);
    if (consumed.action === 'confirm') {
      console.info('[telegram-pilot] conferma_dry_run', dryRunPayload(config.organizationId, consumed.reservation));
      await telegram.send(chat.id, 'Pilota: conferma registrata — la scrittura non è collegata in prova.');
    } else {
      await telegram.send(chat.id, consumed.action === 'correct' ? CORRECTION : 'Annullato: niente registrato.');
    }
    return;
  }
  if (!message) return;

  const attempt = state.beginMessage(chat.id);
  if (!attempt) {
    await telegram.send(chat.id, 'Sto leggendo il comando precedente. Aspetta la risposta e riprova.');
    return;
  }
  try {
    let text = message.text ?? '';
    let transcript = '';
    if (message.voice) {
      if (attempt.correcting) {
        await telegram.send(chat.id, CORRECTION);
        return;
      }
      const voice = message.voice;
      if (voice.duration > MAX_VOICE_SECONDS) {
        await telegram.send(chat.id, ASR_COPY.too_long);
        return;
      }
      const result = await transcribeVoice(() =>
        (voice.file_size ?? 0) > MAX_VOICE_BYTES ? Promise.resolve(null) : telegram.download(voice.file_id));
      if ((result.kind === 'text' || result.kind === 'unclear') && result.text) {
        transcript = 'Trascrizione della nota\n' + result.text + '\n\n';
      }
      if (result.kind !== 'text') {
        await telegram.send(chat.id, transcript + ASR_COPY[result.kind]);
        return;
      }
      text = result.text;
    }
    console.info('[telegram-pilot] comando_ricevuto', { characters: text.length });

    const catalog = /[\p{L}\d]/u.test(text) ? await readPilotCatalog(config.organizationId) : [];
    if (!catalog) {
      await telegram.send(chat.id, transcript + CAPTURE_COPY.catalog);
      return;
    }
    const result = await extractReservation(text, catalog, receivedAt);
    if (result.kind === 'question') {
      await telegram.send(chat.id, transcript + CAPTURE_COPY[result.reason] +
        (attempt.correcting ? '\n' + CORRECTION : ''));
      return;
    }

    const proposal = state.propose(chat.id, result.reservation);
    if (!await telegram.send(chat.id, transcript + renderProposal(result.reservation), proposalButtons(proposal))) {
      state.dropProposal(chat.id, proposal);
      console.warn('[telegram-pilot] proposta_non_consegnata');
    }
  } finally {
    state.finishMessage(chat.id);
  }
}
