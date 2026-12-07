-- =============================================================================
-- 099_oven_schedule.sql — «Riesco a consegnare per le 7:30?» (punto 5 del turno, ADR 015).
--
-- Dati ESPLICITI del laboratorio per il calcolo a ritroso dal ritiro (modules/production/oven-schedule.ts):
--   1) `production_resources`: la risorsa condivisa, il forno, con le infornate che cuoce insieme.
--   2) `recipe_oven_profiles`: per ricetta, pezzi per infornata (≠ resa della dose di ricetta), minuti di
--      preparazione, di riposo o lievitazione e di cottura, e il forno che usa.
--      NULL = non dichiarato (la chat lo chiede); 0 = dichiarato nessuno (niente lievitazione).
--   3) `resource_occupations`: occupazioni del forno già pianificate, in istanti (timestamptz).
-- Letture: i membri dell'organizzazione. Scritture: solo `save_oven_profile` (titolare e chi produce; mai chi
-- è in sola lettura). Le occupazioni non hanno ancora un'interfaccia: la simulazione le LEGGE e non ne crea
-- (non prenota il forno). Nessun dato esistente cambia; nessuna funzione esistente cambia.
-- Rollback: 099_oven_schedule_down.sql (mai in avanti).
-- =============================================================================

create table if not exists public.production_resources (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind            text not null default 'oven' check (kind = 'oven'),
  name            text not null check (length(btrim(name)) between 1 and 80),
  capacity_loads  integer check (capacity_loads is null or capacity_loads between 1 and 50),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint production_resources_name_uq unique (organization_id, name)
);
alter table public.production_resources enable row level security;
drop policy if exists production_resources_select on public.production_resources;
create policy production_resources_select on public.production_resources
  for select to authenticated using (organization_id = public.current_organization_id());
revoke insert, update, delete on public.production_resources from anon, authenticated;
grant select on public.production_resources to authenticated;
comment on table public.production_resources is
  'Risorse condivise del laboratorio (099): per ora il forno, con le infornate che cuoce insieme (NULL = non dichiarato). Scritta solo da save_oven_profile.';

create table if not exists public.recipe_oven_profiles (
  recipe_id       uuid primary key references public.recipes(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  resource_id     uuid references public.production_resources(id) on delete set null,
  pieces_per_load integer check (pieces_per_load is null or pieces_per_load between 1 and 100000),
  prep_minutes    integer check (prep_minutes is null or prep_minutes between 0 and 2880),
  rest_minutes    integer check (rest_minutes is null or rest_minutes between 0 and 4320),
  bake_minutes    integer check (bake_minutes is null or bake_minutes between 1 and 1440),
  updated_by      uuid,
  updated_at      timestamptz not null default now()
);
create index if not exists idx_recipe_oven_profiles_org on public.recipe_oven_profiles (organization_id);
alter table public.recipe_oven_profiles enable row level security;
drop policy if exists recipe_oven_profiles_select on public.recipe_oven_profiles;
create policy recipe_oven_profiles_select on public.recipe_oven_profiles
  for select to authenticated using (organization_id = public.current_organization_id());
revoke insert, update, delete on public.recipe_oven_profiles from anon, authenticated;
grant select on public.recipe_oven_profiles to authenticated;
comment on table public.recipe_oven_profiles is
  'Tempi e carico del forno per ricetta (099): pezzi per infornata (non la resa della dose), minuti di preparazione, riposo o lievitazione, cottura. NULL = non dichiarato, 0 = nessuno. Scritta solo da save_oven_profile.';

create table if not exists public.resource_occupations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  resource_id     uuid not null references public.production_resources(id) on delete cascade,
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  label           text not null check (length(btrim(label)) between 1 and 120),
  created_by      uuid,
  created_at      timestamptz not null default now(),
  constraint resource_occupations_span check (ends_at > starts_at and ends_at - starts_at <= interval '24 hours')
);
create index if not exists idx_resource_occupations_window on public.resource_occupations (organization_id, resource_id, starts_at);
alter table public.resource_occupations enable row level security;
drop policy if exists resource_occupations_select on public.resource_occupations;
create policy resource_occupations_select on public.resource_occupations
  for select to authenticated using (organization_id = public.current_organization_id());
revoke insert, update, delete on public.resource_occupations from anon, authenticated;
grant select on public.resource_occupations to authenticated;
comment on table public.resource_occupations is
  'Occupazioni del forno già pianificate (099), in istanti. Lette dalla simulazione «per le 7:30»: la simulazione non ne crea (non prenota il forno). Ancora senza interfaccia di inserimento.';

