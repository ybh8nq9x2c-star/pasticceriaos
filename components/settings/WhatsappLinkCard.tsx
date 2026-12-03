'use client';

// =============================================================================
// <WhatsappLinkCard> — collegamento del numero WhatsApp del titolare (/settings).
// Il collegamento parte da qui, con la sessione BakeryOs: il codice a 8 cifre si
// scrive poi nella chat. Da WhatsApp non ci si può collegare né scollegare.
// =============================================================================

import { useActionState } from 'react';
import { IDLE_STATE } from '@/lib/utils';
import { revokeWhatsappLinkAction, startWhatsappLinkAction, type LinkActionState } from '@/modules/whatsapp/actions';
import type { LinkStatus } from '@/modules/whatsapp/link';

const buttonClass =
  'inline-flex items-center justify-center rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-60';

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' });
}

export function WhatsappLinkCard({ initial, canManage, configured, businessNumber }: {
  initial: LinkStatus; canManage: boolean; configured: boolean; businessNumber: string | null;
}) {
  const [started, startAction, starting] = useActionState<LinkActionState, FormData>(startWhatsappLinkAction, IDLE_STATE);
  const [revoked, revokeAction, revoking] = useActionState<LinkActionState, FormData>(revokeWhatsappLinkAction, IDLE_STATE);

  const justRevoked = revoked.status === 'success';
  const active = initial.status === 'active' && !justRevoked;
  const code = started.status === 'success' && !active ? started.code : undefined;

  return (
    <div className="px-6 py-5 space-y-4" data-testid="whatsapp-link-card">
      <p className="text-sm text-ink-muted">
        Dal tuo WhatsApp puoi chiedere dati e registrare le operazioni di ogni giorno: ogni modifica parte solo dopo il tuo tap di
        conferma. Impostazioni e nuovi fornitori si gestiscono soltanto dal sito.
      </p>

      {!configured && (
        <p className="text-sm text-ink-muted" data-testid="whatsapp-not-configured">
          Il canale WhatsApp non è ancora attivo in questo ambiente.
        </p>
      )}

      {!canManage && <p className="text-sm text-ink-muted">Il collegamento del numero non è disponibile per questo profilo.</p>}

      {active && (
        <div className="space-y-3">
          <p className="text-sm text-ink" data-testid="whatsapp-link-active">
            <span className="px-2 py-0.5 rounded-full bg-success-light text-success-strong text-xs font-semibold mr-2">Collegato</span>
            Numero {initial.displayHint ?? 'verificato'}
            {initial.verifiedAt ? ` · dal ${formatDate(initial.verifiedAt)}` : ''}
          </p>
          {canManage && (
            <form action={revokeAction}>
              <button type="submit" disabled={revoking} className={`${buttonClass} border border-border text-ink hover:bg-bg`}>
                {revoking ? 'Scollego…' : 'Scollega il numero'}
              </button>
            </form>
          )}
        </div>
      )}

      {!active && canManage && configured && (
        <div className="space-y-3">
          {code ? (
            <div className="rounded-xl border border-border bg-bg p-4 space-y-2" data-testid="whatsapp-link-code">
              <p className="text-sm text-ink">
                Scrivi questo messaggio{businessNumber ? ` al numero ${businessNumber}` : ' al numero WhatsApp di BakeryOs'}, dal telefono che vuoi collegare:
              </p>
              <p className="font-mono text-lg font-bold text-ink tracking-wider" data-testid="whatsapp-link-code-value">
                COLLEGA {code.slice(0, 4)} {code.slice(4)}
              </p>
              <p className="text-xs text-ink-muted">
                Il codice vale 10 minuti e si usa una volta sola. Non lo rivedrai: se lo perdi, generane un altro.
              </p>
            </div>
          ) : (
            initial.status === 'pending' && !justRevoked && (
              <p className="text-sm text-ink-muted">Hai un codice ancora valido non usato. Se non lo hai più, generane uno nuovo.</p>
            )
          )}
          <form action={startAction}>
            <button type="submit" disabled={starting} className={`${buttonClass} bg-primary text-white hover:opacity-90`}>
              {starting ? 'Genero…' : code || initial.status === 'pending' ? 'Genera un nuovo codice' : 'Collega il mio WhatsApp'}
            </button>
          </form>
        </div>
      )}

      {started.status === 'error' && <p role="alert" className="text-sm text-danger">{started.error}</p>}
      {revoked.status === 'error' && <p role="alert" className="text-sm text-danger">{revoked.error}</p>}
      {justRevoked && <p role="status" className="text-sm text-ink-muted">{revoked.message}</p>}
    </div>
  );
}
