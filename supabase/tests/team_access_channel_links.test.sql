-- =============================================================================
-- team_access_channel_links.test.sql — migration 095 (persone, inviti, collegamenti).
--   1) collegamenti per canale: uno aperto per persona e canale, i due canali
--      convivono, un codice vale solo sul suo canale, un'identità non passa a due
--      persone, tentativi falliti contati nel database, firme 088/089 invariate;
--   2) inviti: solo il titolare, solo collaboratore/sola lettura, monouso, a
--      scadenza, accettati solo dall'email destinataria e verificata, mai da chi
--      è già in un'altra pasticceria, mai dal canale;
--   3) team: solo il titolare e solo nella PROPRIA pasticceria; nessuna scrittura
--      diretta su org_members; mai su sé stessi; ultimo titolare protetto;
--   4) rimozione: collegamenti chiusi, proposte aperte revocate, conferma
--      senza registrazione revocata (153), risposte non consegnate cancellate;
--   5) revoca del collegamento di un membro da parte del titolare;
--   6) tracciabilità senza token, codici o identità del canale.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'team-owner-a@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'team-baker-a@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'team-viewer-a@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'team-owner-b@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000b2', 'authenticated', 'authenticated', 'team-baker-b@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'team-nuova@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000c2', 'authenticated', 'authenticated', 'team-altra@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-4000-8000-0000000000c3', 'authenticated', 'authenticated', 'team-non-verificata@example.test', null);
insert into organizations (id, name, slug, account_type) values
  ('95000000-1111-4000-8000-00000000000a', 'Team Org A', 'team-org-a', 'customer'),
  ('95000000-1111-4000-8000-00000000000b', 'Team Org B', 'team-org-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('95000000-1111-4000-8000-00000000000a', '95000000-0000-4000-8000-0000000000a1', 'owner'),
  ('95000000-1111-4000-8000-00000000000a', '95000000-0000-4000-8000-0000000000a2', 'baker'),
  ('95000000-1111-4000-8000-00000000000a', '95000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('95000000-1111-4000-8000-00000000000b', '95000000-0000-4000-8000-0000000000b1', 'owner'),
  ('95000000-1111-4000-8000-00000000000b', '95000000-0000-4000-8000-0000000000b2', 'baker');

create or replace function pg_temp.act_as(p_uid uuid, p_channel text default null) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',
    (jsonb_build_object('sub', p_uid::text, 'role', 'authenticated')
      || case when p_channel is null then '{}'::jsonb else jsonb_build_object('bakeryos_channel', p_channel) end)::text,
    true);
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

-- ── 1) Collegamenti per canale ───────────────────────────────────────────────
-- La collaboratrice A2 apre un codice per WhatsApp e uno per Telegram: convivono.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2');
select public.channel_link_start('whatsapp', repeat('a', 64));
select public.channel_link_start('telegram', repeat('b', 64));
do $$ begin
  assert (public.channel_link_status('whatsapp') ->> 'status') = 'pending', '095-1a WhatsApp in attesa';
  assert (public.channel_link_status('telegram') ->> 'status') = 'pending', '095-1b Telegram in attesa, senza toccare WhatsApp';
  assert not (public.channel_link_status('telegram') ? 'code_hash'), '095-1c lo stato non espone l''impronta del codice';
end $$;
select pg_temp.expect_error($q$select public.channel_link_start('sms', repeat('c', 64))$q$, array['P0262'], '095-1d canale inventato');
select pg_temp.expect_error($q$select public.channel_link_claim('telegram', repeat('b', 64), 'telegram:1', null, 'telegram', 'x')$q$, array['42501'], '095-1e claim solo service role');
reset role;

