-- =============================================================================
-- 081_work_drafts_write_order.sql — Chiusura P0 · round 2, P3 (P0_SPOTCHECK.md §P3)
--
-- Due autosalvataggi della stessa bozza possono essere in volo insieme. Il client
-- scartava la risposta vecchia (seq), ma il DB scriveva il payload ARRIVATO per
-- ultimo: un POST ritardato sovrascriveva la versione più recente, o ricreava la
-- bozza appena scartata.
--
-- Ordine applicato in persistenza:
--   * ogni form che scrive una bozza è uno «scrittore» (`writer_id`, uuid per
--     istanza del form) con una sequenza crescente (`seq`);
--   * save_work_draft confronta la sequenza con quella salvata DELLO STESSO
--     scrittore: più vecchia ⇒ `stale`, nessuna scrittura;
--   * discard_work_draft lascia una «lapide» (scrittore, seq) per 7 giorni: un
--     salvataggio dello stesso scrittore con seq ≤ lapide ⇒ `discarded`, la bozza
--     non rinasce. Uno scrittore diverso (altra scheda o dispositivo, o lo stesso
--     form dopo `clear()` con seq maggiore) scrive come prima.
-- Gli scrittori diversi restano «ultimo che salva vince», come prima: è il caso
-- di due dispositivi della stessa persona, non quello dello spot-check.
-- Firme: save_work_draft passa da 5 a 7 argomenti (i due nuovi con default null =
-- comportamento 075, per i chiamanti di test); discard_work_draft da 2 a 4.
-- Le vecchie firme si tolgono (nessun altro chiamante: l'app del branch usa le nuove).
-- =============================================================================

alter table work_drafts add column if not exists writer_id uuid;
alter table work_drafts add column if not exists seq bigint;
alter table work_drafts drop constraint if exists work_drafts_seq_nonneg;
alter table work_drafts add constraint work_drafts_seq_nonneg check (seq is null or seq >= 0);
-- 075: i client leggono solo le colonne della coda. writer_id/seq NON sono concesse.

create table if not exists work_draft_discards (
  organization_id uuid not null references organizations(id) on delete cascade,
  owner_id        uuid not null references auth.users(id) on delete cascade,
  kind            text not null,
  scope           text not null default '',
  writer_id       uuid not null,
  seq             bigint not null check (seq >= 0),
  discarded_at    timestamptz not null default now(),
  primary key (organization_id, owner_id, kind, scope)
);
alter table work_draft_discards enable row level security;
revoke all on table work_draft_discards from public, anon, authenticated;
comment on table work_draft_discards is
  'P3 round 2 (081): ultimo scarto per bozza (scrittore, seq). Solo le RPC definer la leggono e scrivono.';

-- ── salvataggio con ordine ───────────────────────────────────────────────────
drop function if exists public.save_work_draft(text, text, jsonb, text, uuid);
create or replace function public.save_work_draft(
  p_kind        text,
  p_scope       text,
  p_payload     jsonb,
  p_open_row    text default null,
  p_request_key uuid default null,
  p_writer_id   uuid default null,
  p_seq         bigint default null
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
  v_cur   work_drafts%rowtype;
  v_tomb  work_draft_discards%rowtype;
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
  if (p_writer_id is null) <> (p_seq is null) or p_seq < 0 then
    raise exception 'Ordine della bozza non valido.' using errcode = 'P0042';
  end if;

  -- Serializza i salvataggi dello stesso proprietario (slot, ordine, upsert).
  perform pg_advisory_xact_lock(hashtextextended('work_drafts:' || v_org::text || ':' || v_user::text, 0));

  -- scadute: assenti ovunque (075); le lapidi seguono la stessa scadenza
  delete from work_drafts where organization_id = v_org and updated_at <= now() - interval '7 days';
  delete from work_draft_discards where organization_id = v_org and discarded_at <= now() - interval '7 days';

  if p_writer_id is not null then
    -- bozza scartata da questo scrittore dopo questa modifica: non rinasce
    select * into v_tomb from work_draft_discards
    where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope;
    if found and v_tomb.writer_id = p_writer_id and p_seq <= v_tomb.seq then
      return jsonb_build_object('status', 'discarded', 'id', null, 'updated_at', null, 'request_key', null);
    end if;
    -- versione più recente dello stesso scrittore già salvata: non si sovrascrive
    select * into v_cur from work_drafts
    where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope;
    if found and v_cur.writer_id = p_writer_id and p_seq < v_cur.seq then
      return jsonb_build_object('status', 'stale', 'id', v_cur.id, 'updated_at', v_cur.updated_at, 'request_key', v_cur.request_key);
    end if;
  end if;

  -- slot: una bozza nuova solo se il proprietario ne ha meno di 5 aperte (075)
  if not exists (
    select 1 from work_drafts
    where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope
  ) then
    select count(*) into v_open from work_drafts where organization_id = v_org and owner_id = v_user;
    if v_open >= 5 then
      raise exception 'Hai già 5 bozze aperte: riprendine o scartane una prima di aprirne un''altra.' using errcode = 'P0042';
    end if;
  end if;

  insert into work_drafts (organization_id, owner_id, kind, scope, payload, open_row, request_key, writer_id, seq)
  values (v_org, v_user, p_kind, v_scope, p_payload, nullif(left(p_open_row, 200), ''), p_request_key, p_writer_id, p_seq)
  on conflict (organization_id, owner_id, kind, scope) do update
    set payload     = excluded.payload,
        open_row    = excluded.open_row,
        request_key = coalesce(excluded.request_key, work_drafts.request_key),
        writer_id   = excluded.writer_id,
        seq         = excluded.seq,
        updated_at  = now()
  returning * into v_row;

  return jsonb_build_object('status', 'saved', 'id', v_row.id, 'updated_at', v_row.updated_at, 'request_key', v_row.request_key);
end;
$$;
revoke all on function public.save_work_draft(text, text, jsonb, text, uuid, uuid, bigint) from public, anon;
grant execute on function public.save_work_draft(text, text, jsonb, text, uuid, uuid, bigint) to authenticated;
comment on function public.save_work_draft(text, text, jsonb, text, uuid, uuid, bigint) is
  'ADR 011 (073, P3 075, round 2 081): salva la bozza di chi chiama. Viewer escluso; 5 slot; ordine per scrittore (stale / discarded).';

-- ── scarto con lapide ────────────────────────────────────────────────────────
drop function if exists public.discard_work_draft(text, text);
create or replace function public.discard_work_draft(
  p_kind      text,
  p_scope     text default '',
  p_writer_id uuid default null,
  p_seq       bigint default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_org   uuid := public.current_organization_id();
  v_scope text := coalesce(p_scope, '');
  n int;
begin
  perform public.assert_org_writer('discard_work_draft');  -- 074/080: P0001 · P0043 · P0050
  if (p_writer_id is null) <> (p_seq is null) or p_seq < 0 then
    raise exception 'Ordine della bozza non valido.' using errcode = 'P0042';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('work_drafts:' || v_org::text || ':' || v_user::text, 0));
  delete from work_drafts
  where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope;
  get diagnostics n = row_count;
  if p_writer_id is not null then
    insert into work_draft_discards (organization_id, owner_id, kind, scope, writer_id, seq)
    values (v_org, v_user, p_kind, v_scope, p_writer_id, p_seq)
    on conflict (organization_id, owner_id, kind, scope) do update
      set writer_id = excluded.writer_id,
          seq = case when work_draft_discards.writer_id = excluded.writer_id
                     then greatest(work_draft_discards.seq, excluded.seq) else excluded.seq end,
          discarded_at = now();
  end if;
  return n > 0;
end;
$$;
revoke all on function public.discard_work_draft(text, text, uuid, bigint) from public, anon;
grant execute on function public.discard_work_draft(text, text, uuid, bigint) to authenticated;

-- manutenzione facoltativa (073): anche le lapidi scadute
create or replace function public.purge_expired_work_drafts()
returns integer
language sql
security definer
set search_path = public
as $$
  with d as (delete from work_drafts where updated_at <= now() - interval '7 days' returning 1),
       t as (delete from work_draft_discards where discarded_at <= now() - interval '7 days' returning 1)
  select ((select count(*) from d) + (select count(*) from t))::int;
$$;

-- =============================================================================
-- Rollback (manuale, insieme al rideploy dell'app precedente):
--   drop function public.save_work_draft(text, text, jsonb, text, uuid, uuid, bigint);
--   drop function public.discard_work_draft(text, text, uuid, bigint);
--   riapplicare save_work_draft dalla 075, discard_work_draft dalla 074, purge dalla 073;
--   drop table work_draft_discards;
--   alter table work_drafts drop constraint work_drafts_seq_nonneg, drop column seq, drop column writer_id;
-- =============================================================================
