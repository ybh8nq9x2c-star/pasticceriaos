-- =============================================================================
-- writer_roles_sales_orders.test.sql — migration 085 (ANALISI_CLAUDE D1, D8).
-- Prima suite sulle vendite.
--   A) viewer rifiutato (P0050) su ognuno degli 8 writer e sulle scritture
--      dirette di ordini e vendite;
--   B) baker e owner ammessi (vendite, ordini, scrittura diretta di un ordine);
--   C) tenant della ricetta: ingest_sale e relink_sale_lines con una ricetta di
--      un'altra organizzazione → P0045, nessuna vendita e nessun movimento;
--   D) piano: DELETE con infornate registrate rifiutato (riga e movimenti
--      intatti), bozza senza infornate cancellabile; UPDATE diretto a
--      'completed' rifiutato, la RPC completa; l'annullamento diretto resta;
--   E) isolamento: un'altra organizzazione non storna né cambia stato;
--   F) controfattuali a guardia spenta (savepoint + rollback): senza il
--      controllo di ruolo il viewer registra una vendita; senza il trigger sulla
--      testata l'owner cancella il piano e la cascata porta via la riga con
--      infornate; senza il trigger sugli ordini il viewer modifica l'ordine.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '85000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r85-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '85000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'r85-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '85000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'r85-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '85000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'r85-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('85000000-1111-4000-8000-00000000000a', 'R85 A', 'r85-a', 'customer'),
  ('85000000-1111-4000-8000-00000000000b', 'R85 B', 'r85-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('85000000-1111-4000-8000-00000000000a', '85000000-0000-4000-8000-0000000000a1', 'owner'),
  ('85000000-1111-4000-8000-00000000000a', '85000000-0000-4000-8000-0000000000a2', 'baker'),
  ('85000000-1111-4000-8000-00000000000a', '85000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('85000000-1111-4000-8000-00000000000b', '85000000-0000-4000-8000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('85000000-2222-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', 'Molino R85', 'r85@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('85000000-3333-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', '85000000-2222-4000-8000-0000000000a1', 'Farina R85', 'kg');
insert into recipes (id, organization_id, name, base_portions) values
  ('85000000-4444-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', 'Cornetti R85', 10),
  ('85000000-4444-4000-8000-0000000000b1', '85000000-1111-4000-8000-00000000000b', 'Torta di B', 8);
-- La 128 esige una ricetta completa anche nella prova della guardia sul piano.
insert into recipe_ingredients(recipe_id, ingredient_product_id, quantity, unit)
values('85000000-4444-4000-8000-0000000000a1','85000000-3333-4000-8000-0000000000a1',1,'kg');
-- ordine già inviato: set_order_status lo porta a «confermato» (un ordine in bozza non si annulla
-- da questa RPC per il vincolo sent_at/stato della 007: difetto preesistente, segnalato nel report)
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('85000000-5555-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', '85000000-2222-4000-8000-0000000000a1', 'sent', current_date, now(), '85000000-0000-4000-8000-0000000000a1');
-- ordine in bozza: la policy di DELETE sulle righe vale solo per le bozze
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, created_by) values
  ('85000000-5555-4000-8000-0000000000a2', '85000000-1111-4000-8000-00000000000a', '85000000-2222-4000-8000-0000000000a1', 'draft', current_date, '85000000-0000-4000-8000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, unit) values
  ('85000000-6666-4000-8000-0000000000a1', '85000000-5555-4000-8000-0000000000a1', '85000000-3333-4000-8000-0000000000a1', 5, 'kg'),
  ('85000000-6666-4000-8000-0000000000a2', '85000000-5555-4000-8000-0000000000a2', '85000000-3333-4000-8000-0000000000a1', 5, 'kg');
insert into sales (id, organization_id, external_sale_id, source, sold_at, status) values
  ('85000000-7777-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', 'R85-1', 'manual', now(), 'unlinked');
insert into sale_lines (id, sale_id, organization_id, external_product_ref, product_name_snapshot, quantity, status) values
  ('85000000-8888-4000-8000-0000000000a1', '85000000-7777-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', 'crn', 'Cornetto', 2, 'unlinked');
-- piani: P1 con infornate già registrate, P2 bozza senza movimenti, P3 da completare, P4 da annullare
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('85000000-9999-4000-8000-0000000000a1', '85000000-1111-4000-8000-00000000000a', current_date + 40, 'draft', '85000000-0000-4000-8000-0000000000a1'),
  ('85000000-9999-4000-8000-0000000000a2', '85000000-1111-4000-8000-00000000000a', current_date + 41, 'draft', '85000000-0000-4000-8000-0000000000a1'),
  ('85000000-9999-4000-8000-0000000000a3', '85000000-1111-4000-8000-00000000000a', current_date + 42, 'draft', '85000000-0000-4000-8000-0000000000a1'),
  ('85000000-9999-4000-8000-0000000000a4', '85000000-1111-4000-8000-00000000000a', current_date + 43, 'draft', '85000000-0000-4000-8000-0000000000a1');
insert into production_plan_items (id, production_plan_id, recipe_id, batch_count, posted_batch_count) values
  ('85000000-aaaa-4000-8000-0000000000a1', '85000000-9999-4000-8000-0000000000a1', '85000000-4444-4000-8000-0000000000a1', 3, 2),
  ('85000000-aaaa-4000-8000-0000000000a2', '85000000-9999-4000-8000-0000000000a2', '85000000-4444-4000-8000-0000000000a1', 1, 0),
  ('85000000-aaaa-4000-8000-0000000000a3', '85000000-9999-4000-8000-0000000000a3', '85000000-4444-4000-8000-0000000000a1', 1, 0);
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type, reference_id) values
  ('85000000-1111-4000-8000-00000000000a', '85000000-4444-4000-8000-0000000000a1', 'production_output', 20, 'production_plan', '85000000-9999-4000-8000-0000000000a1');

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

-- ═══ A) viewer ═══════════════════════════════════════════════════════════════
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.ingest_sale('{"external_sale_id":"R85-V","source":"manual","sold_at":"2026-12-02T08:00:00Z","lines":[]}'::jsonb)$q$, array['P0050'], '085-A1 ingest_sale');
select pg_temp.expect_error($q$select public.reverse_sale('85000000-7777-4000-8000-0000000000a1')$q$, array['P0050'], '085-A2 reverse_sale');
select pg_temp.expect_error($q$select public.relink_sale_lines('85000000-7777-4000-8000-0000000000a1', '[]'::jsonb)$q$, array['P0050'], '085-A3 relink_sale_lines');
select pg_temp.expect_error($q$select public.set_order_status('85000000-5555-4000-8000-0000000000a1', 'confirmed')$q$, array['P0050'], '085-A4 set_order_status');
select pg_temp.expect_error($q$select public.mark_order_sent('85000000-5555-4000-8000-0000000000a1', 'manual')$q$, array['P0050'], '085-A5 mark_order_sent');
select pg_temp.expect_error($q$select public.create_purchase_order('85000000-1111-4000-8000-00000000000a', '85000000-2222-4000-8000-0000000000a1', current_date, null, null, '[{"ingredient_product_id":"85000000-3333-4000-8000-0000000000a1","quantity_ordered":1,"unit":"kg"}]'::jsonb)$q$, array['P0050'], '085-A6 create_purchase_order');
select pg_temp.expect_error($q$select public.place_marketplace_order(gen_random_uuid(), '[]'::jsonb)$q$, array['P0050'], '085-A7 place_marketplace_order');
select pg_temp.expect_error($q$select public.connect_supplier_by_key_hash('x')$q$, array['P0050'], '085-A8 connect_supplier_by_key_hash');
-- scritture dirette (PostgREST)
select pg_temp.expect_error($q$update purchase_orders set notes = 'viewer' where id = '85000000-5555-4000-8000-0000000000a1'$q$, array['P0050'], '085-A9 viewer modifica un ordine');
select pg_temp.expect_error($q$insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, unit) values ('85000000-5555-4000-8000-0000000000a1', '85000000-3333-4000-8000-0000000000a1', 1, 'kg')$q$, array['P0050'], '085-A10 viewer aggiunge una riga d''ordine');
select pg_temp.expect_error($q$delete from order_line_items where id = '85000000-6666-4000-8000-0000000000a2'$q$, array['P0050'], '085-A11 viewer toglie una riga da un ordine in bozza');
-- la policy di DELETE sugli ordini (009) è riservata al titolare: per il viewer la riga non è
-- cancellabile già per RLS (nessun errore, nessuna riga toccata). Si verifica lo stato.
delete from purchase_orders where id = '85000000-5555-4000-8000-0000000000a2';
do $$ begin
  assert exists (select 1 from purchase_orders where id = '85000000-5555-4000-8000-0000000000a2'), '085-A11b il viewer non cancella un ordine in bozza';
