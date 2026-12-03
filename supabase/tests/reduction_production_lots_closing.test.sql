-- =============================================================================
-- reduction_production_lots_closing.test.sql — migration 092 (Reduction System R4).
--   A) PRODUZIONE: ottenuto 92 su 100 previsti = 92 finiti, consumo per 5 infornate
--      intere (nessuna riduzione proporzionale); reinvio con la stessa chiave =
--      nessun secondo consumo; stessa chiave, dati diversi = P0270; ricetta cambiata
--      dopo la proposta = P0274; piano completato dopo la produzione rapida = solo
--      le infornate non ancora registrate; reinvio del completamento = stesso esito.
--   B) LOTTI: scarto e reso scalano registro E lotti; lotto esplicito che non basta
--      (P0054); reso con più lotti aperti senza indicarlo (P0057); scarto sopra il
--      saldo (P0052); quantità senza lotto visibile, mai compensata.
--   C) BANCO: contato, scartato, conservato; differenza di conteggio come rettifica
--      (né vendita né scarto); scarto sopra il contato (P0058) e sopra il saldo
--      (P0059); conteggio concorrente (P0053); riga fallita ripresa senza toccare le
--      riuscite; saldo negativo riportato al contato.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '92000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r4-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '92000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'r4-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '92000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'r4-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('92000000-1111-4000-8000-00000000000a', 'R4 Org', 'r4-org', 'customer'),
  ('92000000-1111-4000-8000-00000000000b', 'R4 Altra', 'r4-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('92000000-1111-4000-8000-00000000000a', '92000000-0000-4000-8000-0000000000a1', 'owner'),
  ('92000000-1111-4000-8000-00000000000a', '92000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('92000000-1111-4000-8000-00000000000b', '92000000-0000-4000-8000-0000000000b1', 'owner');
insert into ingredient_products (id, organization_id, name, unit) values
  ('92000000-2222-4000-8000-0000000000f1', '92000000-1111-4000-8000-00000000000a', 'Farina R4', 'g'),
  ('92000000-2222-4000-8000-0000000000b1', '92000000-1111-4000-8000-00000000000a', 'Burro R4', 'g'),
  ('92000000-2222-4000-8000-0000000000c1', '92000000-1111-4000-8000-00000000000b', 'Burro Altra', 'g');
insert into recipes (id, organization_id, name, base_portions, yield_quantity) values
  ('92000000-3333-4000-8000-0000000000e1', '92000000-1111-4000-8000-00000000000a', 'Brioche R4', 20, 20),
  ('92000000-3333-4000-8000-0000000000e2', '92000000-1111-4000-8000-00000000000a', 'Cornetto R4', 10, 10);
insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values
  ('92000000-3333-4000-8000-0000000000e1', '92000000-2222-4000-8000-0000000000f1', 150, 'g'),
  ('92000000-3333-4000-8000-0000000000e2', '92000000-2222-4000-8000-0000000000f1', 100, 'g');

-- Burro: SCADUTO 200 g, due lotti validi (300 g e 400 g). Registro a 1.000 g: 100 g senza lotto.
insert into ingredient_batches (id, organization_id, ingredient_product_id, lot_number, expiry_date, quantity_received, quantity_remaining, unit, received_at) values
  ('92000000-4444-4000-8000-0000000000b1', '92000000-1111-4000-8000-00000000000a', '92000000-2222-4000-8000-0000000000b1', 'BU-SCAD',
     (now() at time zone 'Europe/Rome')::date - 2, 200, 200, 'g', now() - interval '9 days'),
  ('92000000-4444-4000-8000-0000000000b2', '92000000-1111-4000-8000-00000000000a', '92000000-2222-4000-8000-0000000000b1', 'BU-A',
     (now() at time zone 'Europe/Rome')::date + 5, 300, 300, 'g', now() - interval '3 days'),
  ('92000000-4444-4000-8000-0000000000b3', '92000000-1111-4000-8000-00000000000a', '92000000-2222-4000-8000-0000000000b1', 'BU-B',
     (now() at time zone 'Europe/Rome')::date + 9, 400, 400, 'g', now() - interval '1 day'),
  ('92000000-4444-4000-8000-0000000000c1', '92000000-1111-4000-8000-00000000000b', '92000000-2222-4000-8000-0000000000c1', 'ALTRA',
     (now() at time zone 'Europe/Rome')::date + 9, 400, 400, 'g', now() - interval '1 day');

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
create or replace function pg_temp.stock(p uuid) returns numeric language sql as $$
  select coalesce((select current_quantity from public.inventory_levels where ingredient_product_id = p), 0);
$$;
create or replace function pg_temp.lot(p uuid) returns numeric language sql as $$
  select quantity_remaining from public.ingredient_batches where id = p;
$$;
create or replace function pg_temp.fg(p uuid) returns numeric language sql as $$
  select coalesce((select current_quantity from public.finished_goods_levels where recipe_id = p), 0);
$$;
create or replace function pg_temp.fg_moves(p uuid, p_type text) returns bigint language sql as $$
  select count(*) from public.finished_goods_movements where recipe_id = p and movement_type = p_type;
$$;
create or replace function pg_temp.usage_moves(p uuid) returns bigint language sql as $$
  select count(*) from public.inventory_movements where ingredient_product_id = p and movement_type = 'production_usage';
$$;

create temp table r4 (label text primary key, result jsonb);
grant all on r4 to authenticated;

select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
select public.record_inventory_movement('92000000-2222-4000-8000-0000000000f1', 'initial_stock', 5000, 'g', 'carico iniziale');
select public.record_inventory_movement('92000000-2222-4000-8000-0000000000b1', 'initial_stock', 1000, 'g', 'carico iniziale');

-- ═════════════ A) PRODUZIONE ════════════════════════════════════════════════
-- A1) 5 infornate da 20, ottenuti 92: 92 finiti, 750 g di farina (5 × 150), non 690.
insert into r4 select 'fp', to_jsonb(public.recipe_production_fingerprint('92000000-3333-4000-8000-0000000000e1'));
insert into r4 select 'q1', public.quick_produce('92000000-3333-4000-8000-0000000000e1', 5, null,
  '92000000-9999-4000-8000-000000000001', 92, (select result #>> '{}' from r4 where label = 'fp'));
reset role;
do $$
declare o jsonb := (select result -> 'output' -> 0 from r4 where label = 'q1');
begin
  assert (select (result ->> 'version')::int = 8 and result ->> 'consumption_basis' = 'recipe' from r4 where label = 'q1'),
    '092-A1a esito v8 con consumo dichiarato come calcolo';
  assert (o ->> 'quantity')::numeric = 92 and (o ->> 'expected_quantity')::numeric = 100 and o ->> 'yield_source' = 'declared',
    '092-A1b ottenuto 92 su 100 previsti, resa dichiarata: ' || o::text;
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e1') = 92, '092-A1c a banco 92, trovato ' || pg_temp.fg('92000000-3333-4000-8000-0000000000e1');
  assert pg_temp.stock('92000000-2222-4000-8000-0000000000f1') = 4250,
    '092-A1d farina 5.000 − 750 (5 infornate intere), trovato ' || pg_temp.stock('92000000-2222-4000-8000-0000000000f1');
  assert (select notes like '%ottenuto 92 su 100 previsti%' from finished_goods_movements
            where recipe_id = '92000000-3333-4000-8000-0000000000e1' and movement_type = 'production_output'),
    '092-A1e il movimento dei finiti dichiara la resa diversa';
end $$;

-- A2) reinvio con la stessa chiave: esito registrato, nessun secondo consumo
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
insert into r4 select 'q1bis', public.quick_produce('92000000-3333-4000-8000-0000000000e1', 5, null,
  '92000000-9999-4000-8000-000000000001', 92, (select result #>> '{}' from r4 where label = 'fp'));
-- A3) stessa chiave, ottenuto diverso: rifiutata
select pg_temp.expect_error($q$select public.quick_produce('92000000-3333-4000-8000-0000000000e1', 5, null,
  '92000000-9999-4000-8000-000000000001', 95)$q$, array['P0270'], '092-A3 stessa chiave con dati diversi');
reset role;
do $$ begin
  assert (select (result ->> 'replayed')::boolean from r4 where label = 'q1bis'), '092-A2a reinvio dichiarato';
  assert pg_temp.usage_moves('92000000-2222-4000-8000-0000000000f1') = 1, '092-A2b un solo consumo di farina';
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e1') = 92, '092-A2c banco fermo a 92';
  assert pg_temp.stock('92000000-2222-4000-8000-0000000000f1') = 4250, '092-A2d farina ferma a 4.250';
end $$;

-- A4) la ricetta cambia dopo la proposta: la conferma con l'impronta vecchia si ferma
update recipe_ingredients set quantity = 160
 where recipe_id = '92000000-3333-4000-8000-0000000000e1' and ingredient_product_id = '92000000-2222-4000-8000-0000000000f1';
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(format($q$select public.quick_produce('92000000-3333-4000-8000-0000000000e1', 1, null,
  '92000000-9999-4000-8000-000000000002', null, %L)$q$, (select result #>> '{}' from r4 where label = 'fp')),
  array['P0274'], '092-A4 ricetta cambiata dopo la proposta');
select pg_temp.expect_error($q$select public.quick_produce('92000000-3333-4000-8000-0000000000e1', 1, null, null, -1)$q$,
  array['P0042'], '092-A4b ottenuto negativo');
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.quick_produce('92000000-3333-4000-8000-0000000000e1', 1)$q$,
  array['P0050'], '092-A4c viewer');
reset role;
do $$ begin
  assert pg_temp.usage_moves('92000000-2222-4000-8000-0000000000f1') = 1, '092-A4d nessun consumo dalla conferma rifiutata';
  assert (select public.recipe_fingerprint_for('92000000-1111-4000-8000-00000000000a', '92000000-3333-4000-8000-0000000000e1')
            <> (select result #>> '{}' from r4 where label = 'fp')), '092-A4e impronta diversa dopo la modifica delle dosi';
end $$;

-- A5) piano completato dopo la produzione rapida: solo le 2 infornate non registrate
update production_plan_items set batch_count = 7
 where recipe_id = '92000000-3333-4000-8000-0000000000e1';
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(format($q$select public.complete_production_plan(%L, null,
  '[{"recipe_id":"92000000-3333-4000-8000-0000000000e2","actual_output":3}]'::jsonb)$q$,
  (select id from production_plans where organization_id = '92000000-1111-4000-8000-00000000000a')),
  array['P0042'], '092-A5a ottenuto per una ricetta senza infornate da registrare');
insert into r4 select 'c1', public.complete_production_plan(
  (select id from production_plans where organization_id = '92000000-1111-4000-8000-00000000000a'),
  '92000000-9999-4000-8000-000000000003',
  '[{"recipe_id":"92000000-3333-4000-8000-0000000000e1","actual_output":38}]'::jsonb);
insert into r4 select 'c1bis', public.complete_production_plan(
  (select id from production_plans where organization_id = '92000000-1111-4000-8000-00000000000a'),
  '92000000-9999-4000-8000-000000000003',
  '[{"recipe_id":"92000000-3333-4000-8000-0000000000e1","actual_output":38}]'::jsonb);
select pg_temp.expect_error(format($q$select public.complete_production_plan(%L)$q$,
  (select id from production_plans where organization_id = '92000000-1111-4000-8000-00000000000a')),
  array['P0040'], '092-A5e senza chiave un secondo completamento resta rifiutato');
reset role;
do $$ begin
  assert pg_temp.stock('92000000-2222-4000-8000-0000000000f1') = 4250 - 320,
    '092-A5b solo 2 infornate consumate (2 × 160), trovato ' || pg_temp.stock('92000000-2222-4000-8000-0000000000f1');
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e1') = 130, '092-A5c banco 92 + 38, trovato ' || pg_temp.fg('92000000-3333-4000-8000-0000000000e1');
  assert (select (result ->> 'replayed')::boolean from r4 where label = 'c1bis'), '092-A5d reinvio del completamento = esito registrato';
  assert pg_temp.usage_moves('92000000-2222-4000-8000-0000000000f1') = 2, '092-A5f due consumi in tutto: rapida e completamento';
  assert (select status = 'completed' and (completion_report ->> 'version')::int = 8 from production_plans
            where organization_id = '92000000-1111-4000-8000-00000000000a'), '092-A5g piano completato con esito v8';
end $$;

-- ═════════════ B) LOTTI ═════════════════════════════════════════════════════
do $$
declare c record;
begin
  select * into c from v_inventory_lot_coverage where ingredient_product_id = '92000000-2222-4000-8000-0000000000b1';
  assert c.ledger_quantity = 1000 and c.lots_quantity = 900 and c.expired_quantity = 200
     and c.unattributed_quantity = 100 and c.lots_excess_quantity = 0 and c.open_lots = 3,
    '092-B1 copertura iniziale: ' || row_to_json(c)::text;
end $$;

-- B2) scarto di 250 g senza lotto: prima lo scaduto (200), poi 50 dal lotto A
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
insert into r4 select 'x1', public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'waste', 250, 'g', null, 'scaduto',
  '92000000-9999-4000-8000-000000000010');
