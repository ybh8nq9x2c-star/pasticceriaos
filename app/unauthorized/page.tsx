import Link from 'next/link';

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

// Shown only when a user's account type can't be resolved to a workspace.
// The normal wrong-workspace case redirects straight to the user's own home.
export default async function UnauthorizedPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const from = typeof searchParams.from === 'string' ? searchParams.from : undefined;

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-surface-2 rounded-xl shadow-lg p-10 text-center space-y-6">
        <div className="w-16 h-16 rounded-full bg-danger-light flex items-center justify-center mx-auto">
          <span className="text-3xl">🔒</span>
        </div>
        <div>
          <h1 className="text-2xl font-bold text-ink">Accesso non autorizzato</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Non hai i permessi per accedere a questa sezione
            {from ? ` (${from})` : ''}. Ogni account può usare solo il proprio workspace.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Link href="/" className="min-h-[44px] block w-full py-3 rounded-lg bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover">
            Vai al mio workspace
          </Link>
          <Link href="/login" className="min-h-[44px] block w-full py-3 rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset">
            Accedi con un altro account
          </Link>
        </div>
      </div>
    </div>
  );
}
