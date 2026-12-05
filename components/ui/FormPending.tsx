'use client';
// =============================================================================
// components/ui/FormPending.tsx — riscontro immediato per i form GET nativi (ricerca del magazzino).
// Il form resta un normale form HTML (funziona senza JavaScript, carica un documento nuovo): qui
// si ascolta solo l'evento `submit` del form che contiene il componente e si mostra la stessa
// barretta di LinkPending finché la pagina nuova non arriva. Nessun dato, nessuna richiesta in più.
// Va messo dentro il pulsante di invio (che deve essere `relative`). Decorativo (aria-hidden).
// =============================================================================
import { useEffect, useRef, useState } from 'react';

export function FormPending() {
  const ref = useRef<HTMLSpanElement>(null);
  const [pending, setPending] = useState(false);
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
