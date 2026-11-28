// =============================================================================
// /api/work-drafts — salvataggio e scarto della PROPRIA bozza sul server (ADR 011).
//
// P3 (Chiusura P0): il salvataggio automatico passava da una server action. Con
// la rete interrotta Next fa risalire il «Failed to fetch» di una server action
// fino all'error boundary e la pagina del form veniva sostituita da «Impossibile
// caricare i dati» (lavoro non registrato fuori dallo schermo). Da un fetch
// semplice un errore di rete è solo una promessa rifiutata, e il form lo dice.
//
// Stessi confini della action: sessione obbligatoria, Zod nel service, scrittura
// solo via RPC (proprietario = auth.uid(), viewer escluso anche in SQL).
// In più, perché un route handler non ha il controllo d'origine delle server
// action: solo JSON e solo stessa origine.
// =============================================================================

import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getErrorMessage, AuthError } from '@/lib/errors';
import { discardWorkDraft, saveWorkDraft } from '@/modules/work-drafts/service';

export const dynamic = 'force-dynamic';

function json(status: number, body: unknown) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function guard(req: Request): NextResponse | null {
  if (!sameOrigin(req)) return json(403, { status: 'error', error: 'Richiesta non consentita.' });
  return null;
}

export async function POST(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) {
    return json(415, { status: 'error', error: 'Formato non valido.' });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { status: 'error', error: 'Bozza non valida.' });
  }
  try {
    const r = await saveWorkDraft(body);
    // 081: `stale` / `discarded` non sono errori: il DB ha tenuto la versione più recente.
    if (r.status !== 'saved') return json(200, { status: r.status, savedAt: r.updatedAt });
    return json(200, { status: 'saved', savedAt: r.updatedAt, requestKey: r.requestKey });
  } catch (err) {
    return json(err instanceof AuthError ? 403 : 400, { status: 'error', error: getErrorMessage(err) });
  }
}

export async function DELETE(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const seq = q.get('seq');
  try {
    await discardWorkDraft({ kind: q.get('kind'), writerId: q.get('writer'), seq: seq === null || seq === '' ? Number.NaN : Number(seq) });
    revalidatePath('/dashboard');
    return json(200, { ok: true });
  } catch (err) {
    return json(err instanceof AuthError ? 403 : 400, { ok: false, error: getErrorMessage(err) });
  }
}
