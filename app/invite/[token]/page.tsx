// =============================================================================
// app/invite/[token]/page.tsx — accettazione di un invito (migration 095).
//
// Il link lo consegna il titolare. Chi lo apre:
//   • senza sessione → accede o crea il PROPRIO account con l'email invitata;
//   • con la sessione giusta → vede pasticceria e ruolo e accetta;
//   • con un altro account → non vede nulla dell'invito, solo che non è per lui.
// La pagina non decide niente: anteprima ed esito vengono dal database
// (team_invite_preview / team_invite_accept), legati all'utente della sessione.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '@/components/shared/Logo';
import { AcceptInviteForm } from '@/components/invite/AcceptInviteForm';
import { invitePath, isInviteToken } from '@/lib/invite-link';
import { createClient } from '@/lib/supabase/server';
import { dismissInviteAction } from '@/modules/identity/team-actions';
import { INVITE_MESSAGES, previewInvite, type InvitePreview } from '@/modules/identity/team';
import { signOutAction } from '@/modules/identity/actions';

export const metadata: Metadata = { title: 'Invito', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export const dynamic = 'force-dynamic';

const ROLE_LABELS: Record<string, string> = { baker: 'Responsabile laboratorio', viewer: 'Operatore (sola lettura)' };
const ROLE_NOTES: Record<string, string> = {
  baker: 'Potrai consultare i dati della pasticceria e registrare le operazioni di ogni giorno, dal sito e dal tuo canale.',
  viewer: 'Potrai consultare i dati della pasticceria. Non potrai registrare né modificare nulla.',
};
const buttonClass = 'inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors';

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center"><Logo size={30} className="justify-center" /></div>
        <div className="bg-surface-2 rounded-xl border border-border p-8 space-y-4" data-testid="invite-page">{children}</div>
      </div>
    </div>
  );
}

export default async function InvitePage(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params;
  if (!isInviteToken(token)) {
    return (
      <Shell>
        <h1 className="text-lg font-bold text-ink">Invito non valido</h1>
        <p className="text-sm text-ink-muted" data-testid="invite-status">{INVITE_MESSAGES.unknown}</p>
      </Shell>
    );
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const next = encodeURIComponent(invitePath(token));

  if (!user) {
    return (
      <Shell>
        <h1 className="text-lg font-bold text-ink">Hai ricevuto un invito su BakeryOs</h1>
        <p className="text-sm text-ink-muted" data-testid="invite-status">
          Per accettarlo entra con il <strong>tuo</strong> account, usando l&apos;indirizzo email a cui è stato mandato l&apos;invito.
          La password la scegli tu: chi ti ha invitato non la conosce e non può entrare al tuo posto.
        </p>
        <div className="flex flex-col gap-2">
          <Link href={`/login?next=${next}`} className={`${buttonClass} bg-primary text-primary-fg hover:opacity-90`} data-testid="invite-login">
            Ho già un account: accedo
          </Link>
          <Link href={`/signup?next=${next}`} className={`${buttonClass} border border-border text-ink hover:bg-bg`} data-testid="invite-signup">
            Creo il mio account
          </Link>
        </div>
      </Shell>
    );
  }

  let preview: InvitePreview;
  try {
    preview = await previewInvite(token);
  } catch {
    return (
      <Shell>
        <h1 className="text-lg font-bold text-ink">Invito non disponibile</h1>
        <p className="text-sm text-ink-muted" data-testid="invite-status">Non riesco a leggere l&apos;invito in questo momento. Riprova fra poco.</p>
      </Shell>
    );
  }

  if (preview.status === 'valid') {
    const role = preview.role ?? 'viewer';
    return (
      <Shell>
        <h1 className="text-lg font-bold text-ink [overflow-wrap:anywhere]">Entra in {preview.organizationName}</h1>
        <p className="text-sm text-ink" data-testid="invite-status">
          Sei stato invitato come <strong>{ROLE_LABELS[role] ?? role}</strong>, con l&apos;account <strong>{user.email}</strong>.
        </p>
        <p className="text-sm text-ink-muted">{ROLE_NOTES[role]}</p>
        <p className="text-xs text-ink-muted">Il titolare può cambiare il tuo ruolo o togliere l&apos;accesso in qualsiasi momento.</p>
        <AcceptInviteForm token={token} />
      </Shell>
    );
  }

  const done = preview.status === 'already_accepted' || preview.status === 'already_member';
  return (
    <Shell>
      <h1 className="text-lg font-bold text-ink">{done ? 'Sei già dentro' : 'Invito non utilizzabile'}</h1>
      <p className="text-sm text-ink-muted" data-testid="invite-status" data-status={preview.status}>{INVITE_MESSAGES[preview.status]}</p>
      <p className="text-xs text-ink-muted">Sei entrato come {user.email}.</p>
      <div className="flex flex-col gap-2">
        {done && <Link href="/dashboard" className={`${buttonClass} bg-primary text-primary-fg hover:opacity-90`}>Vai alla pasticceria</Link>}
        {preview.status === 'wrong_account' && (
          <form action={signOutAction}>
            <button type="submit" className={`${buttonClass} w-full bg-primary text-primary-fg hover:opacity-90`} data-testid="invite-signout">Esci e accedi con un altro account</button>
          </form>
        )}
        {!done && (
          <form action={dismissInviteAction}>
            <button type="submit" className={`${buttonClass} w-full border border-border text-ink hover:bg-bg`}>Chiudi</button>
          </form>
        )}
      </div>
    </Shell>
  );
}
