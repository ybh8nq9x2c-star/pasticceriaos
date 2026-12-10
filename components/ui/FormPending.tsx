'use client';
// =============================================================================
// components/ui/FormPending.tsx — riscontro immediato per i form GET (ricerca del magazzino).
// Il form funziona anche senza JavaScript (carica un documento nuovo); con `next/form` l'invio è una
// navigazione interna. Qui si ascolta solo l'evento `submit` del form che contiene il componente e si mostra
// la stessa barretta di LinkPending finché la pagina nuova non arriva: un documento nuovo, oppure, nella
// navigazione interna, il cambio di indirizzo (percorso o query). Nessun dato, nessuna richiesta in più.
// Va messo dentro il pulsante di invio (che deve essere `relative`). Decorativo (aria-hidden).
// =============================================================================
import { Suspense, useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

export function FormPending() {
  // useSearchParams chiede un confine Suspense nelle pagine statiche: qui non aggiunge nodi.
  return <Suspense fallback={null}><Pending /></Suspense>;
}

function Pending() {
  const ref = useRef<HTMLSpanElement>(null);
  const [pending, setPending] = useState(false);
  const where = `${usePathname()}?${useSearchParams().toString()}`;
  // Navigazione interna arrivata (anche sulla stessa pagina con un termine nuovo): l'attesa è finita.
  useEffect(() => { setPending(false); }, [where]);
  // Stesso termine inviato di nuovo: l'indirizzo non cambia, quindi l'attesa si chiude da sola.
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPending(false), 8000);
    return () => clearTimeout(timer);
  }, [pending]);
  useEffect(() => {
    const form = ref.current?.closest('form');
    if (!form) return;
    // `submit` arriva solo se il form è valido; `pageshow` copre il ritorno dalla cache del browser.
    const onSubmit = (e: Event) => { if (!e.defaultPrevented) setPending(true); };
    const onShow = () => setPending(false);
    form.addEventListener('submit', onSubmit);
    window.addEventListener('pageshow', onShow);
    return () => { form.removeEventListener('submit', onSubmit); window.removeEventListener('pageshow', onShow); };
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-nav-pending={pending ? '' : undefined}
      className={pending ? 'pointer-events-none absolute inset-x-3 bottom-1 h-0.5 rounded-full bg-current opacity-70 animate-pulse motion-reduce:animate-none' : 'hidden'}
    />
  );
}
