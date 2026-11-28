// =============================================================================
// app/portal/[token]/layout.tsx
// Shell del portale fornitore: nessuna auth Supabase, il token È l'accesso.
// Mobile-first: il fornitore lo usa quasi sempre dal telefono.
// =============================================================================

import { resolvePortalAccess } from '@/modules/portal/service';
import { PortalAccessProblemView } from '@/components/portal/PortalAccessProblem';
import { Logo } from '@/components/shared/Logo';
import { Badge } from '@/components/ui/Badge';

export const dynamic = 'force-dynamic';

export default async function PortalLayout(
  props: {
    children: React.ReactNode;
    params: Promise<{ token: string }>;
  }
) {
  const params = await props.params;

  const {
    children
  } = props;

  // V7 UX-25: scaduto / revocato / non valido / disservizio sono esiti diversi
  // (prima: qualsiasi errore → /portal/expired, anche un database giù).
  const access = await resolvePortalAccess(params.token);
  if (access.kind !== 'ok') {
    return (
      <PortalAccessProblemView
        problem={access.kind}
        bakery={access.bakery}
        retryHref={`/portal/${encodeURIComponent(params.token)}/orders`}
      />
    );
  }
  const ctx = access.ctx;

  return (
    <div className="min-h-screen bg-bg flex flex-col">
      <header className="sticky top-0 z-40 bg-surface border-b border-border px-4 py-3 safe-area-pt">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <div className="min-w-0">
            <Logo size={20} />
            <p className="text-xs text-ink-muted truncate mt-0.5">
              Ordini da {ctx.organizationName}
            </p>
          </div>
          <Badge variant="primary">Portale fornitore</Badge>
        </div>
      </header>
      <main className="w-full max-w-2xl mx-auto px-4 py-5 pb-16 flex-1">
        {children}
      </main>
      <footer className="py-4 text-center text-xs text-ink-muted">
        Powered by BakeryOs
      </footer>
    </div>
  );
}
