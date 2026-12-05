// =============================================================================
// app/api/webhooks/telegram/route.ts — webhook del bot Telegram.
//
// Prima di tutto il segreto del webhook (X-Telegram-Bot-Api-Secret-Token): senza
// quello giusto 403, senza leggere il corpo. Poi il modo, deciso solo
// dall'ambiente (`readTelegramChannel`, modules/whatsapp/telegram.ts):
//   • produzione o banco di prova locale → lo stesso motore di WhatsApp, ogni
//     mittente con il PROPRIO collegamento. L'aggiornamento si elabora PRIMA di
//     rispondere: 200 solo quando l'esito è salvato (o non c'era nulla da fare);
//     se la stessa richiesta è ancora in lavorazione o la risposta non è partita,
//     o se qualcosa si rompe prima di uno stato salvato, 503 e Telegram riconsegna
//     (la deduplica persistente del motore rende innocua la riconsegna);
//   • produzione richiesta ma configurazione incompleta → 503, nessuna elaborazione,
//     mai il banco e mai il pilota;
//   • altrimenti il pilota M1T di sola trascrizione (ADR 013), senza scritture.
// Senza alcuna configurazione risponde 503.
// =============================================================================
import { after } from 'next/server';
import { admitPilotUpdate, processPilotUpdate } from '@/modules/agent-capture/pilot';
import { readBoundedBody, readPilotConfig, telegramUpdateSchema, validWebhookSecret } from '@/modules/agent-capture/telegram';
import { readTelegramChannel, telegramLive } from '@/modules/whatsapp/telegram';
import { handleTelegramUpdate } from '@/modules/whatsapp/telegram-updates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const reply = (status: number) => Response.json({ ok: status === 200 }, { status });

export async function POST(request: Request) {
  const receivedAt = new Date();
  const header = request.headers.get('x-telegram-bot-api-secret-token');
  if (!validWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET?.trim(), header)) return reply(403);

  const channel = readTelegramChannel(process.env);
  if (channel.state === 'incomplete') {
    // Solo i NOMI di ciò che manca: mai un valore.
    console.warn('[telegram] produzione richiesta ma configurazione incompleta', { missing: channel.missing });
    return reply(503);
  }
  const pilot = channel.state === 'off' ? readPilotConfig(process.env) : null;
  if (!telegramLive(channel) && !pilot) return reply(503);

  let body: unknown;
  try {
    const raw = await readBoundedBody(request, 64 * 1024);
    if (!raw) return reply(413);
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return reply(400);
  }
  const parsed = telegramUpdateSchema.safeParse(body);
  if (!parsed.success) return reply(400);

  if (telegramLive(channel)) {
    // Nessuna deduplica in memoria e nessun lavoro dopo la risposta: un riavvio o un errore non
    // devono far dichiarare acquisito un aggiornamento che poi si perde.
    try {
      return reply((await handleTelegramUpdate(channel.config, parsed.data)) === 'done' ? 200 : 503);
    } catch (error) {
      // Mai il contenuto del messaggio nei log ordinari.
      console.error('[telegram] aggiornamento non elaborato: chiedo la riconsegna', { error: error instanceof Error ? error.name : 'unknown' });
      return reply(503);
    }
  }

  if (!admitPilotUpdate(parsed.data.update_id)) return reply(200);
  after(async () => {
    try {
      await processPilotUpdate(pilot!, parsed.data, receivedAt);
    } catch {
      console.warn('[telegram-pilot] elaborazione_fallita');
    }
  });
  return reply(200);
}
