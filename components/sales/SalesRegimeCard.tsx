'use client';

// =============================================================================
// <SalesRegimeCard> — «da dove nascono le vendite» (ADR 015).
//   manuale → le vendite si inseriscono a mano (Banco, form, agente)
//   POS     → SOLO dagli scontrini della cassa: nessun doppio inserimento
// Lo cambia il titolare, dal sito. Il passaggio al regime POS richiede una cassa
// collegata e verificata: lo controlla il database (P0273), non questo pulsante.
// Il cambio dichiara prima che cosa smette di essere possibile.
// =============================================================================
import { useActionState, useState } from 'react';
import { setSalesRegimeAction } from '@/modules/sales/actions';
import { IDLE_STATE } from '@/lib/utils';

export function SalesRegimeCard({ regime, since, posVerified, isOwner }: { regime: 'manual' | 'pos'; since: string | null; posVerified: boolean; isOwner: boolean }) {
  const [state, action, pending] = useActionState(setSalesRegimeAction, IDLE_STATE);
  const [asking, setAsking] = useState(false);
  const target = regime === 'pos' ? 'manual' : 'pos';
  const sinceText = since ? new Date(since).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' }) : null;

  return (
    <section id="regime" aria-labelledby="sales-regime-title" data-testid="sales-regime-card" data-regime={regime}
      className="scroll-mt-20 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 id="sales-regime-title" className="text-base font-bold text-ink">Regime delle vendite</h2>
      <p className="text-sm text-ink" data-testid="sales-regime-current">
        {regime === 'pos'
          ? <>Attivo: <strong>solo scontrini della cassa</strong>{sinceText ? ` (dal ${sinceText})` : ''}. Nessuna vendita si inserisce a mano, né dal sito né dall’agente.</>
          : <>Attivo: <strong>vendite inserite a mano</strong>. Gli scontrini della cassa, se arrivano, si registrano comunque.</>}
      </p>

      {state.status === 'success' && <p role="status" data-testid="sales-regime-outcome" className="rounded-xl bg-success-light px-3 py-2 text-sm text-success-strong">{state.message}</p>}
      {state.status === 'error' && <p role="alert" data-testid="sales-regime-error" className="rounded-xl bg-danger-light px-3 py-2 text-sm text-danger-hover">{state.error}</p>}

      {!isOwner ? (
        <p className="text-sm text-ink-muted">Il regime lo cambia solo il titolare.</p>
      ) : regime === 'manual' && !posVerified ? (
        <p className="text-sm text-ink-muted" data-testid="sales-regime-not-ready">
          Per passare al regime POS serve una cassa collegata e verificata (un primo scontrino firmato arrivato davvero).
          Finché manca, le vendite restano a mano: nessun percorso viene spento.
        </p>
      ) : !asking ? (
        <button type="button" onClick={() => setAsking(true)} data-testid="sales-regime-change"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg border border-border px-4 text-sm font-semibold text-ink hover:bg-surface-offset">
          {target === 'pos' ? 'Passa al regime POS' : 'Torna al regime manuale'}
        </button>
      ) : (
        <form action={action} className="space-y-3 rounded-xl border border-warning-soft bg-warning-light/40 p-3">
          <input type="hidden" name="regime" value={target} />
          <p className="text-sm text-ink">
            {target === 'pos'
              ? 'Da ora le vendite nasceranno solo dagli scontrini della cassa. Spariscono la vendita rapida al Banco, il form «Registra vendita» e la vendita dettata all’agente; «Consegnato» su una prenotazione non aprirà più una vendita. Le vendite già registrate restano.'
              : 'Le vendite torneranno a inserirsi a mano. Se la cassa continua a mandare scontrini, la stessa vendita inserita anche a mano conterebbe due volte: fallo solo se la cassa non è più collegata.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending} data-testid="sales-regime-confirm"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60">
              {pending ? 'Un momento…' : target === 'pos' ? 'Conferma: solo scontrini della cassa' : 'Conferma: vendite a mano'}
            </button>
            <button type="button" onClick={() => setAsking(false)} disabled={pending}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg border border-border px-4 text-sm font-semibold text-ink hover:bg-surface-offset">
              Annulla
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
