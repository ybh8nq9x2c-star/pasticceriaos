'use client';

// =============================================================================
// <DraftResumeBanner> / <DraftSavedNote> — V5: punto di ripresa di una bozza
// salvata su QUESTO dispositivo (lib/device-draft.ts). Dice cosa è salvato,
// quando e quale riga era aperta; «Riparti dalla bozza» o «Scarta» (con
// conferma sul posto: scartare non si annulla).
// =============================================================================

import { useState } from 'react';
import { History } from 'lucide-react';
import { whenLabel } from '@/lib/passage-receipt';
import { WORK_DRAFT_UNAVAILABLE } from './useWorkDraft';

export function DraftResumeBanner({
  savedAt,
  summary,
  openRow,
  onResume,
  onDiscard,
  discardFailed: discardFailedOutside = false,
  where = 'device',
  origin = 'mine',
  locksForm = false,
}: {
  /**
   * Residuo 1: il form sotto resta bloccato finché questa scelta non è fatta (e confermata dal server, per lo
   * scarto). Lo si dice, così non si cerca di scrivere in un campo che non risponde.
   */
  locksForm?: boolean;
  /**
   * P3 (Chiusura P0): `legacy` = bozza salvata con la chiave V5, senza utente. Su un dispositivo
   * condiviso potrebbe essere di un'altra persona: lo si dice prima di riprenderla.
   */
  origin?: 'mine' | 'legacy';
  /** ADR 011: piano e import sono sul server (li vede tutta l'org, li riprende solo chi li ha aperti). */
  where?: 'device' | 'server';
  savedAt: string;
  /** Cosa contiene la bozza («3 righe · Cornetto, Bombolone…»). */
  summary: string;
  openRow: string | null;
  onResume: () => void;
  /**
   * P3 round 2: una bozza sul server si nasconde solo quando lo scarto è confermato.
   * `false` = non confermato: il banner resta, con la bozza ancora proponibile.
   */
  onDiscard: () => void | Promise<boolean>;
  /** P3 round 3: scarto non confermato partito da un altro gesto (es. nuova analisi dell'import). */
  discardFailed?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardFailed, setDiscardFailed] = useState(false);
  async function confirmDiscard() {
    setDiscardFailed(false);
    setDiscarding(true);
    const r = await onDiscard();
    setDiscarding(false);
    if (r === false) {
      setDiscardFailed(true);
      setConfirming(false);
    }
  }
  return (
    <div role="status" data-testid="draft-resume" className="rounded-xl border border-primary-soft bg-primary-light px-4 py-3 text-sm text-ink space-y-2">
      <p className="flex items-start gap-2 font-semibold">
        <History size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
        <span>
          {origin === 'legacy'
            ? 'Bozza trovata su questo dispositivo · salvata'
            : where === 'server' ? 'Tua bozza salvata' : 'Bozza su questo dispositivo · salvata'}{' '}
          {whenLabel(savedAt, new Date())}
        </span>
      </p>
      {origin === 'legacy' && (
        <p className="pl-6 text-xs font-semibold text-warning-strong" data-testid="draft-origin-legacy">
          Salvata prima che le bozze fossero legate a chi le scrive: su un dispositivo condiviso potrebbe essere di
          un&apos;altra persona. Controllala prima di riprenderla; se la riprendi diventa tua.
        </p>
      )}
      <p className="pl-6 text-xs text-ink-muted">
        {summary}
        {openRow ? ` · eri su: ${openRow}` : ''}.{' '}
        {where === 'server'
          ? 'Non è ancora registrata: la riprendi da qualsiasi dispositivo; i colleghi la vedono in «Da riprendere» ma non possono modificarla.'
          : 'Non è ancora registrata: la vede solo questo browser.'}
      </p>
      {locksForm && (
        <p className="pl-6 text-xs font-semibold text-ink" data-testid="draft-choice-first">
          Prima di scrivere, scegli: «Riparti dalla bozza» continua il lavoro salvato; «Scarta» la elimina e parti
          da capo. Finché non scegli, la pagina sotto non si modifica, così non scrivi niente che andrebbe perso.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 pl-6">
        {!confirming ? (
          <>
            <button
              type="button"
              onClick={() => onResume()}
              className="min-h-[44px] rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover"
            >
              Riparti dalla bozza
            </button>
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="min-h-[44px] px-2 text-sm font-semibold text-ink-muted hover:text-danger"
            >
              Scarta
            </button>
          </>
        ) : (
          <>
            <span className="text-xs text-ink">Scartare la bozza? Non si recupera.</span>
            <button
              type="button"
              onClick={() => void confirmDiscard()}
              disabled={discarding}
              className="min-h-[44px] rounded-lg border border-danger-soft px-3 text-sm font-semibold text-danger hover:bg-danger-light disabled:opacity-60"
            >
              {discarding ? 'Scarto in corso…' : 'Sì, scarta'}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={discarding} className="min-h-[44px] px-2 text-sm text-ink-muted">
              No, tienila
            </button>
          </>
        )}
      </div>
      {(discardFailed || discardFailedOutside) && (
        <p className="pl-6 text-xs font-semibold text-danger" data-testid="draft-discard-failed">
          Scarto non riuscito: il server non l&apos;ha confermato e la bozza è ancora salvata. Riprova tra poco.
        </p>
      )}
    </div>
  );
}

/** Riga di stato sotto il form: dove vive la bozza e quando è stata salvata. */
export function DraftSavedNote({
  savedAt,
  available,
  where = 'device',
  error,
  saving = false,
}: {
  savedAt: string | null;
  available: boolean;
  where?: 'device' | 'server';
  error?: string | null;
  /** P3: salvataggio sul server in corso (la copia del dispositivo resta finché non arriva l'esito). */
  saving?: boolean;
}) {
  if (where === 'server' && saving && available) {
    return (
      <p className="text-xs text-ink-muted" role="status" data-testid="draft-saved-note" data-state="saving">
        Salvataggio della bozza in corso… la copia su questo dispositivo resta finché il server non conferma.
      </p>
    );
  }
  if (where === 'server' && !available && error === WORK_DRAFT_UNAVAILABLE) {
    // Residuo 1: dopo «Continua senza bozza» si scrive senza salvataggio; lo si dice finché la pagina resta aperta.
    return (
      <p className="text-sm text-warning-strong" role="status" data-testid="draft-saved-note" data-state="error">
        Bozza non salvata: quella sul server non si è potuta leggere e, per non sovrascriverla, quello che scrivi qui
        non viene salvato. Registra prima di chiudere o ricaricare la pagina.
      </p>
    );
  }
  if (where === 'server' && !available) {
    return (
      <p className="text-xs text-warning-strong" role="status" data-testid="draft-saved-note" data-state="error">
        Bozza non salvata{error ? `: ${error}` : ''}. Il form resta com&apos;è: riprova a modificarlo o registra.
      </p>
    );
  }
  if (!available) {
    return (
      <p className="text-xs text-warning-strong" role="status">
        Questo browser non permette di salvare la bozza: se esci, il lavoro non registrato si perde.
      </p>
    );
  }
  if (!savedAt) return null;
  return (
    <p className="text-xs text-ink-muted" role="status" data-testid="draft-saved-note">
      {where === 'server' ? 'Bozza salvata' : 'Bozza salvata su questo dispositivo'} · {whenLabel(savedAt, new Date())}
    </p>
  );
}

/**
 * Residuo 1: la bozza salvata non si è potuta leggere. Il form resta bloccato finché non si sceglie: riprovare
 * (si ricarica la pagina e la lettura si ripete) o continuare senza bozza, sapendo che quello che si scrive
 * non viene salvato come bozza (salvarlo potrebbe sostituire quella che non si è letta).
 */
export function DraftUnavailableGate({ onContinue }: { onContinue: () => void }) {
  return (
    <div role="alert" data-testid="draft-unavailable" className="space-y-2 rounded-xl border border-warning-soft bg-warning-light px-4 py-3 text-sm text-ink">
      <p className="font-semibold text-warning-strong">La bozza salvata non si è potuta leggere.</p>
      <p className="text-xs">
        Se ne avevi una, è ancora sul server e non viene toccata. Riprova tra poco per ritrovarla. Se continui senza,
        quello che scrivi in questa pagina non viene salvato come bozza: registra prima di uscire.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="min-h-[44px] rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover"
        >
          Riprova a leggere la bozza
        </button>
        <button type="button" onClick={onContinue} className="min-h-[44px] px-2 text-sm font-semibold text-ink-muted hover:text-ink">
          Continua senza bozza
        </button>
      </div>
    </div>
  );
}