end $$;
select pg_temp.expect_error($q$update sales set notes = 'viewer' where id = '85000000-7777-4000-8000-0000000000a1'$q$, array['P0050'], '085-A12 viewer modifica una vendita');
select pg_temp.expect_error($q$update sale_lines set quantity = 9 where id = '85000000-8888-4000-8000-0000000000a1'$q$, array['P0050'], '085-A13 viewer modifica una riga di vendita');
reset role;

-- ═══ B) baker e owner ammessi ════════════════════════════════════════════════
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a2');  -- baker
do $$
declare v_po uuid;
begin
  v_po := public.create_purchase_order('85000000-1111-4000-8000-00000000000a', '85000000-2222-4000-8000-0000000000a1', current_date, null, null,
    '[{"ingredient_product_id":"85000000-3333-4000-8000-0000000000a1","quantity_ordered":2,"unit":"kg"}]'::jsonb);
  assert v_po is not null, '085-B1 il baker crea un ordine';
  update purchase_orders set notes = 'dal baker' where id = '85000000-5555-4000-8000-0000000000a1';
  assert (select notes from purchase_orders where id = '85000000-5555-4000-8000-0000000000a1') = 'dal baker', '085-B2 il baker modifica direttamente un ordine (come fa l''app)';
  assert public.relink_sale_lines('85000000-7777-4000-8000-0000000000a1',
    '[{"sale_line_id":"85000000-8888-4000-8000-0000000000a1","recipe_id":"85000000-4444-4000-8000-0000000000a1","quantity":2}]'::jsonb) = 1,
    '085-B3 il baker collega una riga di vendita';
