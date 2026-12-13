import 'server-only';
import { requireSession } from '@/modules/identity/service';
import * as repo from './repository';

export async function myWork() {
  const session = await requireSession();
  return repo.memberWork(session.userId, session.organizationId);
}

export async function myPulse() {
  const session = await requireSession();
  return repo.memberPulse(session.userId, session.organizationId);
}