-- Salva i dati del forno di UNA ricetta: solo le chiavi presenti cambiano, le altre restano. Con la capacità
-- aggiorna il forno della ricetta (o l'unico dell'organizzazione), altrimenti ne crea uno, «Forno».
-- Idempotente per natura: gli stessi valori danno lo stesso stato.
create or replace function public.save_oven_profile(p_recipe_id uuid, p_values jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_role     org_role;
  v_resource uuid;
  v_profile  public.recipe_oven_profiles%rowtype;
  v_cap      integer;
  v_key      text;
begin
  if v_user is null then
    raise exception 'save_oven_profile: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'save_oven_profile: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per salvare i tempi del forno (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_values is null or jsonb_typeof(p_values) <> 'object' or p_values = '{}'::jsonb then
    raise exception 'Nessun dato del forno da salvare.' using errcode = 'P0042';
  end if;
  for v_key in select jsonb_object_keys(p_values) loop
    if v_key not in ('pieces_per_load', 'prep_minutes', 'rest_minutes', 'bake_minutes', 'capacity_loads') then
      raise exception 'Dato del forno non riconosciuto: %.', v_key using errcode = 'P0042';
    end if;
    if jsonb_typeof(p_values -> v_key) <> 'number' or (p_values ->> v_key)::numeric <> trunc((p_values ->> v_key)::numeric) then
      raise exception 'Il dato «%» va scritto in numeri interi.', v_key using errcode = 'P0042';
    end if;
  end loop;
  if not exists (select 1 from public.recipes where id = p_recipe_id and organization_id = v_org) then
    raise exception 'Ricetta non trovata.' using errcode = 'P0002';
  end if;

  insert into public.recipe_oven_profiles (recipe_id, organization_id) values (p_recipe_id, v_org)
  on conflict (recipe_id) do nothing;
  select * into v_profile from public.recipe_oven_profiles
   where recipe_id = p_recipe_id and organization_id = v_org for update;

  v_resource := v_profile.resource_id;
  if v_resource is null then
    select id into v_resource from public.production_resources
     where organization_id = v_org and kind = 'oven' order by created_at, id limit 1;
  end if;
  if p_values ? 'capacity_loads' then
    v_cap := (p_values ->> 'capacity_loads')::integer;
    if v_resource is null then
      insert into public.production_resources (organization_id, kind, name, capacity_loads)
      values (v_org, 'oven', 'Forno', v_cap)
      on conflict (organization_id, name) do update set capacity_loads = excluded.capacity_loads, updated_at = now()
      returning id into v_resource;
    else
      update public.production_resources set capacity_loads = v_cap, updated_at = now()
       where id = v_resource and organization_id = v_org;
    end if;
  end if;

  update public.recipe_oven_profiles set
    resource_id     = coalesce(resource_id, v_resource),
    pieces_per_load = case when p_values ? 'pieces_per_load' then (p_values ->> 'pieces_per_load')::integer else pieces_per_load end,
    prep_minutes    = case when p_values ? 'prep_minutes' then (p_values ->> 'prep_minutes')::integer else prep_minutes end,
    rest_minutes    = case when p_values ? 'rest_minutes' then (p_values ->> 'rest_minutes')::integer else rest_minutes end,
    bake_minutes    = case when p_values ? 'bake_minutes' then (p_values ->> 'bake_minutes')::integer else bake_minutes end,
    updated_by      = v_user,
    updated_at      = now()
  where recipe_id = p_recipe_id and organization_id = v_org
  returning * into v_profile;

  return jsonb_build_object(
    'recipe_id', v_profile.recipe_id,
    'resource_id', v_profile.resource_id,
    'pieces_per_load', v_profile.pieces_per_load,
    'prep_minutes', v_profile.prep_minutes,
    'rest_minutes', v_profile.rest_minutes,
    'bake_minutes', v_profile.bake_minutes,
    'capacity_loads', (select capacity_loads from public.production_resources where id = v_profile.resource_id)
  );
exception
  when check_violation then
    raise exception 'Valore del forno fuori dai limiti (pezzi 1–100000, preparazione 0–2880 min, riposo 0–4320 min, cottura 1–1440 min, infornate insieme 1–50).' using errcode = 'P0042';
end;
$$;
revoke all on function public.save_oven_profile(uuid, jsonb) from public, anon;
grant execute on function public.save_oven_profile(uuid, jsonb) to authenticated;
comment on function public.save_oven_profile(uuid, jsonb) is
  'Salva i dati del forno di una ricetta (099): solo le chiavi presenti. Titolare e chi produce; mai in sola lettura. Non tocca occupazioni, piani né prenotazioni.';
