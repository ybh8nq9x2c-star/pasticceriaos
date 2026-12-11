// =============================================================================
// modules/identity/service.ts
// Business logic per identity: auth + onboarding.
// Non conosce request/response. Chiamato da actions.ts.
// =============================================================================

import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { currentChannelStore } from '@/lib/supabase/channel-context';
import { oncePerRequest } from '@/lib/request-memo';
import { AuthError } from '@/lib/errors';
import { verifyUserWithSpeculation } from '@/lib/supabase/speculative-identity';
import * as repo from './repository';
import { fiscalProfileSchema, onboardingSchema, signInSchema, signUpSchema } from './schemas';
import type { UserSession, CreateOrganizationResult, FiscalProfile } from './types';
import type { SignInInput, SignUpInput, OnboardingInput, FiscalProfileInput } from './schemas';
import { fiscalPolicy, type FiscalPolicy, type VatRegime } from './fiscal-regime';
import {
  getVatLookupProvider,
  normalizeLegalForm,
  validateVat,
  type FiscalDataSource,
  type LegalForm,
} from './vat';

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function signUp(input: SignUpInput): Promise<{ userId: string; hasSession: boolean }> {
  const validated = signUpSchema.parse(input);
  const supabase = await createClient();

  // Link di conferma → la nostra route robusta /auth/confirm (mai 500).
  // emailRedirectTo richiede che l'URL sia nelle Redirect URLs del progetto Supabase.
  const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');

  const { data, error } = await supabase.auth.signUp({
    email: validated.email,
    password: validated.password,
    options: base ? { emailRedirectTo: `${base}/auth/confirm?next=/onboarding` } : undefined,
  });

  if (error) throw new AuthError(error.message);
  if (!data.user) throw new AuthError('Signup fallito: nessun utente restituito');

  // `hasSession` è vero solo dove la conferma dell'email è spenta (stack locale): la sessione nasce subito.
  return { userId: data.user.id, hasSession: !!data.session };
}