do $$
declare r jsonb;
begin
  -- Il codice vale solo sul SUO canale.
  r := public.channel_link_claim('whatsapp', repeat('b', 64), 'IT.5000', null, 'pn-1', 'Profilo');
  assert r ->> 'outcome' = 'unknown_code', '095-1f codice Telegram scritto su WhatsApp: ' || r::text;
  r := public.channel_link_claim('telegram', repeat('a', 64), 'telegram:5000', null, 'telegram', 'Telegram');
  assert r ->> 'outcome' = 'unknown_code', '095-1g codice WhatsApp scritto su Telegram: ' || r::text;
  -- Giusto canale: collegato alla persona e alla pasticceria di chi ha avviato il collegamento.
  r := public.channel_link_claim('telegram', repeat('b', 64), 'telegram:5000', null, 'telegram', 'Telegram •••• 5000');
  assert r ->> 'outcome' = 'linked', '095-1h Telegram collegato: ' || r::text;
  assert (r ->> 'user_id')::uuid = '95000000-0000-4000-8000-0000000000a2', '095-1i collegato alla collaboratrice, non al titolare';
  assert (r ->> 'organization_id')::uuid = '95000000-1111-4000-8000-00000000000a', '095-1l organizzazione di chi ha avviato';
  r := public.channel_link_claim('telegram', repeat('b', 64), 'telegram:5001', null, 'telegram', 'Altro');
  assert r ->> 'outcome' = 'unknown_code', '095-1m il codice vale una volta sola';
  r := public.channel_link_claim('whatsapp', repeat('a', 64), 'IT.5000', '393330005000', 'pn-1', '•••• 5000');
  assert r ->> 'outcome' = 'linked', '095-1n WhatsApp collegato accanto a Telegram: ' || r::text;
  assert (select count(*) from whatsapp_links where user_id = '95000000-0000-4000-8000-0000000000a2' and status = 'active') = 2,
    '095-1o due collegamenti attivi, uno per canale';
  assert (select count(distinct channel) from whatsapp_links where user_id = '95000000-0000-4000-8000-0000000000a2' and status = 'active') = 2,
    '095-1p canali distinti';
end $$;

-- Un secondo collegamento sullo stesso canale: rifiutato finché il primo è attivo.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($q$select public.channel_link_start('telegram', repeat('c', 64))$q$, array['P0262'], '095-1q già collegato su Telegram');
select pg_temp.expect_error($q$select public.whatsapp_link_start(repeat('c', 64))$q$, array['P0262'], '095-1r firma 088 sul canale whatsapp');
reset role;

-- La stessa identità chiesta da un'altra persona: un solo collegamento valido.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000b2');
select public.channel_link_start('telegram', repeat('d', 64));
reset role;
do $$
declare r jsonb;
begin
  r := public.channel_link_claim('telegram', repeat('d', 64), 'telegram:5000', null, 'telegram', 'Telegram');
  assert r ->> 'outcome' = 'sender_already_linked', '095-1s identità già di un''altra persona: ' || r::text;
  assert (select count(*) from whatsapp_links where wa_user_id = 'telegram:5000' and status = 'active') = 1, '095-1t un solo collegamento attivo per identità';
  assert (select user_id from whatsapp_links where wa_user_id = 'telegram:5000' and status = 'active') = '95000000-0000-4000-8000-0000000000a2',
    '095-1u resta della prima persona';
end $$;

-- L'identità porta il segno del suo canale.
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('95000000-1111-4000-8000-00000000000b', '95000000-0000-4000-8000-0000000000b1', 'whatsapp', 'active', 'telegram:7', 'telegram', now())$q$,
  array['23514'], '095-1v identità Telegram in un collegamento WhatsApp');
select pg_temp.expect_error(
  $q$insert into whatsapp_links (organization_id, user_id, channel, status, wa_user_id, phone_number_id, verified_at)
     values ('95000000-1111-4000-8000-00000000000b', '95000000-0000-4000-8000-0000000000b1', 'telegram', 'active', 'IT.7', 'pn', now())$q$,
  array['23514'], '095-1z identità WhatsApp in un collegamento Telegram');

