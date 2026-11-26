// =============================================================================
// modules/activity/service.ts — lettura del feed `notifications` (RLS per org)
// e «segna come letto». Nessun dato di dominio: solo avvisi.
// =============================================================================

import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { requireOrgId } from '@/modules/identity/service';
import { mapSupabaseError } from '@/lib/errors';
import type { ActivityItem, NightlyCheck } from './types';

export async function listActivity(limit = 50): Promise<ActivityItem[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('notifications')
    .select('id, type, title, message, href, read, created_at')
    .eq('organization_id', orgId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id,
    kind: r.type,
    title: r.title,
    message: r.message,
    href: r.href,
    read: r.read,
    createdAt: r.created_at,
  }));
}

export async function countUnreadActivity(): Promise<number> {
  const orgId = await requireOrgId();
  const supabase = await createClient();
  const { count, error } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', orgId)
    .eq('read', false);
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

export async function markAllActivityRead(): Promise<void> {
  const orgId = await requireOrgId();
  const supabase = await createClient();
  const { error } = await supabase
    .from('notifications')
    .update({ read: true })
    .eq('organization_id', orgId)
    .eq('read', false);
  if (error) throw mapSupabaseError(error);
}

/** ADR 005 — RPC last_reconciliation_check (065). null = mai eseguito. */
export async function getLastNightlyCheck(): Promise<NightlyCheck | null> {
  await requireOrgId();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('last_reconciliation_check' as never);
  if (error) throw mapSupabaseError(error);
  const row = (Array.isArray(data) ? data[0] : data) as { ran_at: string; org_anomalies: number } | null | undefined;
  return row ? { ranAt: row.ran_at, orgAnomalies: Number(row.org_anomalies) } : null;
}
