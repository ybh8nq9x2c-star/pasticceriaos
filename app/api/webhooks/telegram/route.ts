import { after } from 'next/server';
import { admitPilotUpdate, processPilotUpdate } from '@/modules/agent-capture/pilot';
import { readBoundedBody, readPilotConfig, telegramUpdateSchema, validWebhookSecret } from '@/modules/agent-capture/telegram';

export const runtime = 'nodejs';
export const maxDuration = 90;

export async function POST(request: Request) {
  const receivedAt = new Date();
  const header = request.headers.get('x-telegram-bot-api-secret-token');
  if (!validWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET?.trim(), header)) {
    return Response.json({ ok: false }, { status: 403 });
  }
  const config = readPilotConfig(process.env);
  if (!config) return Response.json({ ok: false }, { status: 503 });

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
  if (admitPilotUpdate(parsed.data.update_id)) {
    after(async () => {
      try {
        await processPilotUpdate(config, parsed.data, receivedAt);
      } catch {
        console.warn('[telegram-pilot] elaborazione_fallita');
      }
    });
  }
  return Response.json({ ok: true });
}