-- Tentativi ripetuti: dopo cinque codici sbagliati il mittente attende, anche con il codice giusto.
do $$
declare r jsonb; i integer;
begin
  for i in 1..5 loop
    r := public.channel_link_claim('telegram', md5(i::text) || md5(i::text), 'telegram:6000', null, 'telegram', 'x');
    assert r ->> 'outcome' = 'unknown_code', '095-1A tentativo ' || i || ': ' || r::text;
  end loop;
  r := public.channel_link_claim('telegram', repeat('d', 64), 'telegram:6000', null, 'telegram', 'x');
  assert r ->> 'outcome' = 'too_many_attempts', '095-1B sesto tentativo fermato anche con il codice giusto: ' || r::text;
  assert (select status from whatsapp_links where code_hash = repeat('d', 64)) = 'pending', '095-1C il codice non è stato consumato';
  assert (select failures from whatsapp_link_attempts
           where sender_key = encode(sha256(convert_to('telegram:telegram:6000', 'UTF8')), 'hex')) = 5, '095-1D cinque tentativi contati per quel mittente';
  assert (select bool_and(sender_key ~ '^[0-9a-f]{64}$') from whatsapp_link_attempts), '095-1D-bis dei mittenti resta solo un''impronta';
  -- Un altro mittente non è toccato; passata la finestra il primo riprova.
  update whatsapp_link_attempts set window_started_at = now() - interval '11 minutes';
  r := public.channel_link_claim('telegram', repeat('d', 64), 'telegram:6000', null, 'telegram', 'Telegram •••• 6000');
  assert r ->> 'outcome' = 'linked', '095-1E dopo la finestra il codice giusto collega: ' || r::text;
  assert not exists (select 1 from whatsapp_link_attempts
                      where sender_key = encode(sha256(convert_to('telegram:telegram:6000', 'UTF8')), 'hex')), '095-1F il collegamento riuscito azzera il conteggio';
end $$;

-- Dal canale non si apre né si chiude un collegamento.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2', 'whatsapp');
select pg_temp.expect_error($q$select public.channel_link_start('telegram', repeat('e', 64))$q$, array['P0261'], '095-1G avvio dal canale');
select pg_temp.expect_error($q$select public.channel_link_revoke('telegram')$q$, array['P0261'], '095-1H revoca dal canale');
reset role;

-- ── 2) Inviti ────────────────────────────────────────────────────────────────
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($q$select public.team_invite_create('team-nuova@example.test', 'baker', repeat('1', 64))$q$, array['P0325'], '095-2a il collaboratore non invita');
select pg_temp.expect_error($q$select public.team_overview()$q$, array['P0325'], '095-2b il collaboratore non vede la gestione del team');
select pg_temp.expect_error($q$select count(*) from org_invites$q$, array['42501'], '095-2c inviti non leggibili dal client');
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1', 'whatsapp');
select pg_temp.expect_error($q$select public.team_invite_create('team-nuova@example.test', 'baker', repeat('1', 64))$q$, array['P0261'], '095-2d invito dal canale');
reset role;

select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.team_invite_create('non-una-email', 'baker', repeat('1', 64))$q$, array['P0320'], '095-2e email non valida');
select pg_temp.expect_error($q$select public.team_invite_create('team-nuova@example.test', 'owner', repeat('1', 64))$q$, array['P0320'], '095-2f un invito non crea titolari');
select pg_temp.expect_error($q$select public.team_invite_create('team-nuova@example.test', 'baker', 'token-in-chiaro')$q$, array['P0320'], '095-2g serve l''impronta, non il token');
select pg_temp.expect_error($q$select public.team_invite_create('TEAM-BAKER-A@example.test', 'viewer', repeat('1', 64))$q$, array['P0324'], '095-2h è già nella pasticceria');
select public.team_invite_create(' Team-Nuova@Example.test ', 'baker', repeat('1', 64));
-- Un secondo invito alla stessa email sostituisce il primo.
select public.team_invite_create('team-nuova@example.test', 'viewer', repeat('2', 64));
select public.team_invite_create('team-altra@example.test', 'baker', repeat('3', 64));
select public.team_invite_create('team-non-verificata@example.test', 'baker', repeat('4', 64));
select public.team_invite_create('team-baker-b@example.test', 'baker', repeat('5', 64));
do $$
declare v jsonb := public.team_overview();
begin
  assert jsonb_array_length(v -> 'members') = 3, '095-2i tre persone nella pasticceria A: ' || v::text;
  assert jsonb_array_length(v -> 'invites') = 4, '095-2l quattro inviti in attesa (il primo è stato sostituito)';
  assert not (v::text like '%' || repeat('2', 64) || '%'), '095-2m la panoramica non espone l''impronta del token';
  assert not (v::text like '%telegram:5000%') and not (v::text like '%393330005000%'), '095-2n né l''identità del canale';
  assert (select jsonb_array_length(m -> 'links') from jsonb_array_elements(v -> 'members') m
           where m ->> 'user_id' = '95000000-0000-4000-8000-0000000000a2') = 2, '095-2o la collaboratrice ha due collegamenti, uno per canale';
  assert (select bool_and(l ->> 'display_hint' is not null and l ? 'channel') from jsonb_array_elements(v -> 'members') m, jsonb_array_elements(m -> 'links') l),
    '095-2o-bis di ogni collegamento solo canale ed etichetta';
