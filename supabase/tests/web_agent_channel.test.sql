-- =============================================================================
-- web_agent_channel.test.sql — migration 101 (l'agente del sito come canale `web`).
--   1) il collegamento `web` nasce dal server (service role) con l'identità dell'utente: `web:<user_id>`;
--      un'altra identità, un numero o l'identità di un altro utente sono rifiutati (23514);
--   2) un'identità `web:` non entra in un collegamento WhatsApp o Telegram;
--   3) una persona ha un solo collegamento `web` aperto, accanto a quelli degli altri canali;
--   4) il client non apre, non legge e non prende un collegamento `web`: né dalle tabelle né con un codice;
--   5) la rimozione del membro chiude anche la chat del sito e ne revoca le proposte aperte (trigger della 095);
--   6) il bucket `agent-media` è privato e senza policy: il client non legge e non carica.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '10000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'wa101-owner@example.test'),
  ('00000000-0000-0000-0000-000000000000', '10000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'wa101-baker@example.test');
insert into organizations (id, name, slug, account_type) values
  ('10000000-1111-4000-8000-00000000000a', 'WA101 Org', 'wa101-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'owner'),
  ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a2', 'baker');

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

-- 1) nasce dal server, con l'identità dell'utente
insert into whatsapp_links (id, organization_id, user_id, channel, status, wa_user_id, phone_number_id, display_hint, verified_at)
values ('10000000-2222-4000-8000-0000000000b2', '10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a2',
        'web', 'active', 'web:10000000-0000-4000-8000-0000000000a2', 'web', 'Sito', now());
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'web', 'active', 'web:10000000-0000-4000-8000-0000000000a2', 'web', now())$q$,
  array['23514'], '101-1a identità web di un altro utente');
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'web', 'active', 'web:chiunque', 'web', now())$q$,
  array['23514'], '101-1b identità web inventata');
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, wa_phone, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'web', 'active', 'web:10000000-0000-4000-8000-0000000000a1', '393330001000', 'web', now())$q$,
  array['23514'], '101-1c un collegamento web non ha numero');
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'sms', 'active', 'x', 'x', now())$q$,
  array['23514'], '101-1d canale inventato');

-- 2) l'identità web non entra negli altri canali
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'whatsapp', 'active', 'web:10000000-0000-4000-8000-0000000000a1', 'pn', now())$q$,
  array['23514'], '101-2a identità web in un collegamento WhatsApp');
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'telegram', 'active', 'web:10000000-0000-4000-8000-0000000000a1', 'telegram', now())$q$,
  array['23514'], '101-2b identità web in un collegamento Telegram');

-- 3) uno solo aperto per persona, accanto agli altri canali
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a2', 'web', 'active', 'web:10000000-0000-4000-8000-0000000000a2', 'web', now())$q$,
  array['23505'], '101-3a secondo collegamento web aperto della stessa persona');
insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a2', 'telegram', 'active', 'telegram:100100', 'telegram', now());
do $$ begin
  assert (select count(*) from whatsapp_links where user_id = '10000000-0000-4000-8000-0000000000a2' and status = 'active') = 2,
    '101-3b web e Telegram convivono';
end $$;

-- 4) il client non lo apre, non lo legge, non lo prende con un codice
select pg_temp.act_as('10000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'web', 'active', 'web:10000000-0000-4000-8000-0000000000a1', 'web', now())$q$,
  array['42501'], '101-4a il client non apre un collegamento web');
select pg_temp.expect_error($q$select public.channel_link_start('web', repeat('a', 64))$q$, array['P0262'], '101-4b nessun codice per il canale web');
select pg_temp.expect_error($q$select public.channel_link_revoke('web')$q$, array['P0262'], '101-4c la revoca con codice non conosce il canale web');
select pg_temp.expect_error($q$select count(*) from whatsapp_events$q$, array['42501'], '101-4d il client non legge gli eventi della conversazione');
select pg_temp.expect_error($q$select count(*) from whatsapp_links$q$, array['42501'], '101-4d-bis né i collegamenti');
reset role;
-- Nessun collegamento web «in attesa» con un codice può esistere, quindi nessun codice lo prende.
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, code_hash, code_expires_at)
     values ('10000000-1111-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a1', 'web', 'pending', repeat('a', 64), now() + interval '10 minutes')$q$,
  array['23514'], '101-4e collegamento web in attesa di un codice');
do $$
declare r jsonb;
begin
  r := public.channel_link_claim('telegram', repeat('a', 64), 'web:10000000-0000-4000-8000-0000000000a1', null, 'web', 'x');
  assert r ->> 'outcome' <> 'linked', '101-4f un''identità web non si collega con un codice: ' || r::text;
end $$;

-- 5) rimozione del membro: la chat del sito si chiude, le proposte aperte si revocano
insert into whatsapp_proposals (id, organization_id, link_id, user_id, kind, action_id, payload, summary, status, expires_at)
values ('10000000-3333-4000-8000-0000000000c1', '10000000-1111-4000-8000-00000000000a', '10000000-2222-4000-8000-0000000000b2',
        '10000000-0000-4000-8000-0000000000a2', 'write', 'production.plan_set', '{}'::jsonb, 'Piano di domani', 'open', now() + interval '10 minutes');
delete from org_members where user_id = '10000000-0000-4000-8000-0000000000a2';
do $$ begin
  assert (select status = 'revoked' and revoked_reason = 'member_removed' from whatsapp_links where id = '10000000-2222-4000-8000-0000000000b2'),
    '101-5a la chat del sito di chi è stato rimosso è chiusa';
  assert (select status from whatsapp_proposals where id = '10000000-3333-4000-8000-0000000000c1') = 'revoked', '101-5b proposta aperta revocata';
  assert (select count(*) from whatsapp_links where user_id = '10000000-0000-4000-8000-0000000000a2' and status = 'active') = 0,
    '101-5c nessun collegamento resta attivo, su nessun canale';
end $$;

-- 6) bucket dei file dell'agente: privato, senza policy
do $$ begin
  assert (select public = false and file_size_limit = 10485760 from storage.buckets where id = 'agent-media'), '101-6a bucket privato, 10 MB';
  assert (select allowed_mime_types @> array['application/pdf','image/jpeg','image/png','image/webp','audio/ogg'] from storage.buckets where id = 'agent-media'),
    '101-6b tipi ammessi';
  assert not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                      and (coalesce(qual, '') like '%agent-media%' or coalesce(with_check, '') like '%agent-media%')), '101-6c nessuna policy sul bucket';
end $$;
insert into storage.objects (bucket_id, name, owner) values ('agent-media', '10000000-1111-4000-8000-00000000000a/x/file.pdf', null);
select pg_temp.act_as('10000000-0000-4000-8000-0000000000a1');
do $$ begin
  assert (select count(*) from storage.objects where bucket_id = 'agent-media') = 0, '101-6d il client non vede i file dell''agente';
end $$;
select pg_temp.expect_error(
  $q$insert into storage.objects (bucket_id, name) values ('agent-media', '10000000-1111-4000-8000-00000000000a/y/file.pdf')$q$,
  array['42501'], '101-6e il client non carica nel bucket dell''agente');
reset role;

rollback;