end $$;
reset role;
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a1');  -- owner
do $$
declare v_sale uuid;
begin
  v_sale := public.ingest_sale('{"external_sale_id":"R85-OK","source":"manual","sold_at":"2026-12-02T08:00:00Z","lines":[{"external_product_ref":"crn","product_name_snapshot":"Cornetto","recipe_id":"85000000-4444-4000-8000-0000000000a1","quantity":3,"status":"deducted"}]}'::jsonb);
  assert v_sale is not null, '085-B4 l''owner registra una vendita';
  perform public.reverse_sale(v_sale);
  perform public.set_order_status('85000000-5555-4000-8000-0000000000a1', 'confirmed');
end $$;
reset role;
do $$ begin
  assert (select count(*) from finished_goods_movements where organization_id = '85000000-1111-4000-8000-00000000000a' and movement_type = 'sale_deduction') = 2,
    '085-B5 attesi 2 scarichi di vendita (collegamento del baker, vendita dell''owner)';
  assert (select status from purchase_orders where id = '85000000-5555-4000-8000-0000000000a1') = 'confirmed', '085-B6 stato dell''ordine cambiato dalla RPC';
end $$;

-- ═══ C) tenant della ricetta ═════════════════════════════════════════════════
insert into sales (id, organization_id, external_sale_id, source, sold_at, status) values
  ('85000000-7777-4000-8000-0000000000a2', '85000000-1111-4000-8000-00000000000a', 'R85-2', 'manual', now(), 'unlinked');
insert into sale_lines (id, sale_id, organization_id, external_product_ref, product_name_snapshot, quantity, status) values
  ('85000000-8888-4000-8000-0000000000a2', '85000000-7777-4000-8000-0000000000a2', '85000000-1111-4000-8000-00000000000a', 'trt', 'Torta', 1, 'unlinked');
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.ingest_sale('{"external_sale_id":"R85-X","source":"manual","sold_at":"2026-12-02T08:00:00Z","lines":[{"external_product_ref":"trt","product_name_snapshot":"Torta","recipe_id":"85000000-4444-4000-8000-0000000000b1","quantity":2,"status":"deducted"}]}'::jsonb)$q$, array['P0045'], '085-C1 vendita con ricetta di un''altra organizzazione');
select pg_temp.expect_error($q$select public.relink_sale_lines('85000000-7777-4000-8000-0000000000a2', '[{"sale_line_id":"85000000-8888-4000-8000-0000000000a2","recipe_id":"85000000-4444-4000-8000-0000000000b1","quantity":1}]'::jsonb)$q$, array['P0045'], '085-C2 collegamento a una ricetta di un''altra organizzazione');
reset role;
do $$ begin
  assert not exists (select 1 from sales where external_sale_id = 'R85-X'), '085-C3 la vendita rifiutata non è stata scritta';
  assert not exists (select 1 from finished_goods_movements where recipe_id = '85000000-4444-4000-8000-0000000000b1'), '085-C4 nessun movimento con la ricetta altrui';
  assert (select recipe_id from sale_lines where id = '85000000-8888-4000-8000-0000000000a2') is null, '085-C5 la riga non è stata collegata';
end $$;