end $$;
reset role;
do $$ begin
  assert (select status from org_invites where token_hash = repeat('1', 64)) = 'revoked', '095-2p il primo invito è stato sostituito';
  assert (select email from org_invites where token_hash = repeat('2', 64)) = 'team-nuova@example.test', '095-2q email normalizzata';
end $$;

-- Un altro titolare non vede e non revoca gli inviti della pasticceria A.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000b1');
select pg_temp.expect_error($q$select public.team_invite_revoke('95000000-9999-4000-8000-000000000000')$q$, array['P0320'], '095-2r invito inesistente');
do $$
declare v jsonb := public.team_overview();
begin
  assert jsonb_array_length(v -> 'invites') = 0 and jsonb_array_length(v -> 'members') = 2, '095-2s B vede solo la propria pasticceria: ' || v::text;
end $$;
reset role;
do $$
declare v_id uuid := (select id from org_invites where token_hash = repeat('3', 64));
begin
  perform pg_temp.act_as('95000000-0000-4000-8000-0000000000b1');
  begin
    perform public.team_invite_revoke(v_id);
    raise exception '095-2t il titolare B ha revocato un invito di A';
  exception when sqlstate 'P0320' then null;
  end;
  execute 'reset role';
  assert (select status from org_invites where id = v_id) = 'pending', '095-2u invito di A intatto';
end $$;

-- Persona sbagliata: nessun dettaglio dell'invito e nessuna appartenenza.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000c2');
do $$
declare r jsonb;
begin
  r := public.team_invite_preview(repeat('2', 64));
  assert r = jsonb_build_object('status', 'wrong_account'), '095-2v anteprima a un altro account: nessun dettaglio: ' || r::text;
  r := public.team_invite_accept(repeat('2', 64));
  assert r ->> 'outcome' = 'wrong_account', '095-2z accettato dalla persona sbagliata: ' || r::text;
  r := public.team_invite_accept(repeat('f', 64));
  assert r ->> 'outcome' = 'unknown', '095-2A token inventato: ' || r::text;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from org_members where user_id = '95000000-0000-4000-8000-0000000000c2'), '095-2B nessuna appartenenza creata';
  assert (select status from org_invites where token_hash = repeat('2', 64)) = 'pending', '095-2C l''invito resta in attesa per la persona giusta';
end $$;

-- Email non verificata: non entra.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000c3');
do $$
declare r jsonb := public.team_invite_accept(repeat('4', 64));
begin
  assert r ->> 'outcome' = 'unverified_email', '095-2D email non verificata: ' || r::text;
end $$;
reset role;

-- Chi è già in un'altra pasticceria: messaggio chiaro, nessuna seconda appartenenza.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000b2');
do $$
declare r jsonb;
begin
  r := public.team_invite_preview(repeat('5', 64));
  assert r ->> 'status' = 'already_in_org', '095-2E anteprima: già in un''altra pasticceria: ' || r::text;
  r := public.team_invite_accept(repeat('5', 64));
  assert r ->> 'outcome' = 'already_in_org', '095-2F non accettabile: ' || r::text;
end $$;
reset role;
do $$ begin
  assert (select count(*) from org_members where user_id = '95000000-0000-4000-8000-0000000000b2') = 1, '095-2G una sola appartenenza';
end $$;
select pg_temp.expect_error(
  $q$insert into org_members (organization_id, user_id, role) values ('95000000-1111-4000-8000-00000000000a', '95000000-0000-4000-8000-0000000000b2', 'baker')$q$,
  array['P0329'], '095-2H seconda appartenenza rifiutata anche a livello di tabella');

