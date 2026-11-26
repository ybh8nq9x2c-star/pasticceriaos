// =============================================================================
// modules/activity/service.ts — lettura del feed `notifications` (RLS per org)
// e «segna come letto». Nessun dato di dominio: solo avvisi.
// =============================================================================

import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { requireOrgId } from '@/modules/identity/service';
import { mapSupabaseError } from '@/lib/errors';
import type { ActivityItem } from './types';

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
