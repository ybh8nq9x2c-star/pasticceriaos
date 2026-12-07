-- =============================================================================
-- app_drafts_without_link.test.sql — migration 098 (bozze nate nell'app, turno punto 3).
--   1) una proposta di SCRITTURA senza collegamento si registra (service role, come fa il sito dal server);
--   2) una scelta o una domanda senza collegamento no (23514): vivono solo in una chat;
--   3) il client non legge né scrive le proposte, con o senza collegamento (invariato dalla 088);
--   4) la revoca di un collegamento invalida le proposte di quel collegamento, NON la bozza senza chat della
--      stessa persona: chi lavora nell'app senza Telegram non perde nulla;
--   5) «riprendi» lega la bozza con un update condizionato (`link_id is null`): una seconda presa non la sposta;
--   6) indice per le bozze senza chat di una persona.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '98000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'ad-owner@example.test');
insert into organizations (id, name, slug, account_type) values
  ('98000000-1111-4000-8000-00000000000a', 'AD Org', 'ad-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('98000000-1111-4000-8000-00000000000a', '98000000-0000-4000-8000-0000000000a1', 'owner');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

create or replace function pg_temp.expect_error(p_sql text, p_states text[], p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = any(p_states) then return; end if;
    raise exception '[%] atteso SQLSTATE %, ottenuto % (%)', p_label, p_states, sqlstate, sqlerrm;
  end;
  raise exception '[%] lo statement doveva fallire con % ma è passato', p_label, p_states;
end; $$;

-- Collegamento attivo del titolare (avvio dal sito, presa dal canale con il service role).
select pg_temp.act_as('98000000-0000-4000-8000-0000000000a1');
select public.whatsapp_link_start(repeat('a', 64));
reset role;

create temporary table ad_ids (name text primary key, id uuid) on commit drop;
grant all on ad_ids to authenticated;

do $$
declare r jsonb; v_link uuid; v_draft uuid; v_chat uuid;
begin
  r := public.whatsapp_link_claim(repeat('a', 64), 'IT.9801', null, 'pn-98', 'Profilo 98');
  assert r ->> 'outcome' = 'linked', '098-0 collegamento: ' || r::text;
  v_link := (r ->> 'link_id')::uuid;

  -- 1) bozza nata nell'app: nessuna chat
  insert into whatsapp_proposals (organization_id, link_id, user_id, kind, action_id, summary, expires_at)
  values ('98000000-1111-4000-8000-00000000000a', null, '98000000-0000-4000-8000-0000000000a1', 'write',
          'production.plan_check', 'Simulazione dall''app', now() + interval '12 hours')
  returning id into v_draft;
  -- una proposta nata in chat, dello stesso titolare
  insert into whatsapp_proposals (organization_id, link_id, user_id, kind, action_id, summary, expires_at)
  values ('98000000-1111-4000-8000-00000000000a', v_link, '98000000-0000-4000-8000-0000000000a1', 'write',
          'production.plan_check', 'Simulazione in chat', now() + interval '30 minutes')
  returning id into v_chat;
  insert into ad_ids values ('link', v_link), ('draft', v_draft), ('chat', v_chat);
  assert (select link_id is null and revision = 1 and status = 'open' from whatsapp_proposals where id = v_draft), '098-1 bozza senza chat aperta';
end $$;

-- 2) scelta e domanda senza collegamento: rifiutate
select pg_temp.expect_error($q$insert into whatsapp_proposals (organization_id, link_id, user_id, kind, action_id, summary, expires_at)
  values ('98000000-1111-4000-8000-00000000000a', null, '98000000-0000-4000-8000-0000000000a1', 'choice', 'bookings.coverage', 'x', now() + interval '1 hour')$q$,
  array['23514'], '098-2a scelta senza chat');
select pg_temp.expect_error($q$insert into whatsapp_proposals (organization_id, link_id, user_id, kind, action_id, summary, expires_at)
  values ('98000000-1111-4000-8000-00000000000a', null, '98000000-0000-4000-8000-0000000000a1', 'question', 'production.plan_check', 'x', now() + interval '1 hour')$q$,
  array['23514'], '098-2b domanda senza chat');

-- 3) il client non legge né scrive le proposte
select pg_temp.act_as('98000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select count(*) from whatsapp_proposals where link_id is null$q$, array['42501'], '098-3a lettura dal client');
select pg_temp.expect_error($q$insert into whatsapp_proposals (organization_id, link_id, user_id, kind, action_id, summary, expires_at)
  values ('98000000-1111-4000-8000-00000000000a', null, '98000000-0000-4000-8000-0000000000a1', 'write', 'production.plan_check', 'x', now() + interval '1 hour')$q$,
  array['42501'], '098-3b scrittura dal client');
select pg_temp.expect_error($q$update whatsapp_proposals set link_id = null$q$, array['42501'], '098-3c modifica dal client');

-- 4) revoca del collegamento dal sito: la proposta della chat smette di valere, la bozza dell'app no
select public.whatsapp_link_revoke();
reset role;
do $$ begin
  assert (select status from whatsapp_proposals where id = (select id from ad_ids where name = 'chat')) = 'revoked',
    '098-4a la revoca invalida la proposta della chat';
  assert (select status from whatsapp_proposals where id = (select id from ad_ids where name = 'draft')) = 'open',
    '098-4b la bozza nata nell''app resta aperta';
end $$;

-- 5) «riprendi» da una nuova chat: lega la bozza una volta sola
select pg_temp.act_as('98000000-0000-4000-8000-0000000000a1');
select public.whatsapp_link_start(repeat('b', 64));
reset role;
do $$
declare r jsonb; v_new uuid; n integer;
begin
  r := public.whatsapp_link_claim(repeat('b', 64), 'IT.9802', null, 'pn-98', 'Profilo 98 bis');
  assert r ->> 'outcome' = 'linked', '098-5a nuovo collegamento: ' || r::text;
  v_new := (r ->> 'link_id')::uuid;
  update whatsapp_proposals set link_id = v_new, revision = revision + 1, updated_at = now()
   where id = (select id from ad_ids where name = 'draft') and link_id is null and status = 'open' and revision = 1;
  get diagnostics n = row_count;
  assert n = 1, '098-5b la bozza si lega alla chat che la riprende';
  update whatsapp_proposals set link_id = (select id from ad_ids where name = 'link'), revision = revision + 1
   where id = (select id from ad_ids where name = 'draft') and link_id is null;
  get diagnostics n = row_count;
  assert n = 0, '098-5c una seconda presa non la sposta';
  assert (select link_id = v_new and revision = 2 from whatsapp_proposals where id = (select id from ad_ids where name = 'draft')),
    '098-5d legata alla chat nuova, revisione 2';
end $$;

-- 6) indice delle bozze senza chat
do $$ begin
  assert exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'whatsapp_proposals_app_drafts'), '098-6 indice';
  assert (select is_nullable = 'YES' from information_schema.columns where table_schema = 'public' and table_name = 'whatsapp_proposals' and column_name = 'link_id'),
    '098-6b link_id facoltativo';
end $$;

rollback;
