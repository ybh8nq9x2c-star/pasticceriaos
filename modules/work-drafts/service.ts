// =============================================================================
// modules/work-drafts/service.ts — ADR 011 (073). Bozze sul server di piano e
// revisione import: il proprietario salva/riprende/scarta la propria; tutta
// l'organizzazione le vede in coda (D3 = B). Viewer escluso (anche nella RPC).
// La bozza non muove mai magazzino né banco.
// =============================================================================

import { AuthError } from '@/lib/errors';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { parseDraftPayload, saveWorkDraftSchema, WORK_DRAFT_KINDS, type WorkDraftKind } from './schemas';
import type { WorkDraft } from './types';
import * as repo from './repository';

export async function getMyWorkDraft(kind: WorkDraftKind): Promise<WorkDraft | null> {
  const session = await requireSession();
  if (!WORK_DRAFT_KINDS.includes(kind)) return null;
  return repo.getOwnDraft(session.organizationId, session.userId, kind);
}

export async function listOrgWorkDrafts(): Promise<WorkDraft[]> {
  const orgId = await requireOrgId();
  return repo.listOrgDrafts(orgId);
}

export async function saveWorkDraft(raw: unknown): Promise<{ updatedAt: string; requestKey: string | null }> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Il tuo ruolo è in sola lettura: la bozza non viene salvata.');
  const input = saveWorkDraftSchema.parse(raw);
  const payload = parseDraftPayload(input.kind, input.payload);
  const r = await repo.saveDraft({
    kind: input.kind,
    payload,
    openRow: input.openRow ?? null,
    requestKey: input.requestKey ?? null,
  });
  return { updatedAt: r.updatedAt, requestKey: r.requestKey };
}

export async function discardWorkDraft(kind: unknown): Promise<void> {
  await requireSession();
  const k = saveWorkDraftSchema.shape.kind.parse(kind);
  await repo.discardDraft(k);
}
