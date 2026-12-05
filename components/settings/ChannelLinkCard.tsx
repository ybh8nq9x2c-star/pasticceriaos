'use client';

// =============================================================================
// <ChannelLinkCard> — collegamento del PROPRIO canale (/settings).
// Ogni persona, con la sua sessione BakeryOs, genera un codice a 8 cifre e lo
// scrive nella propria chat. Dal canale non ci si collega né scollega, e nessuno
// collega il canale di un altro. Telegram ha due voci: produzione (bot pubblico,
// ADR 017) e banco di prova locale; dove non è attivo lo dice.
// =============================================================================

import { useActionState } from 'react';
import { IDLE_STATE } from '@/lib/utils';
import { revokeChannelLinkAction, startChannelLinkAction, type LinkActionState } from '@/modules/whatsapp/actions';
import type { LinkChannel, LinkStatus } from '@/modules/whatsapp/link';

const buttonClass =
  'inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-60';

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' });
}

const COPY = {
  whatsapp: {
    intro: 'Dal tuo WhatsApp puoi chiedere dati e, se il tuo ruolo lo prevede, registrare le operazioni di ogni giorno: ogni modifica parte solo dopo il tuo tap di conferma. Impostazioni, persone e nuovi fornitori si gestiscono soltanto dal sito.',
    off: 'Il canale WhatsApp non è ancora attivo in questo ambiente.',
    linked: 'Numero',
    unlink: 'Scollega il numero',
    link: 'Collega il mio WhatsApp',
    where: (target: string | null) => `Scrivi questo messaggio${target ? ` al numero ${target}` : ' al numero WhatsApp di BakeryOs'}, dal telefono che vuoi collegare:`,
  },
  telegram: {
    intro: 'Dalla tua chat privata su Telegram puoi chiedere i dati della pasticceria e, se il tuo ruolo lo prevede, registrare le operazioni di ogni giorno: ogni modifica parte solo dopo il tuo tap di conferma. Ognuno collega la propria chat con il proprio account; impostazioni, persone e nuovi fornitori si gestiscono soltanto dal sito.',
    off: 'Telegram non è ancora attivo in questo ambiente.',
    linked: 'Chat',
    unlink: 'Scollega la chat',
    link: 'Collega la mia chat Telegram',
    where: (bot: string | null) => `Apri su Telegram la chat privata con ${bot ? `@${bot}` : 'il bot di BakeryOs'} (non un gruppo) e scrivi questo messaggio:`,
  },
  telegramBench: {
    intro: 'Telegram serve solo a provare in locale lo stesso motore di WhatsApp. Ogni persona collega la propria chat privata con il bot di prova: ruolo e pasticceria restano quelli del suo account.',
    off: 'Telegram di prova non è attivo in questo ambiente.',
    linked: 'Chat',
    unlink: 'Scollega la chat',
    link: 'Collega la mia chat Telegram',
    where: () => 'Scrivi questo messaggio al bot di prova, dalla TUA chat privata su Telegram (non da un gruppo):',
  },
} as const;

export function ChannelLinkCard({ channel = 'whatsapp', initial, configured, businessNumber = null, bench = false, botUsername = null, problem = null }: {
  channel?: LinkChannel; initial: LinkStatus; configured: boolean; businessNumber?: string | null;
  /** Telegram: banco di prova locale invece della produzione. */
  bench?: boolean;
  /** Telegram in produzione: nome pubblico del bot (senza @). */
  botUsername?: string | null;
  /** Perché il canale non è attivo, se c'è da dire di più di «non attivo» (es. configurazione incompleta). */
  problem?: string | null;
}) {
  const [started, startAction, starting] = useActionState<LinkActionState, FormData>(startChannelLinkAction, IDLE_STATE);
  const [revoked, revokeAction, revoking] = useActionState<LinkActionState, FormData>(revokeChannelLinkAction, IDLE_STATE);
  const copy = channel === 'telegram' && bench ? COPY.telegramBench : COPY[channel];
  const bot = channel === 'telegram' && !bench ? botUsername : null;

  const justRevoked = revoked.status === 'success';
  const active = initial.status === 'active' && !justRevoked;
  const code = started.status === 'success' && !active ? started.code : undefined;

  return (
    <div className="px-6 py-5 space-y-4" data-testid={`${channel}-link-card`}>
      <p className="text-sm text-ink-muted">{copy.intro}</p>

      {!configured && <p className="text-sm text-ink-muted" data-testid={`${channel}-not-configured`}>{problem ?? copy.off}</p>}

      {configured && bot && (
        <p className="text-sm text-ink">
          Il bot di BakeryOs è{' '}
          <a href={`https://t.me/${bot}`} target="_blank" rel="noopener noreferrer" className="link font-semibold text-primary" data-testid="telegram-bot-link">@{bot}</a>
          : controlla il nome prima di scrivere.
        </p>
      )}

      {active && (
        <div className="space-y-3">
          <p className="text-sm text-ink" data-testid={`${channel}-link-active`}>
            <span className="px-2 py-0.5 rounded-full bg-success-light text-success-strong text-xs font-semibold mr-2">Collegato</span>
            {copy.linked} {initial.displayHint ?? 'verificato'}
            {initial.verifiedAt ? ` · dal ${formatDate(initial.verifiedAt)}` : ''}
          </p>
          <form action={revokeAction}>
            <input type="hidden" name="channel" value={channel} />
            <button type="submit" disabled={revoking} className={`${buttonClass} border border-border text-ink hover:bg-bg`}>
              {revoking ? 'Scollego…' : copy.unlink}
            </button>
          </form>
        </div>
      )}

      {!active && configured && (
        <div className="space-y-3">
          {code ? (
            <div className="rounded-xl border border-border bg-bg p-4 space-y-2" data-testid={`${channel}-link-code`}>
              <p className="text-sm text-ink">{copy.where(channel === 'telegram' ? bot : businessNumber)}</p>
              <p className="font-mono text-lg font-bold text-ink tracking-wider" data-testid={`${channel}-link-code-value`}>
                COLLEGA {code.slice(0, 4)} {code.slice(4)}
              </p>
              <p className="text-xs text-ink-muted">
                Il codice vale 10 minuti e si usa una volta sola. Non lo rivedrai: se lo perdi, generane un altro. Non darlo ad altri:
                chi lo scrive collega il PROPRIO canale al TUO account.
              </p>
            </div>
          ) : (
            initial.status === 'pending' && !justRevoked && (
              <p className="text-sm text-ink-muted">Hai un codice ancora valido non usato. Se non lo hai più, generane uno nuovo.</p>
            )
          )}
          <form action={startAction}>
            <input type="hidden" name="channel" value={channel} />
            <button type="submit" disabled={starting} className={`${buttonClass} bg-primary text-primary-fg hover:opacity-90`}>
              {starting ? 'Genero…' : code || initial.status === 'pending' ? 'Genera un nuovo codice' : copy.link}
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
