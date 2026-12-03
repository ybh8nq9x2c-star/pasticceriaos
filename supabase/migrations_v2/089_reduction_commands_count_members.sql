-- =============================================================================
-- 089_reduction_commands_count_members.sql — Reduction System, fase R1 (ADR 015).
--
--   1) command_keys: identità stabile di un comando di dominio. La stessa chiave
--      con lo stesso contenuto restituisce l'esito già registrato; la stessa
--      chiave con contenuto diverso è un conflitto (P0270). Vive nella stessa
--      transazione dell'effetto: una risposta persa si recupera, non si ripete.
--   2) record_inventory_count: conteggio assoluto di una materia prima. Quantità
--      contata, saldo visto e controllo di concorrenza nella STESSA transazione
--      (audit §4: due conteggi a 2.500 g partiti da 2.000 g davano 3.000 g).
--   3) Canale: ogni persona collega il proprio numero e agisce con il proprio
--      ruolo (owner, baker, viewer). Prima era riservato al titolare.
--
-- Additiva: nessuna tabella o funzione esistente cambia firma. record_inventory_movement
-- resta il write-path dei movimenti manuali; qui nasce quello del conteggio.
-- =============================================================================

-- ── 1) Chiavi di comando ─────────────────────────────────────────────────────
create table if not exists public.command_keys (
  organization_id uuid        not null references public.organizations(id) on delete cascade,
  request_key     uuid        not null,
  scope           text        not null check (scope ~ '^[a-z_]+(\.[a-z_]+)*$'),
  content_hash    text        not null check (content_hash ~ '^[0-9a-f]{32}$'),
  result          jsonb       not null,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  primary key (organization_id, request_key, scope)
);
comment on table public.command_keys is
  'Esito registrato di un comando di dominio per chiave di richiesta (089). Scritta solo dalle RPC, nella transazione dell''effetto.';

alter table public.command_keys enable row level security;
revoke all on public.command_keys from public, anon, authenticated;
grant select on public.command_keys to authenticated;
drop policy if exists command_keys_select on public.command_keys;
create policy command_keys_select on public.command_keys
  for select to authenticated using (organization_id = public.current_organization_id());

-- Serializza i tentativi sulla stessa chiave e restituisce l'esito se esiste.
-- Chi la chiama DEVE registrare l'esito con command_store nella stessa transazione.
create or replace function public.command_replay(p_org uuid, p_key uuid, p_scope text, p_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.command_keys%rowtype;
begin
  if p_key is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_scope || ':' || p_key::text, 0));
  select * into v_row from public.command_keys
   where organization_id = p_org and request_key = p_key and scope = p_scope;
  if not found then
    return null;
  end if;
  if v_row.content_hash <> p_hash then
    raise exception 'Questa richiesta è già stata registrata con dati diversi: non la applico una seconda volta. Controlla l''esito e, se serve, fai una richiesta nuova.'
      using errcode = 'P0270', detail = p_scope;
  end if;
  return v_row.result || jsonb_build_object('replayed', true);
end;
$$;

