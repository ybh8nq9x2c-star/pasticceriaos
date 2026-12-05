'use client';

// =============================================================================
// app/(auth)/signup/SignupForm.tsx
// Form di registrazione (client). Crea solo l'utente auth: l'organizzazione
// nasce nell'onboarding, oppure arriva da un invito (`next` = /invite/<token>,
// passato dal Server Component padre e conservato fino all'accesso).
// =============================================================================

import { useActionState } from 'react';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { signUpAction } from '@/modules/identity/actions';
import { Logo } from '@/components/shared/Logo';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function SignupForm({ next }: { next: string }) {
  const invited = next !== '';
  const [state, formAction] = useActionState(signUpAction, IDLE_STATE);

  return (
    <div className="space-y-8">
      <div>
        <div className="mb-4 lg:hidden"><Logo size={30} /></div>
        <h1 className="text-xl font-bold text-ink">Crea il tuo account</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Hai già un account?{' '}
          <Link href={invited ? `/login?next=${encodeURIComponent(next)}` : '/login'} className="text-primary font-semibold link">
            Accedi
          </Link>
        </p>
      </div>

      {invited && (
        <p className="rounded-xl bg-bg border border-border p-3 text-sm text-ink" data-testid="signup-invite-note">
          Stai creando l&apos;account per accettare un invito: usa <strong>l&apos;indirizzo email a cui è stato mandato</strong>.
          La password la scegli tu e resta solo tua.
        </p>
      )}

      <form action={formAction} className="space-y-4">
        {invited && <input type="hidden" name="next" value={next} />}
        {state.status === 'error' && (
          <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}
          </div>
        )}

        {state.status === 'success' && (
          <div className="rounded-xl bg-success-light border border-success-soft p-3 text-sm text-success-strong">
            {invited
              ? 'Account creato! Conferma l\'indirizzo dal messaggio che ti abbiamo mandato: poi ritroverai l\'invito da accettare. Se apri la conferma su un altro dispositivo, riapri lì il link di invito.'
              : 'Account creato! Controlla la tua email per confermare, poi accedi.'}
          </div>
        )}

        <div>
          <label htmlFor="signup-email" className="block text-sm font-medium text-ink mb-1.5">Email</label>
          <input
            id="signup-email"
            name="email"
            type="email"
            required
            autoComplete="email"
            placeholder="marco@pasticceria.it"
            className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
          />
        </div>

        <div>
          <label htmlFor="signup-password" className="block text-sm font-medium text-ink mb-1.5">Password</label>
          <input
            id="signup-password"
            name="password"
            type="password"
            required
            autoComplete="new-password"
            minLength={8}
            placeholder="Minimo 8 caratteri"
            className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
          />
        </div>

        <SubmitButton
          pendingLabel="Creazione account…"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full py-3 bg-primary hover:bg-primary-hover text-primary-fg rounded-lg font-semibold text-sm transition-all"
        >
          Crea account
        </SubmitButton>
      </form>

      {!invited && (
        <p className="text-xs text-center text-ink-muted">
          Dopo la registrazione configurerai la tua pasticceria nell&apos;onboarding.
        </p>
      )}
    </div>
  );
}
