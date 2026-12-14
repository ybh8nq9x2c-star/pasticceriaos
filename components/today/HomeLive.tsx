'use client';

// =============================================================================
// <HomeLive> — la home già aperta si aggiorna da sola.
//
// Il titolare comunica il piano in chat e guarda il sito: non deve ricaricare.
// Ogni pochi secondi, e subito quando la scheda torna visibile o la rete torna,
// si chiede al server l'IMPRONTA della giornata (un hash, nessun dato: piano,
// ricevimenti e ordini aperti, prezzi). Se è cambiata, il router rilegge i
// componenti server in transizione: ciò che è a schermo resta finché il nuovo
// non è pronto, e un campo o un menu aperto non si perde.
// A scheda nascosta non interroga. Un errore di rete non mostra nulla: la home
// resta quella letta, con il suo orario. Sessione o accesso revocati (401 o
// redirect al login per due giri di fila): rilegge, così decide il guard del layout.
// =============================================================================

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { decidePulse, type PulseOutcome } from '@/lib/home-pulse-decision';

const EVERY_MS = 8_000;

export function HomeLive({ pulse, decisions = false }: { pulse: string | null; decisions?: boolean }) {
  const router = useRouter();
  // Il riferimento è l'impronta calcolata dal server PRIMA dei dati mostrati (dashboard/page.tsx):
  // un cambiamento successivo all'impronta non può restare invisibile.
  // Se il server non l'ha potuta calcolare (null), la prima risposta la fissa senza rileggere.
  const known = useRef(pulse);
  useEffect(() => { known.current = pulse; }, [pulse]);

  useEffect(() => {
    let stopped = false;
    let busy = false;
    let denial = { denied: 0, deniedAt: 0 };
    async function check() {
      if (stopped || busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        // `manual`: senza sessione il middleware risponde con un redirect al login; seguirlo
        // restituirebbe una pagina HTML scambiata per un errore di rete.
        const outcome = await fetch(decisions ? '/api/home/pulse?coda=oggi' : '/api/home/pulse', { cache: 'no-store', redirect: 'manual', headers: { accept: 'application/json' } })
          .then(async (res): Promise<PulseOutcome> => {
            if (res.status === 401 || res.type === 'opaqueredirect') return { kind: 'denied' };
            if (!res.ok) return { kind: 'unavailable' };
            const body = (await res.json()) as { pulse?: string };
            return body.pulse ? { kind: 'pulse', pulse: body.pulse } : { kind: 'unavailable' };
          })
          .catch((): PulseOutcome => ({ kind: 'unavailable' })); // rete assente: si riprova al prossimo giro
        if (stopped) return;
        // Decisione pura (lib/home-pulse-decision.ts): impronta nuova → rileggere; rifiuto → solo al
        // secondo segnale di fila (il redirect arriva anche se Auth non risponde); guasto → niente.
        const { state, refresh } = decidePulse({ known: known.current, ...denial }, outcome, Date.now(), EVERY_MS);
        known.current = state.known;
        denial = { denied: state.denied, deniedAt: state.deniedAt };
        if (refresh) router.refresh();
      } finally {
        busy = false;
      }
    }
    const timer = window.setInterval(check, EVERY_MS);
    const wake = () => { void check(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
    };
  }, [router, decisions]);

  return null;
}
