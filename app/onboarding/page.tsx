// =============================================================================
// app/onboarding/page.tsx
// Server Component: se su questo dispositivo è stato aperto un link di invito
// (cookie posato dal middleware, lib/invite-link.ts) lo ripropone PRIMA del
// form: chi è stato invitato in una pasticceria non deve crearne una propria
// (un account appartiene a una sola organizzazione).
// =============================================================================

import { cookies } from 'next/headers';
import { INVITE_COOKIE, invitePath, isInviteToken } from '@/lib/invite-link';
import { OnboardingForm } from './OnboardingForm';

export default async function OnboardingPage() {
  const token = (await cookies()).get(INVITE_COOKIE)?.value;
  return <OnboardingForm pendingInvitePath={isInviteToken(token) ? invitePath(token) : null} />;
}