-- La persona giusta: anteprima con i dettagli, accettazione una volta sola.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000c1');
do $$
declare r jsonb;
begin
  r := public.team_invite_preview(repeat('2', 64));
  assert r ->> 'status' = 'valid' and r ->> 'organization_name' = 'Team Org A' and r ->> 'role' = 'viewer', '095-2I anteprima valida: ' || r::text;
  r := public.team_invite_accept(repeat('1', 64));
  assert r ->> 'outcome' = 'revoked', '095-2L il link sostituito non vale: ' || r::text;
  r := public.team_invite_accept(repeat('2', 64));
  assert r ->> 'outcome' = 'accepted' and r ->> 'role' = 'viewer', '095-2M accettato: ' || r::text;
  r := public.team_invite_accept(repeat('2', 64));
  assert r ->> 'outcome' = 'already_accepted', '095-2N secondo uso dello stesso link: ' || r::text;
end $$;
reset role;
do $$ begin
  assert (select role::text from org_members where user_id = '95000000-0000-4000-8000-0000000000c1'
            and organization_id = '95000000-1111-4000-8000-00000000000a') = 'viewer', '095-2O appartenenza con il ruolo dell''invito';
  assert (select count(*) from org_members where user_id = '95000000-0000-4000-8000-0000000000c1') = 1, '095-2P una sola appartenenza';
  assert (select accepted_by from org_invites where token_hash = repeat('2', 64)) = '95000000-0000-4000-8000-0000000000c1', '095-2Q chi ha accettato';
end $$;

-- Scaduto e revocato.
update org_invites set expires_at = now() - interval '1 minute' where token_hash = repeat('3', 64);
select pg_temp.act_as('95000000-0000-4000-8000-0000000000c2');
do $$
declare r jsonb;
begin
  r := public.team_invite_preview(repeat('3', 64));
  assert r ->> 'status' = 'expired', '095-2R anteprima di un invito scaduto: ' || r::text;
  r := public.team_invite_accept(repeat('3', 64));
  assert r ->> 'outcome' = 'expired', '095-2S invito scaduto: ' || r::text;
end $$;
reset role;
do $$ begin
  assert (select status from org_invites where token_hash = repeat('3', 64)) = 'expired', '095-2T lo stato scaduto resta scritto';
  assert not exists (select 1 from org_members where user_id = '95000000-0000-4000-8000-0000000000c2'), '095-2U nessuna appartenenza';
end $$;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select public.team_invite_create('team-altra@example.test', 'baker', repeat('6', 64));
select public.team_invite_revoke((select (i ->> 'id')::uuid from jsonb_array_elements(public.team_overview() -> 'invites') i where i ->> 'email' = 'team-altra@example.test'));
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000c2');
do $$
declare r jsonb := public.team_invite_accept(repeat('6', 64));
begin
  assert r ->> 'outcome' = 'revoked', '095-2V invito revocato dal titolare: ' || r::text;
end $$;
reset role;

-- ── 3) Team: ruoli e rimozione ───────────────────────────────────────────────
-- Nessuna scrittura diretta, per nessun ruolo.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(
  $q$insert into org_members (organization_id, user_id, role) values ('95000000-1111-4000-8000-00000000000a', '95000000-0000-4000-8000-0000000000c2', 'baker')$q$,
  array['42501'], '095-3a il titolare non aggancia un utente qualunque');
select pg_temp.expect_error($q$update org_members set role = 'owner' where user_id = '95000000-0000-4000-8000-0000000000a2'$q$, array['42501'], '095-3b ruoli non modificabili direttamente');
select pg_temp.expect_error($q$delete from org_members where user_id = '95000000-0000-4000-8000-0000000000a2'$q$, array['42501'], '095-3c membri non eliminabili direttamente');
-- Mai su sé stessi: l'unico titolare non si declassa e non si rimuove.
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000a1', 'baker')$q$, array['P0327'], '095-3d l''unico titolare non si declassa');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000a1')$q$, array['P0327'], '095-3e l''unico titolare non si rimuove');
-- Mai su un'altra pasticceria.
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000b2', 'viewer')$q$, array['P0325'], '095-3f ruolo di una persona di B');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000b2')$q$, array['P0325'], '095-3g rimozione di una persona di B');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000b1')$q$, array['P0325'], '095-3h rimozione del titolare di B');
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000a3', 'baker')$q$, array['P0325'], '095-3i il collaboratore non cambia ruoli');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000a3')$q$, array['P0325'], '095-3l il collaboratore non rimuove');
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000a2', 'owner')$q$, array['P0325'], '095-3m il collaboratore non si promuove');
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1', 'whatsapp');
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000a3', 'baker')$q$, array['P0261'], '095-3n ruoli dal canale');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000a3')$q$, array['P0261'], '095-3o rimozione dal canale');
reset role;
do $$ begin
  assert (select role::text from org_members where user_id = '95000000-0000-4000-8000-0000000000b2') = 'baker'
     and (select role::text from org_members where user_id = '95000000-0000-4000-8000-0000000000a3') = 'viewer'
     and (select role::text from org_members where user_id = '95000000-0000-4000-8000-0000000000a1') = 'owner', '095-3p nulla è cambiato';
