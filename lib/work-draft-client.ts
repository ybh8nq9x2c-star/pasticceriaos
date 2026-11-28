// =============================================================================
// lib/work-draft-client.ts — chiamate del browser verso /api/work-drafts (ADR 011, P3).
// fetch semplice con timeout: un errore di rete o un server che non risponde è
// un esito «non salvata», mai un'eccezione che arriva all'error boundary.
// =============================================================================

export type SaveWorkDraftResult =
  | { status: 'saved'; savedAt: string; requestKey: string | null }
  | { status: 'error'; error: string };

export const WORK_DRAFT_TIMEOUT_MS = 10_000;
const OFFLINE = 'connessione assente o troppo lenta, riprova tra poco';

async function call(input: RequestInfo, init: RequestInit): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), WORK_DRAFT_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: ctrl.signal, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function saveWorkDraftRemote(body: {
  kind: string;
  payload: unknown;
  openRow: string | null;
  requestKey: string | null;
}): Promise<SaveWorkDraftResult> {
  const res = await call('/api/work-drafts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res) return { status: 'error', error: OFFLINE };
  try {
    const j = (await res.json()) as Partial<SaveWorkDraftResult> & { savedAt?: string; error?: string };
    if (res.ok && j.status === 'saved' && typeof j.savedAt === 'string') {
      return { status: 'saved', savedAt: j.savedAt, requestKey: (j.requestKey as string | null) ?? null };
    }
    return { status: 'error', error: typeof j.error === 'string' ? j.error : 'il server non l\'ha accettata' };
  } catch {
    return { status: 'error', error: 'risposta del server non leggibile' };
  }
}

export async function discardWorkDraftRemote(kind: string): Promise<boolean> {
  const res = await call(`/api/work-drafts?kind=${encodeURIComponent(kind)}`, { method: 'DELETE' });
  return !!res && res.ok;
}
