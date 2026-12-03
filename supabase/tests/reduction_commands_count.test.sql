-- =============================================================================
-- reduction_commands_count.test.sql — migration 089 (Reduction System R1).
--   1) conteggio con saldo visto: 2.000 g → contati 2.500 g = un movimento da +500 g;
--   2) secondo conteggio partito dallo stesso saldo vecchio: rifiutato (P0271), saldo fermo
--      (audit §4: prima finiva a 3.000 g);
--   3) stessa chiave, stesso contenuto: esito registrato, nessun secondo movimento;
--   4) stessa chiave, contenuto diverso: conflitto (P0270);
--   5) unità convertita (kg su prodotto in g), viewer rifiutato (P0050), altra organizzazione (P0045);
--   6) canale: un baker avvia e completa il collegamento del proprio numero.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '89000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r1-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '89000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'r1-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '89000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'r1-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '89000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'r1-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('89000000-1111-4000-8000-00000000000a', 'R1 Org', 'r1-org', 'customer'),
  ('89000000-1111-4000-8000-00000000000b', 'R1 Altra', 'r1-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('89000000-1111-4000-8000-00000000000a', '89000000-0000-4000-8000-0000000000a1', 'owner'),
  ('89000000-1111-4000-8000-00000000000a', '89000000-0000-4000-8000-0000000000a2', 'baker'),
  ('89000000-1111-4000-8000-00000000000a', '89000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('89000000-1111-4000-8000-00000000000b', '89000000-0000-4000-8000-0000000000b1', 'owner');
insert into ingredient_products (id, organization_id, name, unit) values
  ('89000000-2222-4000-8000-0000000000a1', '89000000-1111-4000-8000-00000000000a', 'Mandorle R1', 'g'),
  ('89000000-2222-4000-8000-0000000000b1', '89000000-1111-4000-8000-00000000000b', 'Mandorle Altra', 'g');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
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
create or replace function pg_temp.balance() returns numeric language sql as $$
  select coalesce((select current_quantity from public.inventory_levels
    where ingredient_product_id = '89000000-2222-4000-8000-0000000000a1'), 0);
$$;
create or replace function pg_temp.moves() returns bigint language sql as $$
  select count(*) from public.inventory_movements where ingredient_product_id = '89000000-2222-4000-8000-0000000000a1';
$$;

select pg_temp.act_as('89000000-0000-4000-8000-0000000000a1');
select public.record_inventory_movement('89000000-2222-4000-8000-0000000000a1', 'initial_stock', 2000, 'g', 'carico iniziale');

-- 1) il baker conta 2.500 g avendo visto 2.000 g
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a2');
create temp table r1_out (label text primary key, result jsonb);
grant all on r1_out to authenticated;
insert into r1_out select 'first', public.record_inventory_count(
  '89000000-2222-4000-8000-0000000000a1', 2500, 'g', 2000, '89000000-9999-4000-8000-000000000001');
reset role;
do $$ begin
  assert pg_temp.balance() = 2500, '089-1a saldo a 2.500 g';
  assert pg_temp.moves() = 2, '089-1b un solo movimento di rettifica';
  assert (select (result->>'delta')::numeric = 500 and (result->>'previous')::numeric = 2000
            and (result->>'replayed')::boolean = false from r1_out where label = 'first'), '089-1c esito con prima, delta e non ripetuto';
  assert (select qty_before = 2000 and qty_after = 2500 and movement_type = 'manual_adjustment'
            from inventory_movements where id = (select (result->>'movement_id')::uuid from r1_out where label = 'first')),
    '089-1d movimento con prima e dopo';
end $$;

-- 2) un secondo conteggio partito dallo stesso saldo vecchio (2.000 g): non si applica
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.record_inventory_count(
  '89000000-2222-4000-8000-0000000000a1', 2500, 'g', 2000, '89000000-9999-4000-8000-000000000002')$q$,
  array['P0271'], '089-2 saldo cambiato');
