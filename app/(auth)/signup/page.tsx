// =============================================================================
// app/(auth)/signup/page.tsx
// Server Component: legge `next` e lo passa al form SOLO se porta a un invito
// (/invite/<token>). Chi si registra per accettare un invito non deve finire a
// creare una pasticceria propria.
// =============================================================================

import { isInvitePath } from '@/lib/invite-link';
import { safeNextPath } from '@/lib/safe-next';
import { SignupForm } from './SignupForm';

export default async function SignupPage(props: { searchParams: Promise<{ next?: string }> }) {
  const searchParams = await props.searchParams;
  const next = safeNextPath(searchParams.next, '');
  return <SignupForm next={isInvitePath(next) ? next : ''} />;
}
