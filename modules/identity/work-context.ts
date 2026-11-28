// =============================================================================
// modules/identity/work-context.ts — lettura server della vista iniziale (V7).
// Preferenza, non permesso: vedi lib/work-context.ts.
// =============================================================================

import 'server-only';
import { cookies } from 'next/headers';
import { WORK_CONTEXT_COOKIE, resolveWorkContext, type WorkContext } from '@/lib/work-context';
import type { UserSession } from './types';

export async function getWorkContext(session: UserSession): Promise<{ context: WorkContext; chosen: boolean }> {
  let raw: string | undefined;
  try {
    raw = (await cookies()).get(WORK_CONTEXT_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  return resolveWorkContext(raw, session.organizationId, session.role);
}
