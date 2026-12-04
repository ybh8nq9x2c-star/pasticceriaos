-- =============================================================================
-- whatsapp_channel.test.sql — migration 088 (canale WhatsApp, ADR 014).
--   1) senza claim (sito): il titolare aggiunge un fornitore come prima;
--   2) con il claim del canale: INSERT/UPDATE/DELETE su suppliers → P0260,
--      anche da una funzione SECURITY DEFINER richiamata indirettamente;
--   3) con il claim del canale: impostazioni → P0261 (organizzazione, ruoli,
--      settimana tipo, soglia minima, cassa) mentre un movimento di magazzino
--      passa e la proiezione della giacenza si aggiorna;
--   4) collegamento: ogni membro per sé (089), mai dal canale; codice sbagliato, scaduto,
--      giusto; mittente già collegato altrove; revoca che invalida le proposte;
--   5) le tabelle del canale non sono leggibili né scrivibili dal client.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '88000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'wa-owner-a@example.test'),
  ('00000000-0000-0000-0000-000000000000', '88000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'wa-baker-a@example.test'),
  ('00000000-0000-0000-0000-000000000000', '88000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'wa-owner-b@example.test');
insert into organizations (id, name, slug, account_type) values
  ('88000000-1111-4000-8000-00000000000a', 'WA Org A', 'wa-org-a', 'customer'),
  ('88000000-1111-4000-8000-00000000000b', 'WA Org B', 'wa-org-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('88000000-1111-4000-8000-00000000000a', '88000000-0000-4000-8000-0000000000a1', 'owner'),
  ('88000000-1111-4000-8000-00000000000a', '88000000-0000-4000-8000-0000000000a2', 'baker'),
  ('88000000-1111-4000-8000-00000000000b', '88000000-0000-4000-8000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('88000000-2222-4000-8000-0000000000a1', '88000000-1111-4000-8000-00000000000a', 'Bianchi WA', 'bianchi-wa@example.test');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('88000000-3333-4000-8000-0000000000a1', '88000000-1111-4000-8000-00000000000a', '88000000-2222-4000-8000-0000000000a1', 'Burro WA', 'kg');
insert into recipes (id, organization_id, name, base_portions) values
  ('88000000-4444-4000-8000-0000000000a1', '88000000-1111-4000-8000-00000000000a', 'Brioche WA', 12);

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

-- Funzione definer «di servizio» che creerebbe un fornitore: simula un ramo
-- indiretto (import, ricezione marketplace) richiamato durante un'azione del canale.
create or replace function public.wa_test_indirect_supplier(p_org uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  insert into suppliers (organization_id, name, email) values (p_org, 'Creato di nascosto', 'nascosto@example.test') returning id into v;
  return v;
end; $$;
grant execute on function public.wa_test_indirect_supplier(uuid) to authenticated;

-- 1) dal sito (nessun claim di canale) il fornitore si crea come prima
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1');
insert into suppliers (organization_id, name, email) values ('88000000-1111-4000-8000-00000000000a', 'Rossi dal sito', 'rossi-sito@example.test');
reset role;
do $$ begin
  assert (select count(*) from suppliers where organization_id = '88000000-1111-4000-8000-00000000000a') = 2,
    '088-1 dal sito il fornitore si aggiunge';
  assert public.request_channel() is null, '088-1b senza claim nessun canale';
end $$;

-- 2) dal canale: zero nuovi fornitori, in ogni forma
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1', 'whatsapp');
do $$ begin assert public.request_channel() = 'whatsapp', '088-2 il claim dichiara il canale'; end $$;
select pg_temp.expect_error($q$insert into suppliers (organization_id, name, email) values ('88000000-1111-4000-8000-00000000000a', 'Rossi da WhatsApp', 'rossi-wa@example.test')$q$, array['P0260'], '088-2a insert diretto');
select pg_temp.expect_error($q$update suppliers set name = 'Bianchi rinominato' where id = '88000000-2222-4000-8000-0000000000a1'$q$, array['P0260'], '088-2b update');
select pg_temp.expect_error($q$delete from suppliers where id = '88000000-2222-4000-8000-0000000000a1'$q$, array['P0260'], '088-2c delete');
select pg_temp.expect_error($q$select public.wa_test_indirect_supplier('88000000-1111-4000-8000-00000000000a')$q$, array['P0260'], '088-2d ramo indiretto definer');
reset role;
do $$ begin
  assert (select count(*) from suppliers where organization_id = '88000000-1111-4000-8000-00000000000a') = 2,
    '088-2e dal canale zero nuovi fornitori';
  assert (select name from suppliers where id = '88000000-2222-4000-8000-0000000000a1') = 'Bianchi WA', '088-2f nome invariato';
end $$;

-- 3) dal canale: impostazioni chiuse, operazioni quotidiane aperte
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1', 'whatsapp');
select pg_temp.expect_error($q$update organizations set name = 'Altro nome' where id = '88000000-1111-4000-8000-00000000000a'$q$, array['P0261'], '088-3a dati organizzazione');
-- Dalla 095 i ruoli si cambiano solo con team_member_set_role: dal canale resta P0261, e l'UPDATE diretto non è concesso a nessuno.
select pg_temp.expect_error($q$select public.team_member_set_role('88000000-0000-4000-8000-0000000000a2', 'owner')$q$, array['P0261'], '088-3b ruoli');
select pg_temp.expect_error($q$update org_members set role = 'owner' where user_id = '88000000-0000-4000-8000-0000000000a2'$q$, array['42501'], '088-3b-bis ruoli, scrittura diretta');
select pg_temp.expect_error($q$insert into production_template_items (organization_id, weekday, recipe_id, batch_count) values ('88000000-1111-4000-8000-00000000000a', 1, '88000000-4444-4000-8000-0000000000a1', 2)$q$, array['P0261'], '088-3c settimana tipo');
select pg_temp.expect_error($q$select public.whatsapp_link_start(repeat('a', 64))$q$, array['P0261'], '088-3d collegamento dal canale');
select pg_temp.expect_error($q$select public.whatsapp_link_revoke()$q$, array['P0261'], '088-3e revoca dal canale');
-- un movimento di magazzino dal canale passa dal registro e aggiorna la proiezione
select public.record_inventory_movement('88000000-3333-4000-8000-0000000000a1', 'initial_stock', 10, 'kg', 'Carico di prova');
select pg_temp.expect_error($q$update inventory_levels set min_threshold = 5 where ingredient_product_id = '88000000-3333-4000-8000-0000000000a1'$q$, array['P0261'], '088-3f soglia minima');
reset role;
do $$ begin
  assert (select current_quantity from inventory_levels where ingredient_product_id = '88000000-3333-4000-8000-0000000000a1') = 10,
    '088-3g il movimento dal canale aggiorna la giacenza via trigger';
  assert (select name from organizations where id = '88000000-1111-4000-8000-00000000000a') = 'WA Org A', '088-3h organizzazione invariata';
  assert (select role::text from org_members where user_id = '88000000-0000-4000-8000-0000000000a2') = 'baker', '088-3i ruolo invariato';
  assert (select count(*) from production_template_items where organization_id = '88000000-1111-4000-8000-00000000000a') = 0, '088-3l settimana tipo invariata';
end $$;
-- dal sito la soglia si cambia come prima
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1');
update inventory_levels set min_threshold = 5 where ingredient_product_id = '88000000-3333-4000-8000-0000000000a1';
reset role;
do $$ begin
  assert (select min_threshold from inventory_levels where ingredient_product_id = '88000000-3333-4000-8000-0000000000a1') = 5, '088-3m soglia dal sito';
end $$;

-- 4) collegamento
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a2');
-- 089 (ADR 015): ogni membro collega il PROPRIO numero. Il baker avvia e ritira il suo collegamento.
select public.whatsapp_link_start(repeat('b', 64));
select public.whatsapp_link_revoke();
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.whatsapp_link_start('non-un-hash')$q$, array['P0262'], '088-4b hash non valido');
select public.whatsapp_link_start(repeat('c', 64));
do $$ begin
  assert (public.whatsapp_link_status() ->> 'status') = 'pending', '088-4c stato pending';
  assert not (public.whatsapp_link_status() ? 'code_hash'), '088-4d lo stato non espone l''hash';