insert into r4 select 'x1bis', public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'waste', 250, 'g', null, 'scaduto',
  '92000000-9999-4000-8000-000000000010');
-- B3) reso senza lotto con due lotti aperti: va indicato
select pg_temp.expect_error($q$select public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'return_to_supplier', 100, 'g')$q$,
  array['P0057'], '092-B3 reso senza lotto con più lotti aperti');
-- B4) reso del lotto B: 500 g non ci sono (P0054), 400 g sì
select pg_temp.expect_error($q$select public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'return_to_supplier', 500, 'g',
  '92000000-4444-4000-8000-0000000000b3')$q$, array['P0054'], '092-B4a il lotto non basta');
select pg_temp.expect_error($q$select public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'return_to_supplier', 10, 'g',
  '92000000-4444-4000-8000-0000000000c1')$q$, array['P0045'], '092-B4b lotto di un''altra organizzazione');
insert into r4 select 'x2', public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'return_to_supplier', 0.4, 'kg',
  '92000000-4444-4000-8000-0000000000b3', 'reso', '92000000-9999-4000-8000-000000000011');
-- B5) scarto sopra il saldo: rifiutato in transazione
select pg_temp.expect_error($q$select public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'waste', 9999, 'g')$q$,
  array['P0052'], '092-B5 scarto sopra il saldo');
