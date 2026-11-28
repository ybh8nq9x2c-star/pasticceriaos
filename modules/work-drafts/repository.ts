// modules/work-drafts/repository.ts — sole query (RLS per org, scadute invisibili per policy).
// P3 (075): payload e request_key li legge solo il proprietario (RPC get_my_work_draft);
// la coda dell'organizzazione chiede solo le colonne che mostra.
import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError } from '@/lib/errors';
import type { Json } from '@/lib/database.types';
import type { WorkDraftKind } from './schemas';
import type { WorkDraft } from './types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toDraft(r: any): WorkDraft {
  return {
    id: r.id,
    kind: r.kind,
    ownerId: r.owner_id,
    payload: r.payload ?? null,
    openRow: r.open_row,
    requestKey: r.request_key ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function getOwnDraft(kind: WorkDraftKind): Promise<WorkDraft | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('get_my_work_draft' as never, { p_kind: kind, p_scope: '' } as never);
  if (error) throw mapSupabaseError(error);
  const rows = (data ?? []) as unknown[];
  return rows.length > 0 ? toDraft(rows[0]) : null;
}

/** Bozze dell'organizzazione per la coda (senza il payload completo). */
export async function listOrgDrafts(orgId: string): Promise<WorkDraft[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('work_drafts')
    .select('id, kind, owner_id, open_row, created_at, updated_at')
    .eq('organization_id', orgId)
    .order('updated_at', { ascending: false })
    .limit(50);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toDraft);
}

export async function saveDraft(p: {
  kind: WorkDraftKind;
  payload: Record<string, unknown>;
  openRow: string | null;
  requestKey: string | null;
  writerId: string;
  seq: number;
}): Promise<SaveDraftOutcome> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('save_work_draft' as never, {
    p_kind: p.kind,
    p_scope: '',
    p_payload: p.payload as unknown as Json,
    p_open_row: p.openRow,
    p_request_key: p.requestKey,
    p_writer_id: p.writerId,
    p_seq: p.seq,
  } as never);
  if (error) throw mapSupabaseError(error);
  const r = (data ?? {}) as { status?: string; id: string | null; updated_at: string | null; request_key: string | null };
  const status = r.status === 'stale' || r.status === 'discarded' ? r.status : 'saved';
  return { status, id: r.id, updatedAt: r.updated_at, requestKey: r.request_key };
}

/** 081: `stale` = una versione più recente dello stesso form è già salvata; `discarded` = scartata dopo questa modifica. */
export interface SaveDraftOutcome {
  status: 'saved' | 'stale' | 'discarded';
  id: string | null;
  updatedAt: string | null;
  requestKey: string | null;
}

export async function discardDraft(kind: WorkDraftKind, writerId: string, seq: number): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc(
    'discard_work_draft' as never,
    { p_kind: kind, p_scope: '', p_writer_id: writerId, p_seq: seq } as never,
  );
  if (error) throw mapSupabaseError(error);
}
