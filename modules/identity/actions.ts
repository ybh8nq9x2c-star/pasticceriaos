// =============================================================================
// modules/identity/actions.ts
// Server Actions per auth e onboarding.
// Thin: validazione Zod → service → redirect/ActionState.
// =============================================================================

'use server';

import { redirect } from 'next/navigation';
import { safeNextPath } from '@/lib/safe-next';
import { isInvitePath } from '@/lib/invite-link';
import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';
import type { VerifyVatResult } from './service';
import type { FiscalProfile } from './types';
import type { VatRegime } from './fiscal-regime';
import { z } from 'zod';
import { cookies } from 'next/headers';
import {
  WORK_CONTEXTS,
  WORK_CONTEXT_COOKIE,
  WORK_CONTEXT_MAX_AGE_S,
  serializeWorkContext,
} from '@/lib/work-context';

// ---------------------------------------------------------------------------
// Sign Up
// Input: FormData { email, password }
// Flusso: signup Supabase → redirect /onboarding
// ---------------------------------------------------------------------------
export async function signUpAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let hasSession = false;
  try {
    ({ hasSession } = await service.signUp({
      email:    formData.get('email') as string,
      password: formData.get('password') as string,
    }));
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  // Registrazione partita da un invito e sessione già attiva (conferma email spenta: solo stack locale):
  // si torna all'invito. Con la conferma attiva l'invito lo ripropone l'onboarding (lib/invite-link.ts).
  const next = safeNextPath(formData.get('next'), '');
  if (hasSession && isInvitePath(next)) redirect(next);

  // Con email confirmation attiva l'utente NON ha ancora sessione: mostriamo lo
  // stato "controlla la mail" (niente redirect a /onboarding che rimbalzerebbe a
  // /login). La sessione nasce dal link → /auth/confirm.
  return {
    status: 'success',
    message: 'Account creato! Ti abbiamo inviato un\'email di conferma: aprila e poi accedi.',
  };
}

// ---------------------------------------------------------------------------
// Sign In
// Input: FormData { email, password }
// Flusso: login → redirect /dashboard (il middleware gestisce /onboarding se no org)
// ---------------------------------------------------------------------------
export async function signInAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await service.signIn({
      email:    formData.get('email') as string,
      password: formData.get('password') as string,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  // Honor il deep-link `next` (impostato dal middleware), altrimenti '/' →
  // il middleware smista a /dashboard o /supplier secondo account_type (1 hop).
  // F-10: `/\evil.com` passava il vecchio controllo (i browser lo leggono come //evil.com).
  redirect(safeNextPath(formData.get('next'), '/'));
}

// ---------------------------------------------------------------------------
// Sign Out
// Nessun input. Flusso: logout → redirect /login
// ---------------------------------------------------------------------------
export async function signOutAction(): Promise<void> {
  await service.signOut();
  redirect('/login');
}

// ---------------------------------------------------------------------------
// Onboarding: crea organizzazione
// Input: FormData { orgName, city?, email? }
// Flusso: RPC create_organization → redirect /dashboard
// ---------------------------------------------------------------------------
export async function createOrganizationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const accountType = formData.get('accountType') === 'supplier' ? 'supplier' : 'customer';
  try {
    await service.createOrganization({
      orgName:     formData.get('orgName') as string,
      city:        (formData.get('city') as string) || undefined,
      email:       (formData.get('email') as string) || undefined,
      accountType,
      // Profilo fiscale (opzionale): salvato best-effort dal service.
      vatNumber:  (formData.get('vatNumber') as string) || undefined,
      vatCountry: (formData.get('vatCountry') as string) || undefined,
      legalName:  (formData.get('legalName') as string) || undefined,
      legalForm:  (formData.get('legalForm') as string) || undefined,
      vatRegime:  (formData.get('vatRegime') as VatRegime | null) || undefined,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  const home = accountType === 'supplier' ? '/supplier' : '/dashboard';
  revalidatePath(home);
  redirect(home);
}

// ---------------------------------------------------------------------------
// Onboarding: verifica P.IVA (checksum offline; lookup esterno futuro)
// Input: FormData { vat }
// ---------------------------------------------------------------------------
export type VerifyVatState = ActionState & { vat?: VerifyVatResult };

export async function verifyVatAction(
  _prev: VerifyVatState,
  formData: FormData,
): Promise<VerifyVatState> {
  try {
    const vat = await service.verifyVat(String(formData.get('vat') ?? ''));
    if (!vat.valid) return { status: 'error', error: vat.reason ?? 'P.IVA non valida.', vat };
    return { status: 'success', vat };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

// ---------------------------------------------------------------------------
// Settings: aggiorna profilo fiscale (solo owner, via RLS organizations_update)
// Input: FormData { vatNumber?, vatCountry?, legalName?, legalForm?, vatRegime? }
// ---------------------------------------------------------------------------
export type FiscalProfileState = ActionState & { profile?: FiscalProfile };

export async function updateFiscalProfileAction(
  _prev: FiscalProfileState,
  formData: FormData,
): Promise<FiscalProfileState> {
  try {
    const profile = await service.updateFiscalProfile({
      vatNumber:  (formData.get('vatNumber') as string) || undefined,
      vatCountry: (formData.get('vatCountry') as string) || undefined,
      legalName:  (formData.get('legalName') as string) || undefined,
      legalForm:  (formData.get('legalForm') as string) || undefined,
      vatRegime:  (formData.get('vatRegime') as VatRegime | null) || undefined,
    });
    revalidatePath('/settings');
    return { status: 'success', message: 'Profilo fiscale aggiornato.', profile };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

// ---------------------------------------------------------------------------
// V7 — «Cambio contesto»: preferenza di VISTA iniziale su questo dispositivo.
// Non tocca ruoli né permessi (nota vincolante 1 del firm-off S3): scrive solo
// un cookie legato all'organizzazione corrente. Valore validato (Zod).
// ---------------------------------------------------------------------------
export async function setWorkContextAction(formData: FormData): Promise<void> {
  const parsed = z.enum(WORK_CONTEXTS).safeParse(formData.get('context'));
  if (!parsed.success) return;
  const session = await service.requireSession();
  const jar = await cookies();
  jar.set(WORK_CONTEXT_COOKIE, serializeWorkContext(session.organizationId, parsed.data), {
    path: '/',
    maxAge: WORK_CONTEXT_MAX_AGE_S,
    sameSite: 'lax',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  });
  revalidatePath('/dashboard');
}
