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
// resta quella letta, con il suo orario.
// =============================================================================

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

const EVERY_MS = 8_000;

export function HomeLive({ pulse }: { pulse: string | null }) {
  const router = useRouter();
  // Il riferimento è l'impronta calcolata dal server INSIEME ai dati mostrati: nessuna finestra scoperta.
  // Se il server non l'ha potuta calcolare (null), la prima risposta la fissa senza rileggere.
  const known = useRef(pulse);
  useEffect(() => { known.current = pulse; }, [pulse]);

  useEffect(() => {
    let stopped = false;
    let busy = false;
    async function check() {
      if (stopped || busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const res = await fetch('/api/home/pulse', { cache: 'no-store', headers: { accept: 'application/json' } });
        if (!res.ok) return;
        const body = (await res.json()) as { pulse?: string };
        if (stopped || !body.pulse || body.pulse === known.current) return;
        const first = known.current === null;
        known.current = body.pulse;
        if (!first) router.refresh();
      } catch {
        // rete assente: si riprova al prossimo giro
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
  }, [router]);

  return null;
}