end $$;

-- Cambio di ruolo dal titolare; con due titolari uno può declassare l'altro, mai sé stesso.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select public.team_member_set_role('95000000-0000-4000-8000-0000000000a3', 'baker');
select public.team_member_set_role('95000000-0000-4000-8000-0000000000a3', 'owner');
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000a1', 'viewer')$q$, array['P0327'], '095-3q neppure con due titolari ci si declassa da soli');
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a3');
select public.team_member_set_role('95000000-0000-4000-8000-0000000000a1', 'baker');
reset role;
do $$ begin
  assert (select count(*) from org_members where organization_id = '95000000-1111-4000-8000-00000000000a' and role = 'owner') = 1, '095-3r resta un titolare';
end $$;
-- Chi è stato declassato non amministra più.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.team_member_set_role('95000000-0000-4000-8000-0000000000a3', 'baker')$q$, array['P0325'], '095-3s l''ex titolare non declassa l''ultimo titolare');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000a3')$q$, array['P0325'], '095-3t né lo rimuove');
reset role;
-- Ripristino: A1 torna titolare, A3 torna in sola lettura.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a3');
select public.team_member_set_role('95000000-0000-4000-8000-0000000000a1', 'owner');
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select public.team_member_set_role('95000000-0000-4000-8000-0000000000a3', 'viewer');
reset role;

-- ── 4) Rimozione di un membro con collegamenti, proposte e risposte pendenti ─
do $$
declare
  v_tg uuid := (select id from whatsapp_links where wa_user_id = 'telegram:5000' and status = 'active');
  v_wa uuid := (select id from whatsapp_links where wa_user_id = 'IT.5000' and status = 'active');
begin
  insert into whatsapp_events (wamid, link_id, organization_id, kind, status, reply, reply_sent) values
    ('wamid.095.persa', v_wa, '95000000-1111-4000-8000-00000000000a', 'text', 'done', '[{"type":"text","body":"Farina 00: 50 kg in magazzino."}]', false),
    ('wamid.095.consegnata', v_wa, '95000000-1111-4000-8000-00000000000a', 'text', 'done', '[{"type":"text","body":"Già consegnata"}]', true);
  insert into whatsapp_proposals (id, organization_id, link_id, user_id, kind, action_id, summary, status, expires_at) values
    ('95000000-5555-4000-8000-000000000001', '95000000-1111-4000-8000-00000000000a', v_wa, '95000000-0000-4000-8000-0000000000a2', 'write', 'inventory.count', 'Conteggio', 'open', now() + interval '30 minutes'),
    ('95000000-5555-4000-8000-000000000002', '95000000-1111-4000-8000-00000000000a', v_tg, '95000000-0000-4000-8000-0000000000a2', 'write', 'inventory.count', 'Conteggio', 'applying', now() + interval '30 minutes'),
    ('95000000-5555-4000-8000-000000000003', '95000000-1111-4000-8000-00000000000a', v_tg, '95000000-0000-4000-8000-0000000000a2', 'write', 'inventory.count', 'Conteggio', 'applied', now() + interval '30 minutes');
end $$;

select pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
select public.team_member_remove('95000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($q$select public.team_member_remove('95000000-0000-4000-8000-0000000000a2')$q$, array['P0325'], '095-4a già rimosso');
reset role;
do $$ begin
  assert not exists (select 1 from org_members where user_id = '95000000-0000-4000-8000-0000000000a2'), '095-4b appartenenza rimossa';
  assert (select count(*) from whatsapp_links where user_id = '95000000-0000-4000-8000-0000000000a2' and status = 'active') = 0,
    '095-4c nessun collegamento attivo, su nessun canale';
  assert (select count(*) from whatsapp_links where user_id = '95000000-0000-4000-8000-0000000000a2' and revoked_reason = 'member_removed') = 2,
    '095-4d motivo della chiusura scritto';
  assert (select status from whatsapp_proposals where id = '95000000-5555-4000-8000-000000000001') = 'revoked', '095-4e proposta aperta revocata';
  -- La 153 distingue la revoca prima della scrittura da un esito ancora incerto.
  assert exists (
    select 1 from whatsapp_proposals p
     where p.id = '95000000-5555-4000-8000-000000000002'
       and p.status = 'revoked' and p.receipt is null and p.applied_at is null
       and p.error = 'Accesso revocato prima della registrazione.'
       and not exists (
         select 1 from command_keys k
          where k.organization_id = p.organization_id and k.request_key = p.request_key
       )
  ), '095-4f conferma revocata senza registrazione né ricevuta';
  assert (select status from whatsapp_proposals where id = '95000000-5555-4000-8000-000000000003') = 'applied', '095-4g ciò che era registrato resta registrato';
  assert (select reply from whatsapp_events where wamid = 'wamid.095.persa') is null, '095-4h risposta non consegnata cancellata';
  assert (select reply from whatsapp_events where wamid = 'wamid.095.consegnata') is not null, '095-4i la risposta già consegnata resta nello storico';
  -- Gli altri collegamenti della pasticceria non sono toccati.
  assert (select status from whatsapp_links where wa_user_id = 'telegram:6000') = 'active', '095-4l il collegamento di un''altra persona resta attivo';
end $$;

-- Riprova la stessa chiave con l'identità Telegram già rimossa.
select set_config('test.revoked_key', request_key::text, true)
  from whatsapp_proposals where id = '95000000-5555-4000-8000-000000000002';
-- mintChannelJwt mantiene il claim storico per tutte le superfici.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2', 'whatsapp');
select set_config('request.jwt.claims',
  (current_setting('request.jwt.claims')::jsonb || '{"bakeryos_surface":"telegram"}'::jsonb)::text,
  true);
select pg_temp.expect_error($q$
  select public.record_inventory_count(
    '95000000-aaaa-4000-8000-000000000001', 1, 'kg', 0,
    current_setting('test.revoked_key')::uuid
  )
$q$, array['P0043'], '095-4f-bis il vecchio accesso non autorizza il conteggio');
reset role;

-- Chi non è più membro non apre un collegamento; l'identità liberata può collegarsi altrove.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($q$select public.channel_link_start('telegram', repeat('7', 64))$q$, array['P0043', 'P0050'], '095-4m ex membro senza collegamenti');
reset role;
select pg_temp.act_as('95000000-0000-4000-8000-0000000000b1');
select public.channel_link_start('telegram', repeat('8', 64));
reset role;
do $$
declare r jsonb := public.channel_link_claim('telegram', repeat('8', 64), 'telegram:5000', null, 'telegram', 'Telegram •••• 5000');
begin
  assert r ->> 'outcome' = 'linked' and (r ->> 'user_id')::uuid = '95000000-0000-4000-8000-0000000000b1', '095-4n identità liberata, nuovo collegamento di un''altra persona: ' || r::text;
  -- Nessuna proposta e nessuna risposta del vecchio collegamento passa al nuovo.
  assert not exists (select 1 from whatsapp_proposals p where p.link_id = (r ->> 'link_id')::uuid), '095-4o nessuna proposta ereditata';
  assert not exists (select 1 from whatsapp_events e where e.link_id = (r ->> 'link_id')::uuid), '095-4p nessun evento ereditato';
end $$;

-- ── 5) Il titolare chiude il collegamento di un membro ───────────────────────
do $$
declare v_link uuid := (select id from whatsapp_links where wa_user_id = 'telegram:6000' and status = 'active');
begin
  insert into whatsapp_proposals (id, organization_id, link_id, user_id, kind, action_id, summary, status, expires_at) values
    ('95000000-5555-4000-8000-000000000004', '95000000-1111-4000-8000-00000000000b', v_link, '95000000-0000-4000-8000-0000000000b2', 'write', 'inventory.count', 'Conteggio', 'open', now() + interval '30 minutes');
  -- Il titolare di A non chiude un collegamento di B.
  perform pg_temp.act_as('95000000-0000-4000-8000-0000000000a1');
  begin
    perform public.team_member_revoke_link(v_link);
    raise exception '095-5a il titolare A ha chiuso un collegamento di B';
  exception when sqlstate 'P0325' then null;
  end;
  execute 'reset role';
  assert (select status from whatsapp_links where id = v_link) = 'active', '095-5b collegamento di B intatto';
  -- Il collaboratore di B non usa la funzione del titolare.
  perform pg_temp.act_as('95000000-0000-4000-8000-0000000000b2');
  begin
    perform public.team_member_revoke_link(v_link);
    raise exception '095-5c il collaboratore ha usato la revoca del titolare';
  exception when sqlstate 'P0325' then null;
  end;
  execute 'reset role';
  perform pg_temp.act_as('95000000-0000-4000-8000-0000000000b1');
  perform public.team_member_revoke_link(v_link);
  execute 'reset role';
  assert (select status = 'revoked' and revoked_reason = 'owner' from whatsapp_links where id = v_link), '095-5d chiuso dal titolare';
  assert (select status from whatsapp_proposals where id = '95000000-5555-4000-8000-000000000004') = 'revoked', '095-5e proposta aperta revocata';
  assert exists (select 1 from org_members where user_id = '95000000-0000-4000-8000-0000000000b2'), '095-5f la persona resta nella pasticceria';
