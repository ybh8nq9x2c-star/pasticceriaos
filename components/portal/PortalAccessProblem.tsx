// =============================================================================
// <PortalAccessProblemView> — V7 UX-25: il fornitore capisce perché il link non
// apre e cosa fare. Scaduto/revocato ⇒ chi contattare (solo con firma valida) e
// «Chiedi un nuovo link»; non valido ⇒ riaprilo dall'email; disservizio ⇒
// «Riprova» sulla stessa pagina. Nessun dato degli ordini.
// =============================================================================

import { Logo } from '@/components/shared/Logo';
import { PORTAL_PROBLEM_COPY, bakeryContactHref, type PortalAccessProblem } from '@/modules/portal/access';

export function PortalAccessProblemView({
  problem,
  bakery,
  retryHref,
}: {
  problem: PortalAccessProblem;
  bakery: { name: string; email: string | null } | null;
  retryHref?: string;
}) {
  const copy = PORTAL_PROBLEM_COPY[problem];
  const mail = bakery ? bakeryContactHref(bakery.email, problem) : null;
  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div
        className="max-w-sm w-full bg-surface-2 rounded-2xl border border-border p-6 space-y-4"
        data-testid="portal-access-problem"
        data-problem={problem}
        role={problem === 'unavailable' ? 'alert' : undefined}
      >
        <Logo size={20} />
        <div>
          <h1 className="text-xl font-bold text-ink">{copy.title}</h1>
          <p className="text-sm text-ink-muted mt-2">{copy.body}</p>
        </div>
        {bakery && (problem === 'expired' || problem === 'revoked') && (
          <div className="rounded-xl border border-border bg-surface px-4 py-3 text-sm" data-testid="portal-bakery-contact">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Pasticceria</p>
            <p className="font-semibold text-ink">{bakery.name}</p>
            {bakery.email ? (
              <p className="text-ink-muted break-all">{bakery.email}</p>
            ) : (
              <p className="text-ink-muted">Nessuna email registrata: contattala come fai di solito per gli ordini.</p>
            )}
          </div>
        )}
        {problem === 'unavailable' && retryHref ? (
          <a href={retryHref} className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-primary text-base font-bold text-primary-fg hover:bg-primary-hover">
            {copy.action}
          </a>
        ) : mail ? (
          <a href={mail} className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-primary text-base font-bold text-primary-fg hover:bg-primary-hover">
            {copy.action}
          </a>
        ) : (
          <p className="text-sm font-semibold text-ink">{copy.action}.</p>
        )}
      </div>
    </div>
  );
}
