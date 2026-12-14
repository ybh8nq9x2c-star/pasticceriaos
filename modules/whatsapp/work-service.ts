import 'server-only';
import { cache } from 'react';
import { requireSession } from '@/modules/identity/service';
import { WRITERS } from './contract';
import { proposalSummary } from './proposal-summary';
import * as repo from './repository';

// Solo per la durata del render corrente. L'identità viene dalla sessione, mai dalla pagina.
const openWork = cache((userId: string, orgId: string) => repo.memberOpenWork(userId, orgId));

export async function myOpenWork() {
  const { userId, organizationId, role } = await requireSession();
  const active = await openWork(userId, organizationId);
  return {
    active: active.length,
    questions: repo.memberQuestions(active),
    ...proposalSummary(active, WRITERS.includes(role)),
  };
}

export async function myReceipts() {
  const session = await requireSession();
  return repo.memberReceipts(session.userId, session.organizationId);
}

export async function myWork() {
  const session = await requireSession();
  return repo.memberWork(session.userId, session.organizationId);
}

export async function myPulse(reuseOpenWork = false) {
  const session = await requireSession();
  if (reuseOpenWork) return repo.workVersion(await openWork(session.userId, session.organizationId));
  return repo.memberPulse(session.userId, session.organizationId);
}
