'use client';
// =============================================================================
// components/ui/LinkPending.tsx — riscontro immediato sui collegamenti DENTRO una pagina.
// Il menu e le schede del magazzino mostrano già subito lo scheletro di `(main)/loading.tsx`
// (misurato: +100 ms). I collegamenti verso una sotto-pagina dello stesso layout (chiusura del
// banco, un piano, la sezione del magazzino) invece lasciano la pagina vecchia ferma finché il
// server non risponde: nessun segno che il tocco sia arrivato. Questo componente, messo dentro
// il <Link> (che deve essere `relative`), mostra una barretta finché la navigazione è in corso.
// Legge soltanto lo stato che <Link> tiene già (useOptimistic interno di next/link): nessun nuovo
// confine Suspense, nessuna richiesta, nessun dato. Decorativo (aria-hidden).
// =============================================================================
import { useLinkStatus } from 'next/link';

export function LinkPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-hidden="true"
      data-nav-pending=""
      className="pointer-events-none absolute inset-x-3 bottom-1 h-0.5 rounded-full bg-current opacity-70 animate-pulse motion-reduce:animate-none"
    />
  );
}
