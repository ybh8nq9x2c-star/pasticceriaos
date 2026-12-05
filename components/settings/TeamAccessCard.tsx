'use client';

// =============================================================================
// <TeamAccessCard> — «Persone e accessi» (/settings, solo titolare).
// Inviti, ruoli, rimozioni e chiusura dei collegamenti delle persone della
// PROPRIA pasticceria. Il titolare non entra mai al posto di un altro: non vede
// password né codici, non collega numeri altrui, può solo chiudere un
// collegamento. Regole e controlli stanno nelle RPC team_* (095).
// =============================================================================

import { useActionState, useState } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import {
  inviteMemberAction, removeMemberAction, revokeInviteAction, revokeMemberLinkAction, setMemberRoleAction, type InviteActionState,
} from '@/modules/identity/team-actions';
import type { TeamOverview } from '@/modules/identity/team';

const ROLE_LABELS: Record<string, string> = { owner: 'Titolare', baker: 'Responsabile laboratorio', viewer: 'Operatore (sola lettura)' };
const CHANNEL_LABELS: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram di prova' };
const fieldClass = 'min-h-[44px] rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus';
const buttonClass = 'inline-flex min-h-[44px] items-center justify-center rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:opacity-60';
const quiet = `${buttonClass} border border-border bg-surface-2 text-ink hover:bg-surface-offset`;

const formatDay = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
const formatMoment = (iso: string) => new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' });

function Feedback({ states }: { states: ActionState[] }) {
  return (
    <>
      {states.map((state, i) => state.status === 'error'
        ? <p key={i} role="alert" className="text-sm text-danger" data-testid="team-error">{state.error}</p>
        : state.status === 'success' && state.message
          ? <p key={i} role="status" className="text-sm text-ink-muted" data-testid="team-notice">{state.message}</p>
          : null)}
    </>
  );
}

