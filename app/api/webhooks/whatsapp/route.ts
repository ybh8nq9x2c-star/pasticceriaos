// =============================================================================
// app/api/webhooks/whatsapp/route.ts — WhatsApp Cloud API ufficiale (Meta).
//
// Route server-to-server (lib/server-routes.ts): nessuna sessione, si autentica
// da sola. Prima di QUALSIASI lettura o scrittura:
//   GET  → challenge di sottoscrizione con il verify token;
//   POST → firma X-Hub-Signature-256 sul corpo ORIGINALE (byte ricevuti), poi
//          identità dell'account business e del numero di destinazione.
// Testo e pulsanti si elaborano prima di rispondere (nessuna AI: sono rapidi, e
// se il processo cade Meta riconsegna). Vocali, foto e PDF rispondono subito 200
// e si elaborano dopo: la deduplica sul wamid rende innocua ogni riconsegna.
// =============================================================================
import { diagnosticKind } from '@/modules/whatsapp/errors';
import { after } from 'next/server';
import { handleInbound, type EngineDeps } from '@/modules/whatsapp/engine';
import { createTransport, metaConfigFromEnv, parseWebhook, readBounded, verifyChallenge, verifySignature, type Inbound } from '@/modules/whatsapp/meta';
import { mimoDepsFromEnv } from '@/modules/whatsapp/mimo';
import { claudeDepsFromEnv } from '@/modules/whatsapp/claude';
import { isChannelSessionConfigured } from '@/modules/whatsapp/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const MAX_BODY_BYTES = 256 * 1024;

export async function GET(request: Request) {
  const config = metaConfigFromEnv();
  if (!config) return new Response('non configurato', { status: 503 });
  const challenge = verifyChallenge(new URL(request.url).searchParams, config);
  if (challenge === null) return new Response('forbidden', { status: 403 });
  return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
}

async function run(messages: Inbound[], deps: EngineDeps): Promise<void> {
  for (const message of messages) {
    try {
      await handleInbound(message, deps);
    } catch (error) {
      // Mai il contenuto del messaggio nei log ordinari.
      console.error('[whatsapp] messaggio non elaborato', { kind: message.kind, error: diagnosticKind(error) });
    }
  }
}

export async function POST(request: Request) {
  const config = metaConfigFromEnv();
  if (!config || !isChannelSessionConfigured()) return Response.json({ ok: false }, { status: 503 });

  const raw = await readBounded(request, MAX_BODY_BYTES).catch(() => null);
  if (!raw) return Response.json({ ok: false }, { status: 413 });
  if (!verifySignature(raw, request.headers.get('x-hub-signature-256'), config)) {
    return Response.json({ ok: false }, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }
  const parsed = parseWebhook(body, config);
  if (!parsed.ok) {
    // Firma valida ma evento di un altro account/numero: confermato e ignorato,
    // così Meta non lo riconsegna. Un payload malformato è un errore del chiamante.
    return parsed.reason === 'altro_account'
      ? Response.json({ ok: true, ignored: true })
      : Response.json({ ok: false }, { status: 400 });
  }

  const deps: EngineDeps = { transport: createTransport(config), mimo: mimoDepsFromEnv(), claude: claudeDepsFromEnv(), now: () => new Date() };
  const quick = parsed.messages.filter((m) => m.kind === 'text' || m.kind === 'button' || m.kind === 'other');
  const slow = parsed.messages.filter((m) => !quick.includes(m));
  if (slow.length > 0) after(() => run(slow, deps));
  await run(quick, deps);
  return Response.json({ ok: true });
}