end $$;
-- 5) nessun accesso diretto del client alle tabelle del canale
select pg_temp.expect_error($q$select count(*) from whatsapp_links$q$, array['42501'], '088-5a links non leggibili');
select pg_temp.expect_error($q$select count(*) from whatsapp_proposals$q$, array['42501'], '088-5b proposte non leggibili');
select pg_temp.expect_error($q$insert into whatsapp_events (wamid, kind) values ('wamid.x', 'text')$q$, array['42501'], '088-5c eventi non scrivibili');
select pg_temp.expect_error($q$select public.whatsapp_link_claim(repeat('c', 64), 'IT.1', null, 'pn', 'x')$q$, array['42501'], '088-5d claim solo service role');
reset role;

do $$
declare r jsonb; v_link uuid;
begin
  r := public.whatsapp_link_claim(repeat('d', 64), 'IT.1000', '393330000001', 'pn-1', '•••• 0001');
  assert r ->> 'outcome' = 'unknown_code', '088-4e codice sconosciuto: ' || r::text;
  r := public.whatsapp_link_claim(repeat('c', 64), null, null, 'pn-1', null);
  assert r ->> 'outcome' = 'no_identity', '088-4f mittente senza identità';
  r := public.whatsapp_link_claim(repeat('c', 64), 'IT.1000', null, 'pn-1', 'Profilo A');
  assert r ->> 'outcome' = 'linked', '088-4g collegato con il solo BSUID: ' || r::text;
  assert (r ->> 'organization_id')::uuid = '88000000-1111-4000-8000-00000000000a', '088-4h organizzazione del titolare';
  v_link := (r ->> 'link_id')::uuid;
  r := public.whatsapp_link_claim(repeat('c', 64), 'IT.2000', null, 'pn-1', 'Altro');
  assert r ->> 'outcome' = 'unknown_code', '088-4i il codice vale una volta sola';
  assert (select status = 'active' and code_hash is null and wa_phone is null from whatsapp_links where id = v_link), '088-4l link attivo senza hash';

  -- proposta aperta del mittente collegato
  insert into whatsapp_proposals (organization_id, link_id, user_id, kind, action_id, summary, expires_at)
  values ('88000000-1111-4000-8000-00000000000a', v_link, '88000000-0000-4000-8000-0000000000a1', 'write',
          'production.plan_create', 'Piano di prova', now() + interval '15 minutes');
