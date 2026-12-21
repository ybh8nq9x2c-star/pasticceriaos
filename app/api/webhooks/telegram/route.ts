// =============================================================================
// app/api/webhooks/telegram/route.ts — webhook del bot Telegram.
//
// Prima di tutto il segreto del webhook (X-Telegram-Bot-Api-Secret-Token): senza
// quello giusto 403, senza leggere il corpo. Poi il modo, deciso solo
// dall'ambiente (`readTelegramChannel`, modules/whatsapp/telegram.ts):
//   • produzione o banco di prova locale → lo stesso motore di WhatsApp, ogni
//     mittente con il PROPRIO collegamento. Testo e pulsanti si elaborano PRIMA di
//     rispondere: 200 solo quando l'esito è salvato (o non c'era nulla da fare);
//     se la stessa richiesta è ancora in lavorazione o la risposta non è partita,
//     o se qualcosa si rompe prima di uno stato salvato, 503 e Telegram riconsegna
//     (la deduplica persistente del motore rende innocua la riconsegna). Foto, PDF e
//     vocali di una chat collegata: 200 appena l'evento è REGISTRATO nel database;
//     la lettura parte dopo la risposta, con la presa in carico nel database, e ciò
//     che un riavvio interrompe lo riprende il recupero (telegram-updates.ts). Un
//     errore che si ripete per dieci minuti sullo stesso aggiornamento smette di
//     chiedere la riconsegna (non deve bloccare la coda del bot); un corpo illeggibile
//     non si riconsegna mai (200, con il motivo nei log);
//   • produzione richiesta ma configurazione incompleta → 503, nessuna elaborazione,
//     mai il banco e mai il pilota;
//   • altrimenti il pilota M1T di sola trascrizione (ADR 013), senza scritture.
// Senza alcuna configurazione risponde 503.
// =============================================================================
import { diagnosticKind } from '@/modules/whatsapp/errors';
import { after } from 'next/server';
import { admitPilotUpdate, processPilotUpdate } from '@/modules/agent-capture/pilot';
import { readBoundedBody, readPilotConfig, telegramUpdateSchema, validWebhookSecret } from '@/modules/agent-capture/telegram';
import { readTelegramChannel, telegramLive } from '@/modules/whatsapp/telegram';
import { acceptTelegramUpdate, runTelegramJob, sweepTelegramSoon, trackTelegramBackground } from '@/modules/whatsapp/telegram-updates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const reply = (status: number) => Response.json({ ok: status === 200 }, { status });

// Primo errore per aggiornamento (solo in questo processo): oltre GIVE_UP_MS si risponde 200.
const GIVE_UP_MS = 10 * 60_000;
const firstFailure = new Map<number, number>();

/**
 * Lavoro dopo la risposta. Non è la garanzia: ciò che conta è già nel database (evento acquisito) e il recupero lo
 * riprende se il processo si ferma. Fuori da una richiesta (collaudi che chiamano POST) `after` non esiste: stesso
 * lavoro, staccato e tracciato.
 */
function afterResponse(task: () => Promise<void>): void {
  try {
    after(task);
  } catch {
    trackTelegramBackground(task());
  }
}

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

  // Con il canale attivo un corpo che non si legge non migliora riconsegnandolo: 200 e il motivo nei log.
  const unreadable = (status: 400 | 413) => {
    if (!telegramLive(channel)) return reply(status);
    console.warn('[telegram] aggiornamento illeggibile: scartato', { reason: status === 413 ? 'troppo_grande' : 'non_valido' });
    return reply(200);
  };
  let body: unknown;
  try {
    const raw = await readBoundedBody(request, 64 * 1024);
    if (!raw) return unreadable(413);
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return unreadable(400);
  }
  const parsed = telegramUpdateSchema.safeParse(body);
  if (!parsed.success) return unreadable(400);

  if (telegramLive(channel)) {
    // Nessuna deduplica in memoria: un 200 dice che l'aggiornamento è elaborato o REGISTRATO nel database,
    // mai che è solo nella memoria di questo processo.
    const id = parsed.data.update_id;
    const config = channel.config;
    try {
      const accepted = await acceptTelegramUpdate(config, parsed.data);
      firstFailure.delete(id);
      const job = accepted.job;
      if (job) afterResponse(() => runTelegramJob(config, job));
      afterResponse(() => sweepTelegramSoon(config));
      // Telegram esegue sendMessage dalla risposta HTTP. Il 200 non attesta la consegna.
      // Solo un avviso di servizio privo di codici, mai una seconda elaborazione.
      if (accepted.notice) return Response.json(accepted.notice, { headers: { 'Cache-Control': 'no-store' } });
      return reply(accepted.outcome === 'done' ? 200 : 503);
    } catch (error) {
      const now = Date.now();
      if (firstFailure.size > 1000) firstFailure.clear();
      const since = firstFailure.get(id) ?? now;
      firstFailure.set(id, since);
      // Mai il contenuto del messaggio nei log ordinari.
      const name = diagnosticKind(error);
      if (now - since >= GIVE_UP_MS) {
        firstFailure.delete(id);
        console.error('[telegram] aggiornamento non elaborato da dieci minuti: smetto di chiederne la riconsegna', { error: name });
        return reply(200);
      }
      console.error('[telegram] aggiornamento non elaborato: chiedo la riconsegna', { error: name });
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
