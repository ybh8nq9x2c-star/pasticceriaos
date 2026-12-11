'use client';

// =============================================================================
// app/(auth)/login/LoginForm.tsx
// Form di login (client). `next` arriva come prop dal Server Component padre
// (niente useSearchParams → niente Suspense/prerender issues). Stato di
// caricamento reale via useFormStatus.
// =============================================================================

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { isInvitePath } from '@/lib/invite-link';
import { IDLE_STATE } from '@/lib/utils';
import { signInAction } from '@/modules/identity/actions';
import { BrandLogo } from '@/components/shared/Logo';

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending || undefined}
      className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full py-3 bg-primary hover:bg-primary-hover text-primary-fg rounded-lg font-semibold text-sm transition-all disabled:opacity-60"
    >
      {pending ? 'Accesso in corso…' : 'Accedi'}
    </button>
  );
}

export function LoginForm({ next }: { next: string }) {
  const [state, formAction] = useActionState(signInAction, IDLE_STATE);

  return (
    <div className="space-y-8">
      <div>
        <div className="mb-4 lg:hidden"><BrandLogo height={32} /></div>
        <h1 className="text-xl font-bold text-ink">Accedi al tuo workspace</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Non hai un account?{' '}
          <Link href={isInvitePath(next) ? `/signup?next=${encodeURIComponent(next)}` : '/signup'} className="text-primary font-semibold link">
            Registrati
          </Link>
        </p>
      </div>

      {isInvitePath(next) && (
        <p className="rounded-xl bg-bg border border-border p-3 text-sm text-ink" data-testid="login-invite-note">
          Accedi con <strong>l&apos;indirizzo email a cui è stato mandato l&apos;invito</strong>: dopo l&apos;accesso potrai accettarlo.
        </p>
      )}

      <form action={formAction} className="space-y-4">
        {next && <input type="hidden" name="next" value={next} />}

        {state.status === 'error' && (
          <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}
          </div>
        )}

        <div>
          <label htmlFor="login-email" className="block text-sm font-medium text-ink mb-1.5">Email</label>
          <input
            id="login-email"
            name="email"
            type="email"
            required
            autoComplete="email"
            placeholder="marco@pasticceria.it"
            className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
          />
        </div>

        <div>
          <label htmlFor="login-password" className="block text-sm font-medium text-ink mb-1.5">Password</label>
          <input
            id="login-password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            placeholder="La tua password"
            className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
          />
        </div>

        <SubmitButton />
      </form>
    </div>
  );
}
