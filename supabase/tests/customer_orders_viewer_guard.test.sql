-- =============================================================================
-- customer_orders_viewer_guard.test.sql — migration 103 e confine di lettura (029).
-- Prima suite sulle scritture DIRETTE e sulle letture delle prenotazioni: la
-- creazione via RPC rifiutata al viewer è già in writer_role_tenant_guards (074).
--   A) viewer: LEGGE le prenotazioni della propria pasticceria, le righe e la
--      vista; INSERT, UPDATE e DELETE diretti su `customer_orders` e
--      `customer_order_items` → P0050, su righe che vede; dati intatti dopo;
--   B) baker e owner: le stesse scritture dirette riescono (come fa l'app), la
--      RPC di creazione anche, la cancellazione porta via le righe a cascata;
--   C) isolamento: l'altra pasticceria vede solo le sue, e non tocca quelle di A
--      (zero righe, nessun errore: qui decide la RLS, non il ruolo);
--   D) anon: nessun record da tabelle e vista (errore di permesso o zero righe).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '10300000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r103-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '10300000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'r103-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '10300000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'r103-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '10300000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'r103-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('10300000-1111-4000-8000-00000000000a', 'R103 A', 'r103-a', 'customer'),
  ('10300000-1111-4000-8000-00000000000b', 'R103 B', 'r103-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('10300000-1111-4000-8000-00000000000a', '10300000-0000-4000-8000-0000000000a1', 'owner'),
  ('10300000-1111-4000-8000-00000000000a', '10300000-0000-4000-8000-0000000000a2', 'baker'),
  ('10300000-1111-4000-8000-00000000000a', '10300000-0000-4000-8000-0000000000a3', 'viewer'),
  ('10300000-1111-4000-8000-00000000000b', '10300000-0000-4000-8000-0000000000b1', 'owner');
insert into recipes (id, organization_id, name, base_portions) values
  ('10300000-4444-4000-8000-0000000000a1', '10300000-1111-4000-8000-00000000000a', 'Crostata R103', 8);
-- A1: la prenotazione su cui il viewer prova a scrivere. A2: quella che il baker cancella. B1: dell'altra pasticceria.
insert into customer_orders (id, organization_id, customer_name, customer_phone, pickup_date, notes, status) values
  ('10300000-5555-4000-8000-0000000000a1', '10300000-1111-4000-8000-00000000000a', 'Cliente Finto A1', '000-0001', current_date + 3, 'nota A1', 'pending'),
  ('10300000-5555-4000-8000-0000000000a2', '10300000-1111-4000-8000-00000000000a', 'Cliente Finto A2', null, current_date + 4, null, 'pending'),
  ('10300000-5555-4000-8000-0000000000b1', '10300000-1111-4000-8000-00000000000b', 'Cliente Finto B1', '000-0009', current_date + 3, 'nota B1', 'pending');
insert into customer_order_items (id, customer_order_id, description, quantity) values
  ('10300000-6666-4000-8000-0000000000a1', '10300000-5555-4000-8000-0000000000a1', 'crostata', 2),
  ('10300000-6666-4000-8000-0000000000a2', '10300000-5555-4000-8000-0000000000a2', 'torta', 1),
  ('10300000-6666-4000-8000-0000000000b1', '10300000-5555-4000-8000-0000000000b1', 'pasticcini', 12);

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
-- Per anon: la lettura è negata (42501) oppure non restituisce nulla. Mai una riga.
create or replace function pg_temp.expect_no_rows(p_relation text, p_label text) returns void
language plpgsql as $$
declare n bigint;
begin
  begin
    execute format('select count(*) from %s', p_relation) into n;
  exception when insufficient_privilege then
    return;
  end;
  if n <> 0 then raise exception '[%] % righe lette da %', p_label, n, p_relation; end if;
end; $$;

-- ═══ A) viewer: legge, non scrive ════════════════════════════════════════════
select pg_temp.act_as('10300000-0000-4000-8000-0000000000a3');
do $$ begin
  assert (select count(*) from customer_orders) = 2, '103-A1 il viewer legge le due prenotazioni della sua pasticceria e solo quelle';
  assert (select customer_name from customer_orders where id = '10300000-5555-4000-8000-0000000000a1') = 'Cliente Finto A1', '103-A2 il viewer legge la prenotazione A1';
  assert (select count(*) from customer_order_items) = 2, '103-A3 il viewer legge le righe della sua pasticceria e solo quelle';
  assert (select quantity from customer_order_items where id = '10300000-6666-4000-8000-0000000000a1') = 2, '103-A4 il viewer legge la riga di A1';
  assert (select count(*) from v_customer_orders_upcoming) = 2, '103-A5 la vista mostra al viewer solo le prenotazioni della sua pasticceria';
