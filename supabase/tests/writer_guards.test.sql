-- 118. Scritture da sessione, transizioni e tracciabilità dei lotti.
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

insert into recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
values ('85000000-4444-4000-8000-0000000000a1','85000000-3333-4000-8000-0000000000a1',1,'kg');
insert into inventory_movements(organization_id,ingredient_product_id,movement_type,quantity_delta,unit)
values ('85000000-1111-4000-8000-00000000000a','85000000-3333-4000-8000-0000000000a1','initial_stock',5,'kg');
insert into pos_events(organization_id,provider,external_receipt_id,external_store_id,event_type,status,raw_payload)
values ('85000000-1111-4000-8000-00000000000a','mipos','T1','','sale','received','{}');
update purchase_orders set status='partial' where status='sent' and organization_id='85000000-1111-4000-8000-00000000000a';
update order_line_items set quantity_received=3 where purchase_order_id='85000000-5555-4000-8000-0000000000a1';
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a2');
select public.assign_ingredient_batch('85000000-3333-4000-8000-0000000000a1','85000000-5555-4000-8000-0000000000a1','L1',current_date+3,2,'kg',null);
select pg_temp.expect_error($q$update sales set status='reversed'$q$,array['P0051'],'118-0');
select pg_temp.expect_error($q$update sale_lines set quantity=10$q$,array['P0051'],'118-1');
select pg_temp.expect_error($q$update purchase_orders set status='received' where status='partial'$q$,array['P0051'],'118-2');
select pg_temp.expect_error($q$select set_order_status('85000000-5555-4000-8000-0000000000a1','confirmed')$q$,array['P0040'],'118-3');
select pg_temp.expect_error($q$select set_order_status('85000000-5555-4000-8000-0000000000a1','cancelled')$q$,array['P0040'],'118-4');
select pg_temp.expect_error($q$update ingredient_batches set quantity_remaining=0$q$,array['P0051'],'118-5');
select pg_temp.expect_error($q$select assign_ingredient_batch('85000000-3333-4000-8000-0000000000a1',null,'L2',current_date+3,4,'kg',null)$q$,array['P0042'],'118-6');
select pg_temp.expect_error($q$select assign_ingredient_batch('85000000-3333-4000-8000-0000000000a1','85000000-5555-4000-8000-0000000000a1','L3',current_date+3,2,'kg',null)$q$,array['P0042'],'118-7');
select pg_temp.expect_error($q$update pos_events set status='processed'$q$,array['P0051'],'118-8');
select pg_temp.expect_error($q$insert into pos_events(organization_id,provider,external_receipt_id,raw_payload) values(current_organization_id(),'mipos','T2','{}')$q$,array['P0051'],'118-9');
reset role;
select pg_temp.act_as('85000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$update ingredient_products set unit='g'$q$,array['P0050'],'118-10');
select pg_temp.expect_error($q$update recipes set base_portions=27$q$,array['P0050'],'118-11');
select pg_temp.expect_error($q$update recipe_ingredients set quantity=9$q$,array['P0050'],'118-12');
select pg_temp.expect_error($q$update suppliers set name='Altro'$q$,array['P0050'],'118-13');
select pg_temp.expect_error($q$delete from ingredient_batches$q$,array['P0050'],'118-14');
select pg_temp.expect_error($q$update pos_events set status='processed'$q$,array['P0050'],'118-15');
select pg_temp.expect_error($q$insert into product_mappings(organization_id,source,external_product_ref,recipe_id) values(current_organization_id(),'pos:mipos','X','85000000-4444-4000-8000-0000000000a1')$q$,array['P0050'],'118-16');
rollback;