export async function signIn(input: SignInInput): Promise<{ userId: string }> {
  const validated = signInSchema.parse(input);
  const supabase = await createClient();

  const { data, error } = await supabase.auth.signInWithPassword({
    email: validated.email,
    password: validated.password,
  });

  if (error) throw new AuthError('Credenziali non valide');
  if (!data.user) throw new AuthError('Login fallito');

  return { userId: data.user.id };
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut();
  if (error) throw new AuthError(error.message);
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/**
 * Utente verificato col server Auth (mai la sola lettura del cookie, una verifica per chiamata) e la sua
 * appartenenza+organizzazione. Le due richieste partono insieme quando il token della sessione lo consente;
 * l'appartenenza letta in anticipo vale solo se la verifica conferma lo stesso id
 * (lib/supabase/speculative-identity.ts), altrimenti si rilegge in sequenza come prima.
 */
async function verifiedMembership() {
  // Canale senza cookie (ADR 014): l'identità è quella verificata dal canale, niente da ricordare qui.
  if (currentChannelStore()) return verifyMembership();
  let store: Awaited<ReturnType<typeof cookies>> | null = null;
  try {
    store = await cookies();
  } catch {
    store = null; // fuori da una richiesta (script, collaudi): si verifica ogni volta
  }
  // Una verifica per richiesta (lib/request-memo.ts): un'azione che attraversa più servizi non ripete il giro
  // verso Auth a ogni `requireOrgId()`. Vale solo per gli stessi cookie di sessione e solo se c'è una pasticceria.
  const key = store ? store.getAll().filter((c) => c.name.startsWith('sb-')).map((c) => `${c.name}=${c.value}`).join(';') : '';
  return oncePerRequest(store, key, verifyMembership, (v) => !!v.found);
}

async function verifyMembership() {
  const supabase = await createClient();
  const { user, error, speculative } = await verifyUserWithSpeculation(supabase, (id) =>
    repo.getMemberWithOrganization(id, supabase),
  );
  if (error || !user) throw new AuthError();
  if (speculative) {
    if (!speculative.ok) throw speculative.error;
    return { user, found: speculative.value };
  }
  return { user, found: await repo.getMemberWithOrganization(user.id, supabase) };
}

/**
 * Restituisce la sessione utente arricchita con organizzazione e ruolo.
 * Lancia AuthError se l'utente non è autenticato o non ha un'organizzazione.
 */
export async function requireSession(): Promise<UserSession> {
  const { user, found } = await verifiedMembership();
  if (!found) throw new AuthError('Nessuna organizzazione associata. Completa l\'onboarding.');
  if (found.organizationName === null) throw new AuthError('Organizzazione non trovata');

  return {
    userId:           user.id,
    email:            user.email ?? '',
    organizationId:   found.member.organizationId,
    organizationName: found.organizationName,
    role:             found.member.role,
  };
}

/**
 * Restituisce solo l'organization_id dell'utente corrente.
 * Versione leggera da usare nei service degli altri moduli.
 * Lancia AuthError se non autenticato o senza organizzazione.
 * `getUser()` una sola volta: prima l'appartenenza lo ripeteva in sequenza (nelle Server
 * Action e nei route handler, dove Next non deduplica le fetch, erano due chiamate Auth).
 */
export async function requireOrgId(): Promise<string> {
  // Stessa query di requireSession: nei Server Components Next deduplica le GET identiche
  // della stessa richiesta, quindi layout e pagina condividono un'unica lettura.
  const { found } = await verifiedMembership();
  if (!found) throw new AuthError('Completa l\'onboarding prima di continuare.');

  return found.member.organizationId;
}

/**
 * Id dell'utente verificato dal server Auth. Nella stessa richiesta condivide la verifica con
 * `requireSession`/`requireOrgId` (un giro verso Auth in meno per ogni servizio che chiede anche «chi sono»).
 * Nel canale senza cookie risponde l'identità già verificata dal canale, come prima.
 */
export async function requireUserId(): Promise<string> {
  if (currentChannelStore()) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new AuthError();
    return user.id;
  }
  const { user } = await verifiedMembership();
  return user.id;
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export async function createOrganization(
  input: OnboardingInput,
): Promise<CreateOrganizationResult> {
  const validated = onboardingSchema.parse(input);

  // Verifica che l'utente sia autenticato prima di chiamare la RPC
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();

  const result = await repo.rpcCreateOrganization(validated);

  // Profilo fiscale: BEST-EFFORT. Non deve MAI bloccare la creazione account
  // (anche se 038 non fosse ancora applicata, l'onboarding deve riuscire).
  const fiscal = computeFiscalProfile(validated);
  if (fiscal) {
    try {
      await repo.setOrganizationFiscalProfile(result.organizationId, fiscal);
    } catch (err) {
      console.error('[identity] salvataggio profilo fiscale fallito (org creata comunque)', err);
    }
  }

  return result;
}

/** Profilo fiscale "vuoto" (reset coerente quando l'utente cancella tutti i campi). */
const EMPTY_FISCAL_PROFILE: FiscalProfile = {
  vatNumber: null,
  vatCountry: 'IT',
  legalName: null,
  legalForm: null,
  vatRegime: null,
  fiscalDataSource: null,
  vatValidatedAt: null,
  billingEligible: false,
};

/** Campi fiscali grezzi condivisi da onboarding e settings. */
type FiscalInput = {
  vatNumber?: string;
  vatCountry?: string;
  legalName?: string;
  legalForm?: string;
  vatRegime?: VatRegime;
};

/**
 * Calcola il profilo fiscale dai campi grezzi (null se nessun dato). Logica
 * UNICA per onboarding e settings: P.IVA valida (checksum) → verificata +
 * idonea; denominazione/forma manuali → source 'manual'. Non attiva fatturazione.
 */
function computeFiscalProfile(input: FiscalInput): FiscalProfile | null {
  const hasAny = input.vatNumber || input.legalName || input.legalForm || input.vatRegime;
  if (!hasAny) return null;

  const v = input.vatNumber ? validateVat(input.vatNumber) : null;
  const valid = v?.ok ?? false;
  // In V1 i dati azienda sono manuali: source 'manual' solo se l'utente li ha messi.
  const source: FiscalDataSource | null = input.legalName || input.legalForm || input.vatRegime ? 'manual' : null;

  return {
    vatNumber: v ? (v.country === 'IT' ? v.number : v.formatted) : null,
    vatCountry: v?.country ?? input.vatCountry ?? 'IT',
    legalName: input.legalName || null,
    legalForm: normalizeLegalForm(input.legalForm),
    // Già compatibile con la forma: lo garantisce lo schema (e il vincolo 104).
    vatRegime: input.vatRegime ?? null,
    fiscalDataSource: source,
    vatValidatedAt: valid ? new Date().toISOString() : null,
    // Idoneità (predisposizione), NON attivazione: solo se la P.IVA è valida.
    billingEligible: valid,
  };
}

export interface VerifyVatResult {
  valid: boolean;
  formatted: string;
  reason?: string;
  /** In V1 sempre null (lookup manuale); pronto per un provider futuro. */
  company: { legalName: string | null; legalForm: LegalForm | null } | null;
  source: FiscalDataSource;
}

/**
 * Verifica una P.IVA durante l'onboarding: checksum offline + (se configurato in
 * futuro) company-lookup via provider. Non tocca dati: richiede solo utente autenticato.
 */
export async function verifyVat(rawVat: string): Promise<VerifyVatResult> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();

  const v = validateVat(rawVat);
  if (!v.ok) {
    return { valid: false, formatted: v.formatted, reason: v.reason, company: null, source: 'manual' };
  }

  const provider = getVatLookupProvider();
  const lookup = await provider.lookup(v.number, v.country); // V1: no-op → company null
  return { valid: true, formatted: v.formatted, company: lookup.company, source: lookup.source };
}

// ---------------------------------------------------------------------------
// Profilo fiscale (lettura/modifica da /settings)
// ---------------------------------------------------------------------------

/** Profilo fiscale dell'organizzazione corrente (colonne 038). */
export async function getFiscalProfile(): Promise<FiscalProfile> {
  const orgId = await requireOrgId();
  return repo.getFiscalProfile(orgId);
}

/**
 * Cosa cambia nei conti per l'organizzazione corrente (regime IVA + forma
 * giuridica). Il resto dell'app legge il regime da qui, mai dalla colonna.
 */
export async function getFiscalPolicy(): Promise<FiscalPolicy> {
  const profile = await getFiscalProfile();
  return fiscalPolicy(profile.vatRegime, profile.legalForm);
}

/**
 * Aggiorna il profilo fiscale (solo colonne fiscali, non distruttivo sul resto).
 * Ricalcola verifica/idoneità dalla P.IVA. RLS: solo l'owner (organizations_update).
 */
export async function updateFiscalProfile(raw: unknown): Promise<FiscalProfile> {
  const orgId = await requireOrgId();
  const input: FiscalProfileInput = fiscalProfileSchema.parse(raw);
  const profile = computeFiscalProfile(input) ?? EMPTY_FISCAL_PROFILE;
  await repo.setOrganizationFiscalProfile(orgId, profile);
  return profile;
}