end $$;
select pg_temp.expect_error($q$insert into customer_orders (organization_id, customer_name, pickup_date) values ('10300000-1111-4000-8000-00000000000a', 'Dal viewer', current_date + 5)$q$, array['P0050'], '103-A6 viewer crea una prenotazione');
select pg_temp.expect_error($q$update customer_orders set status = 'confirmed' where id = '10300000-5555-4000-8000-0000000000a1'$q$, array['P0050'], '103-A7 viewer cambia lo stato');
select pg_temp.expect_error($q$update customer_orders set customer_phone = '999', notes = 'viewer' where id = '10300000-5555-4000-8000-0000000000a1'$q$, array['P0050'], '103-A8 viewer cambia recapito e note');
select pg_temp.expect_error($q$delete from customer_orders where id = '10300000-5555-4000-8000-0000000000a1'$q$, array['P0050'], '103-A9 viewer cancella una prenotazione');
select pg_temp.expect_error($q$insert into customer_order_items (customer_order_id, description, quantity) values ('10300000-5555-4000-8000-0000000000a1', 'dal viewer', 1)$q$, array['P0050'], '103-A10 viewer aggiunge una riga');
select pg_temp.expect_error($q$update customer_order_items set quantity = 9 where id = '10300000-6666-4000-8000-0000000000a1'$q$, array['P0050'], '103-A11 viewer modifica una riga');
select pg_temp.expect_error($q$delete from customer_order_items where id = '10300000-6666-4000-8000-0000000000a1'$q$, array['P0050'], '103-A12 viewer toglie una riga');
reset role;
do $$ begin
  assert (select count(*) from customer_orders where organization_id = '10300000-1111-4000-8000-00000000000a') = 2, '103-A14 nessuna prenotazione creata o cancellata dal viewer';
  assert (select (status::text, customer_phone, notes) = ('pending', '000-0001', 'nota A1') from customer_orders where id = '10300000-5555-4000-8000-0000000000a1'), '103-A15 la prenotazione A1 è com''era';
  assert (select count(*) from customer_order_items where customer_order_id = '10300000-5555-4000-8000-0000000000a1') = 1, '103-A16 le righe di A1 sono quante erano';
  assert (select quantity from customer_order_items where id = '10300000-6666-4000-8000-0000000000a1') = 2, '103-A17 la riga di A1 è com''era';
end $$;

-- ═══ B) baker e owner: le scritture dirette dell'app riescono ════════════════
select pg_temp.act_as('10300000-0000-4000-8000-0000000000a2');  -- baker
do $$
declare v_id uuid; v_new uuid;
begin
  update customer_orders set status = 'confirmed' where id = '10300000-5555-4000-8000-0000000000a1';
  assert (select status from customer_orders where id = '10300000-5555-4000-8000-0000000000a1') = 'confirmed', '103-B1 il baker cambia lo stato (patchStatus dell''app)';
  update customer_order_items set recipe_id = '10300000-4444-4000-8000-0000000000a1' where id = '10300000-6666-4000-8000-0000000000a1';
  assert (select recipe_id from customer_order_items where id = '10300000-6666-4000-8000-0000000000a1') = '10300000-4444-4000-8000-0000000000a1', '103-B2 il baker collega una ricetta alla riga (setItemRecipe dell''app)';
  insert into customer_order_items (customer_order_id, description, quantity) values ('10300000-5555-4000-8000-0000000000a1', 'aggiunta dal baker', 1) returning id into v_new;
  delete from customer_order_items where id = v_new;
  assert not exists (select 1 from customer_order_items where id = v_new), '103-B3 il baker aggiunge e toglie una riga';
  delete from customer_orders where id = '10300000-5555-4000-8000-0000000000a2';
  assert not exists (select 1 from customer_orders where id = '10300000-5555-4000-8000-0000000000a2'), '103-B4 il baker cancella una prenotazione';
  v_id := public.create_customer_order('Dal baker', null, null, current_date + 5, null, null, 0, '[{"description":"torta","quantity":1}]'::jsonb);
  assert (select count(*) from customer_order_items where customer_order_id = v_id) = 1, '103-B6 il baker crea una prenotazione con la RPC';
  insert into customer_orders (organization_id, customer_name, pickup_date) values ('10300000-1111-4000-8000-00000000000a', 'Diretta dal baker', current_date + 5) returning id into v_id;
  assert exists (select 1 from customer_orders where id = v_id), '103-B6b il baker crea una prenotazione anche con una scrittura diretta';
