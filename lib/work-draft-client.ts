// =============================================================================
// lib/work-draft-client.ts — chiamate del browser verso /api/work-drafts (ADR 011, P3).
// fetch semplice con timeout: un errore di rete o un server che non risponde è
// un esito «non salvata», mai un'eccezione che arriva all'error boundary.
// =============================================================================

export type SaveWorkDraftResult =
  | { status: 'saved'; savedAt: string; requestKey: string | null }
  /** 081: il DB ha già una versione più recente di questo form, o la bozza è stata scartata dopo. */
  | { status: 'stale' | 'discarded' }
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
  writerId: string;
  seq: number;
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
    if (res.ok && (j.status === 'stale' || j.status === 'discarded')) return { status: j.status };
    return { status: 'error', error: typeof j.error === 'string' ? j.error : 'il server non l\'ha accettata' };
  } catch {
    return { status: 'error', error: 'risposta del server non leggibile' };
  }
}

/** true SOLO se il server ha confermato lo scarto (P3 round 2: prima di nascondere o cancellare copie). */
export async function discardWorkDraftRemote(kind: string, writerId: string, seq: number): Promise<boolean> {
  const q = new URLSearchParams({ kind, writer: writerId, seq: String(seq) });
  const res = await call(`/api/work-drafts?${q.toString()}`, { method: 'DELETE' });
  if (!res || !res.ok) return false;
  try {
    const j = (await res.json()) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}
