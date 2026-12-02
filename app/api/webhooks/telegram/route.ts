// =============================================================================
// app/api/webhooks/telegram/route.ts — Telegram: solo collaudo, mai canale clienti.
//
// Dopo il segreto del webhook la route ha due modi, decisi dall'ambiente:
//   • banco di prova del motore operativo (modules/whatsapp/telegram.ts): solo
//     su uno stack Supabase locale, una chat, una pasticceria di prova. Testo,
//     vocali, foto e pulsanti entrano nello stesso motore di WhatsApp;
//   • altrimenti il pilota M1T di sola trascrizione (ADR 013), senza scritture.
// Senza configurazione risponde 503: è lo stato della produzione.
// =============================================================================
import { after } from 'next/server';
import { admitPilotUpdate, processPilotUpdate } from '@/modules/agent-capture/pilot';
import { readBoundedBody, readPilotConfig, telegramUpdateSchema, validWebhookSecret, type TelegramUpdate } from '@/modules/agent-capture/telegram';
import { isChannelSessionConfigured } from '@/modules/whatsapp/session';
import { readTelegramBenchConfig, type TelegramBenchConfig } from '@/modules/whatsapp/telegram';
import { handleTelegramBenchUpdate, isSlowUpdate } from '@/modules/whatsapp/telegram-bench';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

async function runBench(config: TelegramBenchConfig, update: TelegramUpdate): Promise<void> {
  try {
    await handleTelegramBenchUpdate(config, update);
  } catch (error) {
    // Mai il contenuto del messaggio nei log ordinari.
    console.error('[telegram-bench] aggiornamento non elaborato', { error: error instanceof Error ? error.name : 'unknown' });
  }
}

export async function POST(request: Request) {
  const receivedAt = new Date();
  const header = request.headers.get('x-telegram-bot-api-secret-token');
  if (!validWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET?.trim(), header)) {
    return Response.json({ ok: false }, { status: 403 });
  }
  const bench = isChannelSessionConfigured() ? readTelegramBenchConfig(process.env) : null;
  const pilot = bench ? null : readPilotConfig(process.env);
  if (!bench && !pilot) return Response.json({ ok: false }, { status: 503 });

  let body: unknown;
  try {
    const raw = await readBoundedBody(request, 64 * 1024);
    if (!raw) return Response.json({ ok: false }, { status: 413 });
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }
  const parsed = telegramUpdateSchema.safeParse(body);
  if (!parsed.success) return Response.json({ ok: false }, { status: 400 });
  if (!admitPilotUpdate(parsed.data.update_id)) return Response.json({ ok: true });

  if (bench) {
    // Testo e pulsanti si elaborano prima di rispondere; vocali, foto e PDF dopo
    // (la deduplica del motore rende innocua una riconsegna).
    if (isSlowUpdate(parsed.data)) after(() => runBench(bench, parsed.data));
    else await runBench(bench, parsed.data);
    return Response.json({ ok: true });
  }

  after(async () => {
    try {
      await processPilotUpdate(pilot!, parsed.data, receivedAt);
    } catch {
      console.warn('[telegram-pilot] elaborazione_fallita');
    }
  });
  return Response.json({ ok: true });
}