reset role;
do $$ begin
  assert pg_temp.balance() = 2500, '089-2a il saldo NON arriva a 3.000 g';
  assert pg_temp.moves() = 2, '089-2b nessun movimento dal conteggio respinto';
  assert not exists (select 1 from command_keys where request_key = '89000000-9999-4000-8000-000000000002'), '089-2c nessun esito registrato';
end $$;

-- 3) stessa chiave e stesso contenuto: l'esito di prima
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a2');
insert into r1_out select 'replay', public.record_inventory_count(
  '89000000-2222-4000-8000-0000000000a1', 2500, 'g', 2000, '89000000-9999-4000-8000-000000000001');
-- 4) stessa chiave, contenuto diverso: conflitto
select pg_temp.expect_error($q$select public.record_inventory_count(
  '89000000-2222-4000-8000-0000000000a1', 2600, 'g', 2000, '89000000-9999-4000-8000-000000000001')$q$,
  array['P0270'], '089-4 chiave riusata con dati diversi');
reset role;
do $$ begin
  assert pg_temp.moves() = 2, '089-3a la ripetizione non scrive movimenti';
  assert (select (result->>'replayed')::boolean and result->>'movement_id' = (select result->>'movement_id' from r1_out where label = 'first')
            from r1_out where label = 'replay'), '089-3b stesso movimento, marcato come ripetuto';
end $$;

-- 5) conversione, conteggio uguale al saldo, permessi e confine dell'organizzazione
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a2');
insert into r1_out select 'kg', public.record_inventory_count('89000000-2222-4000-8000-0000000000a1', 3, 'kg', 2.5, null);
insert into r1_out select 'same', public.record_inventory_count('89000000-2222-4000-8000-0000000000a1', 3000, 'g', null, null);
select pg_temp.expect_error($q$select public.record_inventory_count('89000000-2222-4000-8000-0000000000a1', 1, 'pz', null, null)$q$,
  array['P0212'], '089-5 unità incompatibile');
select pg_temp.expect_error($q$select public.record_inventory_count('89000000-2222-4000-8000-0000000000b1', 10, 'g', null, null)$q$,
  array['P0045'], '089-5 prodotto di un''altra organizzazione');
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.record_inventory_count('89000000-2222-4000-8000-0000000000a1', 10, 'g', null, null)$q$,
  array['P0050'], '089-5 viewer');
reset role;
do $$ begin
  assert pg_temp.balance() = 3000, '089-5a 3 kg contati = 3.000 g';
  assert pg_temp.moves() = 3, '089-5b il conteggio uguale al saldo non scrive un movimento';
  assert (select (result->>'delta')::numeric = 0 and result->>'movement_id' is null from r1_out where label = 'same'), '089-5c delta zero dichiarato';
end $$;

-- 6) canale: il baker collega il proprio numero
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a2');
select public.whatsapp_link_start(repeat('a', 64));
reset role;
do $$
declare v jsonb;
begin
  v := public.whatsapp_link_claim(repeat('a', 64), 'wa-baker-r1', '', 'pn-test', '•••• 0001');
  assert v->>'outcome' = 'linked', format('089-6a collegamento del baker: %s', v);
  assert (select status = 'active' and user_id = '89000000-0000-4000-8000-0000000000a2' from whatsapp_links where id = (v->>'link_id')::uuid),
    '089-6b collegamento attivo sull''utente che lo ha avviato';
end $$;
-- chi non fa più parte dell'organizzazione non completa il collegamento
select pg_temp.act_as('89000000-0000-4000-8000-0000000000a3');
select public.whatsapp_link_start(repeat('b', 64));
reset role;
delete from org_members where user_id = '89000000-0000-4000-8000-0000000000a3';
do $$ begin
  assert public.whatsapp_link_claim(repeat('b', 64), 'wa-viewer-r1', '', 'pn-test', '•••• 0002')->>'outcome' = 'not_member', '089-6c non più membro';
end $$;

rollback;
