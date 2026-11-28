-- =============================================================================
-- 073_work_drafts_last_line.sql  (V7 — ADR 011 approvato il 2026-11-28:
-- D1 = A, D2 = C, D3 = B, D4 = B)
--
-- D2 = C — bozze sul server SOLO per il piano di produzione e la revisione
--   dell'import ricette (vendita, carrello e chiusura banco restano sul
--   dispositivo, V5). Tabella `work_drafts`:
--     * una bozza per (organizzazione, proprietario, tipo, ambito);
--     * scrittura SOLO dalle RPC `save_work_draft` / `discard_work_draft`
--       (SECURITY DEFINER): il proprietario è sempre auth.uid(), quindi nessuno
--       può sovrascrivere o scartare la bozza di un altro;
--     * payload = oggetto JSON (già validato dallo schema Zod del form lato app),
--       limite 256 KB anche qui;
--     * `request_key` (ADR 008) conservata tra un salvataggio e l'altro;
--     * la bozza NON muove magazzino né banco: è solo testo del form.
-- D3 = B — lettura per tutta l'organizzazione (RLS per org, nessuna regola per
--   ruolo: il contesto Laboratorio/Banco/Titolare è solo una vista).
-- Scadenza 7 giorni: le bozze scadute NON sono visibili (policy di lettura) e
--   vengono cancellate da `save_work_draft` (pulizia dell'org a ogni salvataggio)
--   e da `purge_expired_work_drafts()`. Nessun job pg_cron: niente URL né
--   segreti da configurare (cfr. 071) e nessuna finestra in cui una bozza scaduta
--   si vede ancora.
-- D4 = B — `purchase_receipts.last_line_id` + `last_line_at`: l'ultima riga
--   modificata del ricevimento, aggiornata con l'ultimo salvataggio. FK composita
--   (riga, ricevimento) ⇒ la riga deve appartenere a QUEL ricevimento; se la
--   riga viene cancellata il riferimento torna nullo.
--
-- Additiva e reversibile (rollback in fondo).
-- =============================================================================

-- ── D2/D3: bozze sul server ──────────────────────────────────────────────────
create table if not exists work_drafts (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  owner_id        uuid not null references auth.users(id) on delete cascade,
  kind            text not null,
  scope           text not null default '',
  payload         jsonb not null,
  open_row        text,
  request_key     uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint work_drafts_kind_check check (kind in ('plan', 'recipe-import')),
  constraint work_drafts_scope_len check (char_length(scope) <= 100),
  constraint work_drafts_open_row_len check (open_row is null or char_length(open_row) <= 200),
  constraint work_drafts_payload_object check (jsonb_typeof(payload) = 'object'),
  constraint work_drafts_payload_size check (octet_length(payload::text) <= 262144),
  constraint work_drafts_one_per_owner unique (organization_id, owner_id, kind, scope)
);

comment on table work_drafts is
  'ADR 011 (073): bozze sul server del piano di produzione e della revisione import. Lette da tutta l''org (RLS), scritte solo dal proprietario via RPC. Scadono dopo 7 giorni. Non muovono magazzino né banco.';

create index if not exists idx_work_drafts_org_updated on work_drafts (organization_id, updated_at desc);

alter table work_drafts enable row level security;
revoke all on table work_drafts from anon, authenticated;
grant select on table work_drafts to authenticated;

drop policy if exists work_drafts_select_org on work_drafts;
create policy work_drafts_select_org on work_drafts
  for select to authenticated
  using (
    organization_id = public.current_organization_id()
    and updated_at > now() - interval '7 days'
  );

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
  v_user uuid := auth.uid();
  v_org  uuid := public.current_organization_id();
  v_role org_role;
  v_row  work_drafts%rowtype;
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
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Bozza non valida.' using errcode = 'P0042';
  end if;
  if octet_length(p_payload::text) > 262144 then
    raise exception 'Bozza troppo grande (massimo 256 KB).' using errcode = 'P0042';
  end if;

  -- pulizia delle scadute dell'organizzazione (nessun job)
  delete from work_drafts where organization_id = v_org and updated_at <= now() - interval '7 days';

  insert into work_drafts (organization_id, owner_id, kind, scope, payload, open_row, request_key)
  values (v_org, v_user, p_kind, coalesce(p_scope, ''), p_payload, nullif(left(p_open_row, 200), ''), p_request_key)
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
  'ADR 011 (073): salva/aggiorna la bozza di chi chiama (proprietario = auth.uid()). Viewer escluso. Conserva request_key.';

create or replace function public.discard_work_draft(p_kind text, p_scope text default '')
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid := public.current_organization_id();
  n int;
begin
  if v_user is null or v_org is null then
    raise exception 'discard_work_draft: utente non autenticato' using errcode = 'P0001';
  end if;
  delete from work_drafts
  where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = coalesce(p_scope, '');
  get diagnostics n = row_count;
  return n > 0;
end;
$$;
revoke all on function public.discard_work_draft(text, text) from public, anon;
grant execute on function public.discard_work_draft(text, text) to authenticated;
comment on function public.discard_work_draft(text, text) is
  'ADR 011 (073): scarta SOLO la propria bozza (proprietario = auth.uid()).';

create or replace function public.purge_expired_work_drafts()
returns integer
language sql
security definer
set search_path = public
as $$
  with d as (delete from work_drafts where updated_at <= now() - interval '7 days' returning 1)
  select count(*)::int from d;
$$;
revoke all on function public.purge_expired_work_drafts() from public, anon, authenticated;
comment on function public.purge_expired_work_drafts() is
  'ADR 011 (073): manutenzione (service role / operatore). Le scadute sono già invisibili per policy.';

-- ── D4: ultima riga del ricevimento sul server ───────────────────────────────
alter table purchase_receipt_lines
  drop constraint if exists purchase_receipt_lines_id_receipt_uq;
alter table purchase_receipt_lines
  add constraint purchase_receipt_lines_id_receipt_uq unique (id, receipt_id);

alter table purchase_receipts add column if not exists last_line_id uuid;
alter table purchase_receipts add column if not exists last_line_at timestamptz;

alter table purchase_receipts drop constraint if exists purchase_receipts_last_line_fk;
alter table purchase_receipts
  add constraint purchase_receipts_last_line_fk
  foreign key (last_line_id, id) references purchase_receipt_lines (id, receipt_id)
  on delete set null (last_line_id);

comment on column purchase_receipts.last_line_id is
  'ADR 011 D4 (073): ultima riga modificata, per «Riprendi dalla riga» da qualsiasi dispositivo. Deve appartenere a questo ricevimento (FK composita).';

-- =============================================================================
-- Rollback (manuale):
--   alter table purchase_receipts drop constraint if exists purchase_receipts_last_line_fk;
--   alter table purchase_receipts drop column if exists last_line_at, drop column if exists last_line_id;
--   alter table purchase_receipt_lines drop constraint if exists purchase_receipt_lines_id_receipt_uq;
--   drop function if exists public.purge_expired_work_drafts();
--   drop function if exists public.discard_work_draft(text, text);
--   drop function if exists public.save_work_draft(text, text, jsonb, text, uuid);
--   drop table if exists work_drafts;
-- =============================================================================