-- ═══ D) piano ════════════════════════════════════════════════════════════════
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a1');  -- owner
select pg_temp.expect_error($q$delete from production_plans where id = '85000000-9999-4000-8000-0000000000a1'$q$, array['P0051'], '085-D1 owner cancella un piano con infornate registrate');
delete from production_plans where id = '85000000-9999-4000-8000-0000000000a2';
select pg_temp.expect_error($q$update production_plans set status = 'completed', completed_at = now() where id = '85000000-9999-4000-8000-0000000000a3'$q$, array['P0051'], '085-D2 chiusura del piano con UPDATE diretto');
select public.complete_production_plan('85000000-9999-4000-8000-0000000000a3');
update production_plans set status = 'cancelled' where id = '85000000-9999-4000-8000-0000000000a4';
reset role;
do $$ begin
  assert (select posted_batch_count from production_plan_items where id = '85000000-aaaa-4000-8000-0000000000a1') = 2, '085-D3 la riga con infornate è intatta';
  assert (select count(*) from finished_goods_movements where reference_id = '85000000-9999-4000-8000-0000000000a1') = 1, '085-D4 i movimenti del piano sono conservati';
  assert not exists (select 1 from production_plans where id = '85000000-9999-4000-8000-0000000000a2'), '085-D5 la bozza senza infornate si cancella';
  assert (select status from production_plans where id = '85000000-9999-4000-8000-0000000000a3') = 'completed', '085-D6 la RPC completa il piano';
  assert (select status from production_plans where id = '85000000-9999-4000-8000-0000000000a4') = 'cancelled', '085-D7 l''annullamento diretto dell''app resta possibile';
end $$;

-- ═══ E) isolamento ═══════════════════════════════════════════════════════════
select pg_temp.act_as('85000000-0000-4000-8000-0000000000b1');  -- owner di B
select pg_temp.expect_error($q$select public.reverse_sale('85000000-7777-4000-8000-0000000000a2')$q$, array['P0043'], '085-E1 storno di una vendita di A');
select pg_temp.expect_error($q$select public.set_order_status('85000000-5555-4000-8000-0000000000a1', 'confirmed')$q$, array['P0043'], '085-E2 stato di un ordine di A');
select pg_temp.expect_error($q$select public.relink_sale_lines('85000000-7777-4000-8000-0000000000a2', '[]'::jsonb)$q$, array['P0044'], '085-E3 collegamento su una vendita di A');
reset role;

-- ═══ F) controfattuali a guardia spenta ══════════════════════════════════════
-- F1: senza il controllo di ruolo il viewer registra una vendita
savepoint cf1;
create or replace function public.assert_org_writer(p_action text) returns void language plpgsql as $$ begin return; end; $$;
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a3');
do $$ begin
  assert public.ingest_sale('{"external_sale_id":"R85-CF","source":"manual","sold_at":"2026-12-02T08:00:00Z","lines":[]}'::jsonb) is not null,
    '085-F1 senza assert_org_writer il viewer doveva riuscire a registrare la vendita';
end $$;
rollback to savepoint cf1;
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.ingest_sale('{"external_sale_id":"R85-CF","source":"manual","sold_at":"2026-12-02T08:00:00Z","lines":[]}'::jsonb)$q$, array['P0050'], '085-F1b con la guardia il viewer è rifiutato');
reset role;

-- F2: senza il trigger sulla testata l'owner cancella il piano e la cascata porta via la riga con infornate
savepoint cf2;
alter table production_plans disable trigger trg_plan_header_client_guard;
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a1');
delete from production_plans where id = '85000000-9999-4000-8000-0000000000a1';
do $$ begin
  assert not exists (select 1 from production_plan_items where id = '85000000-aaaa-4000-8000-0000000000a1'),
    '085-F2 senza la guardia la cascata doveva cancellare la riga con infornate (la 080 non la ferma)';
end $$;
rollback to savepoint cf2;
do $$ begin
  assert exists (select 1 from production_plan_items where id = '85000000-aaaa-4000-8000-0000000000a1'), '085-F2b dopo il rollback la riga c''è';
end $$;

-- F3: senza il trigger sugli ordini il viewer modifica l'ordine
savepoint cf3;
alter table purchase_orders disable trigger trg_purchase_orders_viewer_guard;
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a3');
update purchase_orders set notes = 'viewer senza guardia' where id = '85000000-5555-4000-8000-0000000000a1';
do $$ begin
  assert (select notes from purchase_orders where id = '85000000-5555-4000-8000-0000000000a1') = 'viewer senza guardia',
    '085-F3 senza la guardia il viewer doveva riuscire a modificare l''ordine';
end $$;
rollback to savepoint cf3;

select '085 writer_roles_sales_orders: OK' as result;
rollback;