create or replace function public.command_store(p_org uuid, p_key uuid, p_scope text, p_hash text, p_result jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_key is null then
    return;
  end if;
  insert into public.command_keys (organization_id, request_key, scope, content_hash, result, created_by)
  values (p_org, p_key, p_scope, p_hash, p_result, auth.uid());
end;
$$;

revoke all on function public.command_replay(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.command_store(uuid, uuid, text, text, jsonb) from public, anon, authenticated;

-- ── 2) Conteggio di una materia prima ────────────────────────────────────────
create or replace function public.record_inventory_count(
  p_ingredient_product_id uuid,
  p_counted               numeric,
  p_unit                  unit_of_measure,
  p_expected_balance      numeric default null,
  p_request_key           uuid default null,
  p_notes                 text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_role     org_role;
  v_unit     unit_of_measure;
  v_name     text;
  v_factor   numeric;
  v_counted  numeric(12,4);
  v_expected numeric(12,4);
  v_before   numeric(12,4);
  v_delta    numeric(12,4);
  v_id       uuid;
  v_hash     text;
  v_result   jsonb;
begin
  if v_user is null then
    raise exception 'record_inventory_count: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'record_inventory_count: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per modificare il magazzino (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_counted is null or p_counted < 0 then
    raise exception 'Il conteggio non può essere negativo.' using errcode = 'P0042';
  end if;

  select unit, name into v_unit, v_name
  from ingredient_products
  where id = p_ingredient_product_id and organization_id = v_org;
  if v_unit is null then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;
  v_factor := unit_conversion_factor(p_unit, v_unit);
  if v_factor is null then
    raise exception 'Unità % incompatibile con "%" (unità %).', p_unit, v_name, v_unit using errcode = 'P0212';
  end if;
  v_counted  := p_counted * v_factor;
  v_expected := p_expected_balance * v_factor;

  -- Stessa richiesta (chiave e contenuto): l'esito già registrato, nessun secondo movimento.
  v_hash := md5(p_ingredient_product_id::text || '|' || v_counted::text || '|' || coalesce(v_expected::text, '-'));
  v_result := public.command_replay(v_org, p_request_key, 'inventory.count', v_hash);
  if v_result is not null then
    return v_result;
  end if;

  -- Due conteggi sullo stesso prodotto non si sovrappongono, anche se la riga di giacenza non esiste ancora.
  perform pg_advisory_xact_lock(hashtextextended('inventory.count:' || p_ingredient_product_id::text, 0));
  select current_quantity into v_before
  from inventory_levels
  where organization_id = v_org and ingredient_product_id = p_ingredient_product_id
  for update;
  v_before := coalesce(v_before, 0);

  -- Il saldo che l'operatore ha visto quando ha contato non è più quello: non si applica alla cieca.
  if v_expected is not null and v_expected <> v_before then
    raise exception 'Il saldo di % è cambiato mentre contavi: era % %, ora è % %. Ricontrolla il conteggio.',
      v_name, trim(to_char(v_expected, 'FM999999990.####')), v_unit, trim(to_char(v_before, 'FM999999990.####')), v_unit
      using errcode = 'P0271', detail = v_before::text;
  end if;

  v_delta := v_counted - v_before;
  if v_delta <> 0 then
    insert into inventory_movements (
      organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
      performed_by, qty_before, qty_after, notes
    ) values (
      v_org, p_ingredient_product_id, 'manual_adjustment', v_delta, v_unit,
      v_user, v_before, v_counted,
      concat_ws(' · ',
        format('Rettifica inventario: conteggio reale %s %s (prima %s %s)',
               trim(to_char(v_counted, 'FM999999990.####')), v_unit, trim(to_char(v_before, 'FM999999990.####')), v_unit),
        nullif(trim(p_notes), ''))
    )
    returning id into v_id;
  end if;

  v_result := jsonb_build_object(
    'movement_id', v_id, 'previous', v_before, 'counted', v_counted, 'delta', v_delta,
    'unit', v_unit, 'replayed', false);
  perform public.command_store(v_org, p_request_key, 'inventory.count', v_hash, v_result);
  return v_result;
end;
$$;

revoke all on function public.record_inventory_count(uuid, numeric, unit_of_measure, numeric, uuid, text) from public, anon;
grant execute on function public.record_inventory_count(uuid, numeric, unit_of_measure, numeric, uuid, text) to authenticated;
comment on function public.record_inventory_count(uuid, numeric, unit_of_measure, numeric, uuid, text) is
  'Conteggio assoluto di una materia prima (089): saldo sotto lock, confronto con il saldo visto (P0271), chiave di richiesta (P0270 se cambia il contenuto).';

-- ── 3) Canale: ogni persona con il proprio ruolo ─────────────────────────────
-- Stesso corpo della 088, senza «solo titolare»: chi è membro collega il PROPRIO numero.
create or replace function public.whatsapp_link_start(p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid;
  v_id   uuid;
  v_exp  timestamptz := now() + interval '10 minutes';
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Da WhatsApp non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'whatsapp_link_start';
  end if;
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  v_org := public.current_organization_id();
  if v_org is null then
    raise exception 'Nessuna organizzazione attiva per questo utente.' using errcode = 'P0043';
  end if;
  if public.current_org_role() is null then
    raise exception 'Non fai parte di questa organizzazione.' using errcode = 'P0050';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Codice di verifica non valido.' using errcode = 'P0262';
  end if;
  if exists (select 1 from public.whatsapp_links where user_id = v_user and status = 'active') then
    raise exception 'WhatsApp è già collegato: scollega il numero attuale prima di collegarne un altro.'
      using errcode = 'P0262';
  end if;
  update public.whatsapp_links
     set status = 'revoked', revoked_at = now(), code_hash = null
   where user_id = v_user and status = 'pending';
  insert into public.whatsapp_links (organization_id, user_id, status, code_hash, code_expires_at)
  values (v_org, v_user, 'pending', p_code_hash, v_exp)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'expires_at', v_exp);
end;
$$;

create or replace function public.whatsapp_link_claim(
  p_code_hash       text,
  p_wa_user_id      text,
  p_wa_phone        text,
  p_phone_number_id text,
  p_display_hint    text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.whatsapp_links%rowtype;
begin
  if coalesce(p_wa_user_id, '') = '' and coalesce(p_wa_phone, '') = '' then
    return jsonb_build_object('outcome', 'no_identity');
  end if;
  select * into v_link from public.whatsapp_links
   where code_hash = p_code_hash and status = 'pending'
   for update;
  if not found then
    return jsonb_build_object('outcome', 'unknown_code');
  end if;
  if v_link.code_expires_at <= now() then
    update public.whatsapp_links set status = 'revoked', revoked_at = now(), code_hash = null where id = v_link.id;
    return jsonb_build_object('outcome', 'expired_code');
  end if;
  -- Il collegamento vale solo finché chi lo ha avviato fa parte dell'organizzazione.
  if not exists (
    select 1 from public.org_members m
     where m.user_id = v_link.user_id and m.organization_id = v_link.organization_id
  ) then
    return jsonb_build_object('outcome', 'not_member');
  end if;
  if exists (
    select 1 from public.whatsapp_links o
     where o.status = 'active' and o.id <> v_link.id
       and ((nullif(p_wa_user_id, '') is not null and o.wa_user_id = p_wa_user_id)
         or (nullif(p_wa_phone, '') is not null and o.wa_phone = p_wa_phone))
  ) then
    return jsonb_build_object('outcome', 'sender_already_linked');
  end if;
  update public.whatsapp_links
     set status = 'active', verified_at = now(), last_seen_at = now(),
         code_hash = null, code_expires_at = null,
         wa_user_id = nullif(p_wa_user_id, ''), wa_phone = nullif(p_wa_phone, ''),
         phone_number_id = p_phone_number_id, display_hint = p_display_hint
   where id = v_link.id;
  return jsonb_build_object('outcome', 'linked', 'link_id', v_link.id,
                            'organization_id', v_link.organization_id, 'user_id', v_link.user_id);
end;
$$;

revoke all on function public.whatsapp_link_start(text) from public, anon;
revoke all on function public.whatsapp_link_claim(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_link_start(text) to authenticated;
grant execute on function public.whatsapp_link_claim(text, text, text, text, text) to service_role;