select pg_temp.expect_error($q$select public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'sale_deduction', 1, 'g')$q$,
  array['P0051'], '092-B5b tipo non ammesso');
reset role;
do $$ begin
  assert (select (result ->> 'replayed')::boolean and result ->> 'movement_id' = (select result ->> 'movement_id' from r4 where label = 'x1')
            from r4 where label = 'x1bis'), '092-B2a reinvio: stesso movimento';
  assert (select jsonb_array_length(result -> 'lots') = 2 and (result ->> 'untracked_quantity')::numeric = 0 from r4 where label = 'x1'),
    '092-B2b due lotti toccati, niente senza attribuzione';
  assert pg_temp.lot('92000000-4444-4000-8000-0000000000b1') = 0 and pg_temp.lot('92000000-4444-4000-8000-0000000000b2') = 250,
    '092-B2c scaduto a 0, lotto A a 250';
  assert pg_temp.lot('92000000-4444-4000-8000-0000000000b3') = 0, '092-B4c lotto B reso per intero (0,4 kg = 400 g)';
  assert pg_temp.stock('92000000-2222-4000-8000-0000000000b1') = 350, '092-B4d registro 1.000 − 250 − 400, trovato ' || pg_temp.stock('92000000-2222-4000-8000-0000000000b1');
  assert (select count(*) = 3 from inventory_movement_lots l join inventory_movements m on m.id = l.inventory_movement_id
            where m.ingredient_product_id = '92000000-2222-4000-8000-0000000000b1'), '092-B4e tre attribuzioni a lotto registrate';
  assert pg_temp.lot('92000000-4444-4000-8000-0000000000c1') = 400, '092-B4f il lotto dell''altra organizzazione non si tocca';