export function TeamAccessCard({ overview }: { overview: TeamOverview }) {
  const [invited, inviteAction, inviting] = useActionState<InviteActionState, FormData>(inviteMemberAction, IDLE_STATE);
  const [inviteRevoked, revokeInviteFormAction, revokingInvite] = useActionState(revokeInviteAction, IDLE_STATE);
  const [roleSet, setRoleAction, settingRole] = useActionState(setMemberRoleAction, IDLE_STATE);
  const [removed, removeAction, removing] = useActionState(removeMemberAction, IDLE_STATE);
  const [linkRevoked, revokeLinkAction, revokingLink] = useActionState(revokeMemberLinkAction, IDLE_STATE);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const invite = invited.status === 'success' ? invited.invite : undefined;
  const inviteUrl = invite && typeof window !== 'undefined' ? `${window.location.origin}${invite.path}` : invite?.path;

  async function copy() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="px-6 py-5 space-y-6" data-testid="team-card">
      <div className="space-y-2">
        <p className="text-sm text-ink-muted">
          Ogni persona entra con il <strong className="text-ink">proprio account</strong> e collega il <strong className="text-ink">proprio canale</strong>:
          le operazioni restano registrate a suo nome. Qui decidi chi fa parte della pasticceria e con quale ruolo.
        </p>
        <ul className="text-xs text-ink-muted space-y-1">
          <li><strong className="text-ink">Titolare</strong> — tutto, comprese persone, ruoli e dati fiscali.</li>
          <li><strong className="text-ink">Responsabile laboratorio</strong> — consulta i dati e registra le operazioni di ogni giorno. Non gestisce persone né dati fiscali.</li>
          <li><strong className="text-ink">Operatore (sola lettura)</strong> — consulta i dati. Non registra e non modifica nulla.</li>
        </ul>
      </div>

      {/* ── Persone ──────────────────────────────────────────────────────── */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-ink">Persone</h3>
        <ul className="divide-y divide-divider border border-border rounded-xl" data-testid="team-members">
          {overview.members.map((member) => (
            <li key={member.userId} className="p-4 space-y-3" data-testid="team-member" data-email={member.email}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-ink break-all">{member.email}{member.isSelf ? ' (tu)' : ''}</p>
                  <p className="text-xs text-ink-muted" data-testid="team-member-role">{ROLE_LABELS[member.role] ?? member.role} · dal {formatDay(member.joinedAt)}</p>
                </div>
                {!member.isSelf && (
                  <div className="flex flex-wrap items-center gap-2">
                    <form action={setRoleAction} className="flex items-center gap-2">
                      <input type="hidden" name="userId" value={member.userId} />
                      <label className="sr-only" htmlFor={`role-${member.userId}`}>Ruolo di {member.email}</label>
                      <select id={`role-${member.userId}`} name="role" defaultValue={member.role} className={fieldClass}>
                        <option value="owner">Titolare</option>
                        <option value="baker">Responsabile laboratorio</option>
                        <option value="viewer">Operatore (sola lettura)</option>
                      </select>
                      <button type="submit" disabled={settingRole} className={quiet}>Cambia ruolo</button>
                    </form>
                    {confirmRemove === member.userId ? (
                      <form action={removeAction} className="flex items-center gap-2">
                        <input type="hidden" name="userId" value={member.userId} />
                        <button type="submit" disabled={removing} className={`${buttonClass} bg-danger text-danger-fg hover:opacity-90`} data-testid="team-remove-confirm">
                          {removing ? 'Rimuovo…' : 'Conferma rimozione'}
                        </button>
                        <button type="button" className={quiet} onClick={() => setConfirmRemove(null)}>Annulla</button>
                      </form>
                    ) : (
                      <button type="button" className={quiet} onClick={() => setConfirmRemove(member.userId)}>Rimuovi</button>
                    )}
                  </div>
                )}
              </div>
              {member.isSelf && (
                <p className="text-xs text-ink-muted">Il tuo ruolo e la tua appartenenza li può cambiare solo un altro titolare: la pasticceria non resta mai senza.</p>
              )}
              {confirmRemove === member.userId && (
                <p className="text-xs text-ink-muted">
                  La persona perde subito l&apos;accesso dal sito e dal canale; i suoi collegamenti si chiudono. Ciò che ha già registrato resta
                  a suo nome, e i messaggi che ha già ricevuto non si possono ritirare.
                </p>
              )}
              {member.links.length === 0 ? (
                <p className="text-xs text-ink-muted" data-testid="team-member-nolink">Nessun canale collegato.</p>
              ) : (
                <ul className="space-y-2">
                  {member.links.map((link) => (
                    <li key={link.id} className="flex flex-wrap items-center justify-between gap-2" data-testid="team-member-link" data-channel={link.channel}>
                      <p className="text-xs text-ink">
                        <span className="px-2 py-0.5 rounded-full bg-success-light text-success-strong font-semibold mr-2">{CHANNEL_LABELS[link.channel] ?? link.channel}</span>
                        {link.displayHint ?? 'collegato'}
                        {link.verifiedAt ? ` · dal ${formatMoment(link.verifiedAt)}` : ''}
                      </p>
                      <form action={revokeLinkAction}>
                        <input type="hidden" name="linkId" value={link.id} />
                        <button type="submit" disabled={revokingLink} className={quiet}>Scollega</button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-ink-muted">
          «Scollega» chiude il collegamento: non ne apre uno nuovo. Per ricollegarsi la persona genera un codice dal proprio account.
        </p>
        <Feedback states={[roleSet, removed, linkRevoked]} />
      </div>

      {/* ── Inviti ───────────────────────────────────────────────────────── */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-ink">Inviti in attesa</h3>
        {overview.invites.length === 0 ? (
          <p className="text-sm text-ink-muted" data-testid="team-invites-empty">Nessun invito in attesa.</p>
        ) : (
          <ul className="divide-y divide-divider border border-border rounded-xl" data-testid="team-invites">
            {overview.invites.map((item) => (
              <li key={item.id} className="p-4 flex flex-wrap items-center justify-between gap-2" data-testid="team-invite" data-email={item.email}>
                <div>
                  <p className="text-sm font-medium text-ink break-all">{item.email}</p>
                  <p className="text-xs text-ink-muted">
                    {ROLE_LABELS[item.role] ?? item.role} · {item.status === 'expired' ? 'scaduto' : 'vale fino al'} {formatDay(item.expiresAt)}
                  </p>
                </div>
                <form action={revokeInviteFormAction}>
                  <input type="hidden" name="inviteId" value={item.id} />
                  <button type="submit" disabled={revokingInvite} className={quiet}>Annulla invito</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <Feedback states={[inviteRevoked]} />
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-bold text-ink">Invita una persona</h3>
        <form action={inviteAction} className="flex flex-wrap items-end gap-3" data-testid="team-invite-form">
          <div className="flex-1 min-w-[14rem]">
            <label htmlFor="team-invite-email" className="block text-xs font-medium text-ink mb-1">Email della persona</label>
            <input id="team-invite-email" name="email" type="email" required autoComplete="off" placeholder="nome@esempio.it" className={`${fieldClass} w-full`} />
          </div>
          <div>
            <label htmlFor="team-invite-role" className="block text-xs font-medium text-ink mb-1">Ruolo</label>
            <select id="team-invite-role" name="role" defaultValue="baker" className={fieldClass}>
              <option value="baker">Responsabile laboratorio</option>
              <option value="viewer">Operatore (sola lettura)</option>
            </select>
          </div>
          <button type="submit" disabled={inviting} className={`${buttonClass} bg-primary text-primary-fg hover:opacity-90`}>
            {inviting ? 'Creo…' : 'Crea invito'}
          </button>
        </form>
        {invited.status === 'error' && <p role="alert" className="text-sm text-danger" data-testid="team-error">{invited.error}</p>}
        {invite && (
          <div className="rounded-xl border border-border bg-bg p-4 space-y-2" data-testid="team-invite-created">
            <p className="text-sm text-ink">
              Invito per <strong>{invite.email}</strong> come {ROLE_LABELS[invite.role]}. <strong>Dai tu questo link alla persona</strong> (messaggio,
              email, a voce): BakeryOs non lo spedisce.
            </p>
            <p className="font-mono text-xs text-ink break-all select-all" data-testid="team-invite-link">{inviteUrl}</p>
            <div className="flex items-center gap-3">
              <button type="button" onClick={copy} className={quiet}>{copied ? 'Copiato' : 'Copia il link'}</button>
            </div>
            <p className="text-xs text-ink-muted">
              Vale fino al {formatDay(invite.expiresAt)}, una volta sola, e solo per chi accede con l&apos;account {invite.email} (email confermata).
              Non lo rivedrai: se lo perdi, crea un nuovo invito per la stessa email e il precedente smette di valere.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
