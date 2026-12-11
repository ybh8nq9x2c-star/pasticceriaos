// =============================================================================
// modules/identity/repository.ts
// Query database per il contesto identity.
// Tutte le funzioni usano il server client (Server Actions/Components).
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import type { Database } from '@/lib/database.types';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { createMarketplaceClient } from '@/modules/marketplace/db';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { Organization, OrgMember, CreateOrganizationResult, FiscalProfile } from './types';
import { normalizeLegalForm, type FiscalDataSource } from './vat';
import { normalizeVatRegime } from './fiscal-regime';
import type { OnboardingInput } from './schemas';
import { slugify } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Organization
// ---------------------------------------------------------------------------

export async function getOrganizationById(orgId: string): Promise<Organization | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('organizations')
    .select('*')
    .eq('id', orgId)
    .maybeSingle();

  if (error) throw mapSupabaseError(error);
  if (!data) return null;

  return {
    id: data.id,
    name: data.name,
    slug: data.slug,
    city: data.city,
    email: data.email,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

export async function updateOrganization(
  orgId: string,
  updates: Partial<Pick<Organization, 'name' | 'city' | 'email'>>,
): Promise<Organization> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('organizations')
    .update({
      name: updates.name,
      city: updates.city,
      email: updates.email,
    })
    .eq('id', orgId)
    .select()
    .single();

  if (error) throw mapSupabaseError(error);
  return {
    id: data.id,
    name: data.name,
    slug: data.slug,
    city: data.city,
    email: data.email,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

/**
 * Salva il profilo fiscale sull'organizzazione (colonne 038). UPDATE tipizzato:
 * riusa il write-path esistente (policy organizations_update per l'owner), senza
 * toccare la RPC SECURITY DEFINER di creazione.
 */
export async function setOrganizationFiscalProfile(
  orgId: string,
  fields: FiscalProfile,
): Promise<void> {
  const supabase = await createClient<GeneratedDatabase>();
  const { error } = await supabase
    .from('organizations')
    .update({
      vat_number:         fields.vatNumber,
      vat_country:        fields.vatCountry,
      legal_name:         fields.legalName,
      legal_form:         fields.legalForm,
      vat_regime:         fields.vatRegime,
      fiscal_data_source: fields.fiscalDataSource,
      vat_validated_at:   fields.vatValidatedAt,
      billing_eligible:   fields.billingEligible,
    })
    .eq('id', orgId);

  if (error) throw mapSupabaseError(error);
}

/** Legge il profilo fiscale dell'organizzazione (colonne 038 + regime IVA 104). */
export async function getFiscalProfile(orgId: string): Promise<FiscalProfile> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('organizations')
    .select('vat_number, vat_country, legal_name, legal_form, vat_regime, fiscal_data_source, vat_validated_at, billing_eligible')
    .eq('id', orgId)
    .single();

  if (error) throw mapSupabaseError(error);
  return {
    vatNumber:        data.vat_number,
    vatCountry:       data.vat_country,
    legalName:        data.legal_name,
    legalForm:        normalizeLegalForm(data.legal_form),
    vatRegime:        normalizeVatRegime(data.vat_regime),
    fiscalDataSource: (data.fiscal_data_source as FiscalDataSource | null) ?? null,
    vatValidatedAt:   data.vat_validated_at,
    billingEligible:  data.billing_eligible,
  };
}

// ---------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------

export async function getMemberForCurrentUser(): Promise<OrgMember | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;
  return getMemberByUserId(user.id);
}

function toMember(data: { id: string; organization_id: string; user_id: string; role: OrgMember['role']; created_at: string }): OrgMember {
  return {
    id: data.id,
    organizationId: data.organization_id,
    userId: data.user_id,
    role: data.role,
    createdAt: data.created_at,
  };
}

/**
 * Appartenenza dell'utente GIÀ verificato dal chiamante con `auth.getUser()` (stessa richiesta,
 * stesso client). Non sostituisce la verifica: evita solo di ripeterla. RLS invariata.
 */
export async function getMemberByUserId(userId: string): Promise<OrgMember | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('org_members')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw mapSupabaseError(error);
  return data ? toMember(data) : null;
}

/**
 * Appartenenza + nome dell'organizzazione in UNA richiesta (embed sulla FK
 * org_members_organization_id_fkey). L'organizzazione passa dalla sua RLS come
 * nella lettura separata: se la policy non la mostra, `organizationName` è null.
 */
export async function getMemberWithOrganization(
  userId: string,
  // Facoltativo: il client che ha appena verificato l'utente (identità speculativa, stesso token).
  // La richiesta resta identica byte per byte, quindi la deduplicazione di Next non cambia.
  client?: Awaited<ReturnType<typeof createClient<Database>>>,
): Promise<{ member: OrgMember; organizationName: string | null } | null> {
  const supabase = client ?? (await createClient());
  const { data, error } = await supabase
    .from('org_members')
    .select('id, organization_id, user_id, role, created_at, organizations(name)')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw mapSupabaseError(error);
  if (!data) return null;
  const org = data.organizations as { name: string } | { name: string }[] | null;
  const name = Array.isArray(org) ? (org[0]?.name ?? null) : (org?.name ?? null);
  return { member: toMember(data), organizationName: name };
}

export async function listOrgMembers(orgId: string): Promise<OrgMember[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('org_members')
    .select('*')
    .eq('organization_id', orgId)
    .order('created_at');

  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    role: row.role,
    createdAt: row.created_at,
  }));
}

// ---------------------------------------------------------------------------
// RPC: create_organization (SECURITY DEFINER)
// Usata durante l'onboarding. Crea org + member atomicamente.
// ---------------------------------------------------------------------------

export async function rpcCreateOrganization(
  input: OnboardingInput,
): Promise<CreateOrganizationResult> {
  // Marketplace-typed client: knows the 5-arg create_organization signature.
  const supabase = await createMarketplaceClient();

  const slug = slugify(input.orgName);

  const { data, error } = await supabase.rpc('create_organization', {
    p_name:         input.orgName,
    p_slug:         slug,
    p_city:         input.city || undefined,
    p_email:        input.email || undefined,
    p_account_type: input.accountType,
  });

  if (error) throw mapSupabaseError(error);

  // data è un array di rows (RETURNS TABLE)
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new NotFoundError('Risultato RPC create_organization');

  return {
    organizationId: row.organization_id as string,
    memberId:       row.member_id as string,
  };
}
