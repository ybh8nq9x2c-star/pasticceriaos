-- =============================================================================
-- 075_work_drafts_owner_read_slots.sql — Chiusura P0, P3 (PRE_PUSH_REVIEW: ADR 011 / 073)
--
-- 1. Lettura: con la 073 la RLS per organizzazione dava a colleghi e viewer il
--    payload intero e la request_key di ogni bozza, mentre la coda «Da
--    riprendere» ne mostra solo proprietario, tipo, riga aperta e orari.
--    Ora i client leggono SOLO quelle colonne (grant di colonna); il payload e la
--    request_key li legge il solo proprietario, con `get_my_work_draft()`.
-- 2. Slot: `scope` libero permetteva più bozze da 256 KB per proprietario. Ora
--    al massimo 5 bozze aperte per proprietario e organizzazione (la UI ne usa
--    al più 2: piano e import, ambito vuoto).
-- 3. Scadenza coerente: una bozza oltre i 7 giorni è assente OVUNQUE: invisibile
--    in coda (policy 073), non restituita a chi la riapre (get_my_work_draft),
--    non conteggiata negli slot e sostituita al salvataggio successivo come una
--    bozza nuova (nuova request_key se il client non ne manda una).
-- Il ruolo su save/discard è già nella 073 (save) e nella 074 (discard).
-- =============================================================================

-- ── 1. lettura: colonne della coda per l'org, payload solo al proprietario ───
revoke select on table work_drafts from authenticated;
grant select (id, organization_id, owner_id, kind, scope, open_row, created_at, updated_at)
  on table work_drafts to authenticated;

create or replace function public.get_my_work_draft(p_kind text, p_scope text default '')
returns table (
  id          uuid,
  kind        text,
  owner_id    uuid,
  payload     jsonb,
  open_row    text,
  request_key uuid,
  created_at  timestamptz,
  updated_at  timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, d.kind, d.owner_id, d.payload, d.open_row, d.request_key, d.created_at, d.updated_at
  from public.work_drafts d
  where d.organization_id = public.current_organization_id()
    and d.owner_id = auth.uid()
    and d.kind = p_kind
    and d.scope = coalesce(p_scope, '')
    and d.updated_at > now() - interval '7 days';
$$;
revoke all on function public.get_my_work_draft(text, text) from public, anon;
grant execute on function public.get_my_work_draft(text, text) to authenticated;
comment on function public.get_my_work_draft(text, text) is
  'P3 (075): la propria bozza completa (payload, request_key). Colleghi e viewer vedono solo le colonne della coda.';

-- ── 2./3. salvataggio: slot per proprietario e scadenza coerente ─────────────
create or replace function public.save_work_draft(
  p_kind        text,
  p_scope       text,
  p_payload     jsonb,
  p_open_row    text default null,
  p_request_key uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_org   uuid := public.current_organization_id();
  v_role  org_role;
  v_scope text := coalesce(p_scope, '');
  v_open  int;
  v_row   work_drafts%rowtype;
begin
  if v_user is null then
    raise exception 'save_work_draft: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'save_work_draft: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per salvare bozze (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_kind is null or p_kind not in ('plan', 'recipe-import') then
    raise exception 'Tipo di bozza non valido.' using errcode = 'P0042';
  end if;
  if char_length(v_scope) > 100 then
    raise exception 'Ambito della bozza non valido.' using errcode = 'P0042';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Bozza non valida.' using errcode = 'P0042';
  end if;
  if octet_length(p_payload::text) > 262144 then
    raise exception 'Bozza troppo grande (massimo 256 KB).' using errcode = 'P0042';
  end if;

  -- Serializza i salvataggi dello stesso proprietario (conteggio slot + upsert).
  perform pg_advisory_xact_lock(hashtextextended('work_drafts:' || v_org::text || ':' || v_user::text, 0));

  -- 3. scadute: assenti ovunque (pulizia dell'org a ogni salvataggio, nessun job)
  delete from work_drafts where organization_id = v_org and updated_at <= now() - interval '7 days';

  -- 2. slot: una bozza nuova solo se il proprietario ne ha meno di 5 aperte
  if not exists (
    select 1 from work_drafts
    where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope
  ) then
    select count(*) into v_open from work_drafts where organization_id = v_org and owner_id = v_user;
    if v_open >= 5 then
      raise exception 'Hai già 5 bozze aperte: riprendine o scartane una prima di aprirne un''altra.' using errcode = 'P0042';
    end if;
  end if;

  insert into work_drafts (organization_id, owner_id, kind, scope, payload, open_row, request_key)
  values (v_org, v_user, p_kind, v_scope, p_payload, nullif(left(p_open_row, 200), ''), p_request_key)
  on conflict (organization_id, owner_id, kind, scope) do update
    set payload     = excluded.payload,
        open_row    = excluded.open_row,
        request_key = coalesce(excluded.request_key, work_drafts.request_key),
        updated_at  = now()
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'updated_at', v_row.updated_at, 'request_key', v_row.request_key);
end;
$$;
revoke all on function public.save_work_draft(text, text, jsonb, text, uuid) from public, anon;
grant execute on function public.save_work_draft(text, text, jsonb, text, uuid) to authenticated;
comment on function public.save_work_draft(text, text, jsonb, text, uuid) is
  'ADR 011 (073, P3 075): salva/aggiorna la bozza di chi chiama. Viewer escluso. Al massimo 5 aperte per proprietario; scadute sostituite.';

-- =============================================================================
-- Rollback (manuale): grant select on table work_drafts to authenticated;
--   drop function public.get_my_work_draft(text, text); riapplicare save_work_draft dalla 073.
-- =============================================================================