end $$;

-- B6) il movimento manuale (059) scala i lotti allo stesso modo; la quota senza lotto resta visibile
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
select public.record_inventory_movement('92000000-2222-4000-8000-0000000000b1', 'waste', -100, 'g', 'caduto');
insert into r4 select 'x3', public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'waste', 200, 'g');
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.record_stock_exit('92000000-2222-4000-8000-0000000000b1', 'waste', 1, 'g')$q$,
  array['P0050'], '092-B6d viewer');
reset role;
do $$
declare c record;
begin
  assert (select (result ->> 'untracked_quantity')::numeric = 50 and (result -> 'lots' -> 0 ->> 'quantity')::numeric = 150 from r4 where label = 'x3'),
    '092-B6a 150 g dal lotto, 50 g senza attribuzione dichiarati: ' || (select result::text from r4 where label = 'x3');
  select * into c from v_inventory_lot_coverage where ingredient_product_id = '92000000-2222-4000-8000-0000000000b1';
  assert c.ledger_quantity = 50 and c.lots_quantity = 0 and c.unattributed_quantity = 50 and c.open_lots = 0,
    '092-B6b restano 50 g senza lotto, visibili: ' || row_to_json(c)::text;
  assert pg_temp.lot('92000000-4444-4000-8000-0000000000b2') = 0, '092-B6c lotto A esaurito';