end $$;
-- La persona ricollega da sé, con la propria sessione.
select pg_temp.act_as('95000000-0000-4000-8000-0000000000b2');
select public.channel_link_start('telegram', repeat('9', 64));
reset role;

-- ── 6) Tracciabilità ─────────────────────────────────────────────────────────
do $$
declare v_all text := (select string_agg(a.action || ' ' || a.metadata::text, E'\n') from audit_logs a
                        where a.org_id in ('95000000-1111-4000-8000-00000000000a', '95000000-1111-4000-8000-00000000000b'));
begin
  assert (select count(*) from audit_logs where org_id = '95000000-1111-4000-8000-00000000000a' and action = 'team.invite_created') = 6, '095-6a inviti creati';
  assert (select count(*) from audit_logs where org_id = '95000000-1111-4000-8000-00000000000a' and action = 'team.invite_revoked') = 1, '095-6b invito revocato';
  assert (select actor_user_id from audit_logs where action = 'team.invite_accepted' and org_id = '95000000-1111-4000-8000-00000000000a')
           = '95000000-0000-4000-8000-0000000000c1', '095-6c accettazione attribuita a chi ha accettato';
  assert (select count(*) from audit_logs where org_id = '95000000-1111-4000-8000-00000000000a' and action = 'team.role_changed') = 5, '095-6d cambi di ruolo';
  assert exists (select 1 from audit_logs where action = 'team.role_changed' and metadata = '{"from":"viewer","to":"baker"}'::jsonb
                   and actor_user_id = '95000000-0000-4000-8000-0000000000a1' and entity_id = '95000000-0000-4000-8000-0000000000a3'), '095-6e chi, su chi, da cosa a cosa';
  assert (select actor_user_id from audit_logs where action = 'team.member_removed' and entity_id = '95000000-0000-4000-8000-0000000000a2')
           = '95000000-0000-4000-8000-0000000000a1', '095-6f rimozione attribuita al titolare';
  assert exists (select 1 from audit_logs where action = 'channel.link_revoked' and metadata ->> 'by' = 'owner'
                   and actor_user_id = '95000000-0000-4000-8000-0000000000b1'), '095-6g revoca del collegamento da parte del titolare';
  assert (select count(*) from audit_logs where action = 'channel.link_verified') >= 4, '095-6h collegamenti verificati';
  assert v_all !~ '[0-9a-f]{64}', '095-6i nessuna impronta di token o codice nel registro';
  assert v_all not like '%telegram:%' and v_all not like '%IT.5000%' and v_all not like '%39333%', '095-6l nessuna identità del canale nel registro';
  assert v_all not like '%@example.test%', '095-6m nessuna email nel registro';
end $$;

rollback;