end $$;

-- un secondo titolare prova a collegare lo stesso mittente
select pg_temp.act_as('88000000-0000-4000-8000-0000000000b1');
select public.whatsapp_link_start(repeat('e', 64));
reset role;
do $$
declare r jsonb;
begin
  r := public.whatsapp_link_claim(repeat('e', 64), 'IT.1000', null, 'pn-1', 'Profilo A');
  assert r ->> 'outcome' = 'sender_already_linked', '088-4m mittente già collegato a un''altra pasticceria: ' || r::text;
  -- codice scaduto
  update whatsapp_links set code_expires_at = now() - interval '1 minute' where code_hash = repeat('e', 64);
  r := public.whatsapp_link_claim(repeat('e', 64), 'IT.3000', null, 'pn-1', 'Profilo B');
  assert r ->> 'outcome' = 'expired_code', '088-4n codice scaduto: ' || r::text;
end $$;

-- il titolare A non può avviare un secondo collegamento finché il primo è attivo
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.whatsapp_link_start(repeat('f', 64))$q$, array['P0262'], '088-4o già collegato');
-- revoca dal sito: link revocato e proposte aperte invalidate insieme
select public.whatsapp_link_revoke();
do $$ begin assert (public.whatsapp_link_status() ->> 'status') = 'none', '088-4p dopo la revoca nessun collegamento'; end $$;
reset role;
do $$ begin
  assert (select count(*) from whatsapp_links where user_id = '88000000-0000-4000-8000-0000000000a1' and status = 'active') = 0, '088-4q link revocato';
  assert (select status from whatsapp_proposals where organization_id = '88000000-1111-4000-8000-00000000000a') = 'revoked',
    '088-4r la revoca invalida le proposte aperte';
end $$;

-- 089 (ADR 015): chi è stato declassato resta membro e collega il proprio numero, con il ruolo che ha ora.
-- Chi non è più membro non collega: reduction_commands_count.test.sql (089-6c).
select pg_temp.act_as('88000000-0000-4000-8000-0000000000a1');
select public.whatsapp_link_start(repeat('9', 64));
reset role;
update org_members set role = 'baker' where user_id = '88000000-0000-4000-8000-0000000000a1';
do $$
declare r jsonb;
begin
  r := public.whatsapp_link_claim(repeat('9', 64), 'IT.1000', null, 'pn-1', 'Profilo A');
  assert r ->> 'outcome' = 'linked', '088-4s declassato a baker: collega come baker: ' || r::text;
end $$;

rollback;