end $$;

-- ═════════════ C) BANCO ═════════════════════════════════════════════════════
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
select public.quick_produce('92000000-3333-4000-8000-0000000000e2', 1,
  ((now() at time zone 'Europe/Rome')::date + 1));   -- 10 cornetti a banco (piano di domani: quello di oggi è completato)
-- C1) contati 7 su 10 registrati, 2 da buttare: differenza −3 (rettifica), scarto 2, conservati 5
insert into r4 select 'k1', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000001","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":7,"waste":2,"expected_balance":10}]'::jsonb);
insert into r4 select 'k1bis', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000001","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":7,"waste":2,"expected_balance":10}]'::jsonb);
-- C2) stessa chiave con un conteggio diverso; scarto sopra il contato; saldo cambiato dal conteggio
insert into r4 select 'k2', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000001","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":6,"waste":2},
    {"key":"92000000-8888-4000-8000-000000000002","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":3,"waste":4},
    {"key":"92000000-8888-4000-8000-000000000003","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":5,"waste":0,"expected_balance":10}]'::jsonb);
reset role;
do $$
declare o jsonb := (select result -> 0 from r4 where label = 'k1');
begin
  assert o ->> 'status' = 'recorded' and (o ->> 'difference')::numeric = -3 and (o ->> 'wasted')::numeric = 2
     and (o ->> 'kept')::numeric = 5 and (o ->> 'balance_before')::numeric = 10, '092-C1a esito: ' || o::text;
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e2') = 5, '092-C1b a banco restano i 5 conservati, trovato ' || pg_temp.fg('92000000-3333-4000-8000-0000000000e2');
  assert pg_temp.fg_moves('92000000-3333-4000-8000-0000000000e2', 'waste') = 1
     and pg_temp.fg_moves('92000000-3333-4000-8000-0000000000e2', 'manual_adjustment') = 1
     and pg_temp.fg_moves('92000000-3333-4000-8000-0000000000e2', 'sale_deduction') = 0,
    '092-C1c uno scarto, una rettifica di conteggio, nessuna vendita';
  assert (select counted = 7 and wasted = 2 and kept = 5 and difference = -3 from counter_counts
            where request_key = '92000000-8888-4000-8000-000000000001'), '092-C1d rilevazione registrata con contato, scartato, conservato';
  assert (select result -> 0 ->> 'status' = 'replayed' from r4 where label = 'k1bis'), '092-C1e reinvio = nessun doppione';
  assert (select count(*) = 1 from counter_counts where recipe_id = '92000000-3333-4000-8000-0000000000e2'), '092-C1f una sola rilevazione';
  -- C2: l'ordine dell'esito è per chiave
  assert (select result -> 0 ->> 'status' = 'failed' and result -> 0 ->> 'code' = 'P0052' from r4 where label = 'k2'), '092-C2a stessa chiave, conteggio diverso';
  assert (select result -> 1 ->> 'status' = 'failed' and result -> 1 ->> 'code' = 'P0058' from r4 where label = 'k2'), '092-C2b scarto sopra il contato';
  assert (select result -> 2 ->> 'status' = 'failed' and result -> 2 ->> 'code' = 'P0053' from r4 where label = 'k2'), '092-C2c banco cambiato dal conteggio';
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e2') = 5, '092-C2d nessuna delle tre ha scritto';
end $$;

-- C3) chiusura a più righe: una riesce, una no; la ripresa rimanda solo quella fallita
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
insert into r4 select 'k3', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000010","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":5,"waste":0,"expected_balance":5},
    {"key":"92000000-8888-4000-8000-000000000011","recipe_id":"92000000-3333-4000-8000-0000000000e1","counted":128,"waste":8,"expected_balance":999}]'::jsonb);
