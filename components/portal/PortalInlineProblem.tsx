// V7 UX-25: disservizio dentro il portale (link valido, lettura fallita).
import Link from 'next/link';

export function PortalInlineProblem({ retryHref, notFound, backHref }: { retryHref: string; notFound?: boolean; backHref?: string }) {
  return (
    <div className="bg-surface-2 rounded-2xl border border-border p-5 space-y-3" data-testid="portal-inline-problem" data-problem={notFound ? 'not_found' : 'unavailable'} role="alert">
      <p className="font-semibold text-ink">{notFound ? 'Ordine non disponibile' : 'Non riesco a leggere gli ordini adesso'}</p>
      <p className="text-sm text-ink-muted">
        {notFound
          ? 'Questo ordine non è più visibile dal portale (annullato o non tuo). Gli altri ordini restano qui.'
          : 'Non è un problema del tuo link: il servizio non risponde. Riprova tra qualche minuto.'}
      </p>
      {notFound && backHref ? (
        <Link href={backHref} className="flex min-h-[48px] items-center justify-center rounded-xl border border-border text-base font-semibold text-ink">Tutti gli ordini</Link>
      ) : (
        <a href={retryHref} className="flex min-h-[48px] items-center justify-center rounded-xl bg-primary text-base font-bold text-primary-fg">Riprova</a>
      )}
    </div>
  );
}