end $$;
reset role;
-- la cascata si verifica senza la RLS del baker: con la prenotazione cancellata la policy nasconderebbe comunque la riga
do $$ begin
  assert not exists (select 1 from customer_order_items where id = '10300000-6666-4000-8000-0000000000a2'), '103-B5 la cascata ha portato via le righe della prenotazione cancellata';
end $$;
select pg_temp.act_as('10300000-0000-4000-8000-0000000000a1');  -- owner
do $$ begin
  update customer_orders set notes = 'dal titolare' where id = '10300000-5555-4000-8000-0000000000a1';
  assert (select notes from customer_orders where id = '10300000-5555-4000-8000-0000000000a1') = 'dal titolare', '103-B7 il titolare modifica direttamente una prenotazione';
end $$;
reset role;

-- ═══ C) isolamento fra pasticcerie ═══════════════════════════════════════════
select pg_temp.act_as('10300000-0000-4000-8000-0000000000b1');  -- titolare di B
do $$
declare n integer;
begin
  assert (select count(*) from customer_orders) = 1 and (select customer_name from customer_orders) = 'Cliente Finto B1', '103-C1 B vede solo la sua prenotazione';
  assert (select count(*) from customer_order_items) = 1, '103-C2 B vede solo le sue righe';
  assert (select count(*) from v_customer_orders_upcoming) = 1, '103-C3 la vista mostra a B solo la sua prenotazione';
  update customer_orders set notes = 'da B' where id = '10300000-5555-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, '103-C4 B non modifica una prenotazione di A';
  delete from customer_order_items where id = '10300000-6666-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, '103-C5 B non toglie una riga di A';
end $$;
select pg_temp.expect_error($q$insert into customer_order_items (customer_order_id, description, quantity) values ('10300000-5555-4000-8000-0000000000a1', 'da B', 1)$q$, array['42501'], '103-C6 B non aggiunge una riga a una prenotazione di A');
reset role;
-- il viewer di A sulle righe di B: non le vede, quindi non le tocca (zero righe: decide la RLS)
select pg_temp.act_as('10300000-0000-4000-8000-0000000000a3');
do $$
declare n integer;
begin
  update customer_orders set notes = 'viewer di A' where id = '10300000-5555-4000-8000-0000000000b1';
  get diagnostics n = row_count;
  assert n = 0, '103-C7 il viewer di A non tocca una prenotazione di B';
end $$;
reset role;
do $$ begin
  assert (select notes from customer_orders where id = '10300000-5555-4000-8000-0000000000a1') = 'dal titolare', '103-C8 la prenotazione di A è com''era dopo i tentativi di B';
  assert exists (select 1 from customer_order_items where id = '10300000-6666-4000-8000-0000000000a1'), '103-C9 la riga di A è ancora lì';
  assert (select notes from customer_orders where id = '10300000-5555-4000-8000-0000000000b1') = 'nota B1', '103-C10 la prenotazione di B è com''era';
end $$;

-- ═══ D) anon ═════════════════════════════════════════════════════════════════
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.expect_no_rows('public.customer_orders', '103-D1 anon sulle prenotazioni');
select pg_temp.expect_no_rows('public.customer_order_items', '103-D2 anon sulle righe');
select pg_temp.expect_no_rows('public.v_customer_orders_upcoming', '103-D3 anon sulla vista');
reset role;

rollback;