insert into r4 select 'k3bis', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000011","recipe_id":"92000000-3333-4000-8000-0000000000e1","counted":128,"waste":8,"expected_balance":130}]'::jsonb);
-- C4) scarto singolo: sopra il saldo no (P0059), entro il saldo sì e ripetibile
select pg_temp.expect_error($q$select public.record_finished_goods_waste('92000000-3333-4000-8000-0000000000e2', 6, 'Invenduto')$q$,
  array['P0059'], '092-C4a scarto sopra il saldo del banco');
insert into r4 select 'w1', to_jsonb(public.record_finished_goods_waste('92000000-3333-4000-8000-0000000000e2', 2, 'Danneggiato',
  '92000000-9999-4000-8000-000000000020'));
insert into r4 select 'w1bis', to_jsonb(public.record_finished_goods_waste('92000000-3333-4000-8000-0000000000e2', 2, 'Danneggiato',
  '92000000-9999-4000-8000-000000000020'));
select pg_temp.expect_error($q$select public.record_finished_goods_waste('92000000-3333-4000-8000-0000000000e2', 1, 'x',
  '92000000-9999-4000-8000-000000000020')$q$, array['P0270'], '092-C4d stessa chiave, quantità diversa');
-- la riga {quantity} della 077 resta valida: solo scarto
insert into r4 select 'k4', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000020","recipe_id":"92000000-3333-4000-8000-0000000000e2","quantity":1,"expected_balance":3}]'::jsonb);
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000030","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":1,"waste":0}]'::jsonb)$q$,
  array['P0050'], '092-C4f viewer');
reset role;
do $$ begin
  assert (select result -> 0 ->> 'status' = 'failed' and result -> 0 ->> 'code' = 'P0053'
             and result -> 1 ->> 'status' = 'recorded' and (result -> 1 ->> 'difference')::numeric = 0
            from r4 where label = 'k3'), '092-C3a esito per riga: una fallita, una registrata: ' || (select result::text from r4 where label = 'k3');
  assert (select movement_id is null from (select (result -> 1 ->> 'movement_id') as movement_id from r4 where label = 'k3') x),
    '092-C3b conteggio che coincide: nessun movimento, la rilevazione resta';
  assert (select result -> 0 ->> 'status' = 'recorded' and (result -> 0 ->> 'difference')::numeric = -2 and (result -> 0 ->> 'kept')::numeric = 120
            from r4 where label = 'k3bis'), '092-C3c la riga ripresa si registra: ' || (select result::text from r4 where label = 'k3bis');
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e1') = 120, '092-C3d brioche: 128 contate − 8 scartate';
  assert (select result = (select result from r4 where label = 'w1') from r4 where label = 'w1bis'), '092-C4b scarto ripetuto: stesso movimento';
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e2') = 2, '092-C4c cornetti 5 − 2 − 1 (riga 077), trovato ' || pg_temp.fg('92000000-3333-4000-8000-0000000000e2');
  assert (select result -> 0 ->> 'status' = 'recorded' from r4 where label = 'k4'), '092-C4e riga {quantity} ancora valida';
end $$;

-- C5) saldo negativo (vendute più di quante registrate): il conteggio lo riporta al contato, senza inventare vendite o scarti
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type)
values ('92000000-1111-4000-8000-00000000000a', '92000000-3333-4000-8000-0000000000e2', 'sale_deduction', -6, 'manual');
select pg_temp.act_as('92000000-0000-4000-8000-0000000000a1');
insert into r4 select 'k5', public.close_counter_batch(
  '[{"key":"92000000-8888-4000-8000-000000000040","recipe_id":"92000000-3333-4000-8000-0000000000e2","counted":1,"waste":1,"expected_balance":-4}]'::jsonb);
reset role;
do $$ begin
  assert (select (result -> 0 ->> 'difference')::numeric = 5 and (result -> 0 ->> 'balance_before')::numeric = -4 from r4 where label = 'k5'),
    '092-C5a differenza +5 sul saldo negativo: ' || (select result::text from r4 where label = 'k5');
  assert pg_temp.fg('92000000-3333-4000-8000-0000000000e2') = 0, '092-C5b banco a zero dopo conteggio e scarto';
  assert pg_temp.fg_moves('92000000-3333-4000-8000-0000000000e2', 'sale_deduction') = 1, '092-C5c nessuna vendita aggiunta dalla rettifica';
end $$;

rollback;
