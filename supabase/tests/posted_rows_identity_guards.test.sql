-- =============================================================================
-- posted_rows_identity_guards.test.sql — Chiusura P0 · round 2, P1 (migration 080).
--   A) assert_org_writer: senza autenticazione → P0001, senza org → P0043 su TUTTI i
--      10 writer della 074 (prima: dispatch P0044, scarto bozza P0001);
--   B) riga di ricevimento con qty_posted > 0: prodotto, unità e riga d'ordine
--      immutabili (client e writer privilegiato); controfattuale col trigger spento;
--      le modifiche legittime restano;
--   C) piano: viewer escluso dalle scritture dirette su testata e righe; ricetta e
--      piano di una riga contabilizzata immutabili; la riga non si elimina;
--      controfattuale; save_production_plan (owner) invariato.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '80000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'p1r2-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '80000000-0000-0000-0000-0000000000a2', 'authenticated', 'authenticated', 'p1r2-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '80000000-0000-0000-0000-0000000000c1', 'authenticated', 'authenticated', 'p1r2-noorg@test.local');
insert into organizations (id, name, slug, account_type) values
  ('80000000-0000-0000-0000-00000000000a', 'P1r2 Org A', 'p1r2-org-a', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('80000000-0000-0000-0000-00000000000a', '80000000-0000-0000-0000-0000000000a1', 'owner'),
  ('80000000-0000-0000-0000-00000000000a', '80000000-0000-0000-0000-0000000000a2', 'viewer');
insert into suppliers (id, organization_id, name, email) values
  ('80000000-0000-0000-0000-0000000005a1', '80000000-0000-0000-0000-00000000000a', 'Sup A', 'p1r2a@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('80000000-0000-0000-0000-0000000001a1', '80000000-0000-0000-0000-00000000000a', '80000000-0000-0000-0000-0000000005a1', 'Farina A', 'kg'),
  ('80000000-0000-0000-0000-0000000001a2', '80000000-0000-0000-0000-00000000000a', '80000000-0000-0000-0000-0000000005a1', 'Zucchero A', 'kg');
insert into recipes (id, organization_id, name, base_portions) values
  ('80000000-0000-0000-0000-0000000007a1', '80000000-0000-0000-0000-00000000000a', 'Torta A', 8),
  ('80000000-0000-0000-0000-0000000007a2', '80000000-0000-0000-0000-00000000000a', 'Crostata A', 8),
  ('80000000-0000-0000-0000-0000000007a3', '80000000-0000-0000-0000-00000000000a', 'Sbrisolona A', 8);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', 'authenticated')::text
         else json_build_object('sub', p_uid::text, 'role', 'authenticated')::text end, true);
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

-- ═══ A) contratto uniforme di assert_org_writer ══════════════════════════════
create temp table writer_calls (label text, q text);
insert into writer_calls values
  ('ddt_prices', $q$select public.ddt_prices(gen_random_uuid(),'a',gen_random_uuid())$q$),
  ('confirm_invoice_vat', $q$select public.confirm_invoice_vat(gen_random_uuid(),'{}','[]')$q$),
  ('receive_invoice_items', $q$select public.receive_invoice_items('{}',gen_random_uuid())$q$),
  ('prepare_shared_receipt', $q$select public.prepare_shared_receipt(gen_random_uuid(),'{}')$q$),
  ('link_shared_receipt', $q$select public.link_shared_receipt(gen_random_uuid(),gen_random_uuid())$q$),
  ('prepare_shared_arrival', $q$select public.prepare_shared_arrival(gen_random_uuid(),'{}')$q$),
  ('review_shared_arrival', $q$select public.review_shared_arrival(gen_random_uuid(),'{}','{}')$q$),
  ('edit_ingredient', $q$select public.edit_ingredient(gen_random_uuid(),now(),'{}')$q$),
  ('record_demand_observation', $q$select public.record_demand_observation(current_date,array[gen_random_uuid()],'available','[]',gen_random_uuid())$q$),
  ('save_customer_quote', $q$select public.save_customer_quote(null,null,'{}',gen_random_uuid())$q$),
  ('decide_customer_quote', $q$select public.decide_customer_quote(gen_random_uuid(),1,true,gen_random_uuid())$q$),
  ('plan_customer_order', $q$select public.plan_customer_order(gen_random_uuid(),gen_random_uuid())$q$),
  ('complete_customer_prices', $q$select public.complete_customer_prices(gen_random_uuid(),'[]',gen_random_uuid())$q$),
  ('record_customer_payment', $q$select public.record_customer_payment(gen_random_uuid(),'deposit',1,0,gen_random_uuid())$q$),
  ('register_pickup_sale', $q$select public.register_pickup_sale(gen_random_uuid(),'{}',0,0,gen_random_uuid())$q$),
  ('receive_in_full', $q$select public.receive_in_full(gen_random_uuid())$q$),
  ('create_recipe_with_lines', $q$select public.create_recipe_with_lines(gen_random_uuid(),'{}','[]')$q$),
  ('reconcile_inventory_lots', $q$select public.reconcile_inventory_lots(gen_random_uuid(),0,'[]','Prova',gen_random_uuid())$q$),
  ('assign_ingredient_batch', $q$select public.assign_ingredient_batch(gen_random_uuid(),null,null,current_date,1,'kg',null)$q$),
  ('move_plan_items', $q$select public.move_plan_items('{}'::jsonb,gen_random_uuid())$q$),
  ('record_inventory_movement_once', $q$select public.record_inventory_movement_once(gen_random_uuid(),gen_random_uuid(),'initial_stock',1,'kg')$q$),
  ('complete_purchase_receipt', $q$select public.complete_purchase_receipt(gen_random_uuid())$q$),
  ('complete_production_plan',  $q$select public.complete_production_plan(gen_random_uuid())$q$),
  ('save_production_plan/4',    $q$select public.save_production_plan(null, current_date + 40, null, null)$q$),
  ('save_production_plan/5',    $q$select public.save_production_plan(null, current_date + 41, null, null, gen_random_uuid())$q$),
  ('create_customer_order/8',   $q$select public.create_customer_order('C', null, null, current_date + 2, null, null, 0, '[]'::jsonb)$q$),
  ('create_customer_order/9',   $q$select public.create_customer_order('C', null, null, current_date + 2, null, null, 0, '[]'::jsonb, gen_random_uuid())$q$),
  ('begin_order_dispatch',      $q$select * from public.begin_order_dispatch(gen_random_uuid(), 'email')$q$),
  ('record_order_dispatch',     $q$select public.record_order_dispatch(gen_random_uuid(), gen_random_uuid(), 'delivered', null)$q$),
  ('receive_marketplace_order', $q$select public.receive_marketplace_order(gen_random_uuid())$q$),
  ('discard_work_draft',        $q$select public.discard_work_draft('production_plan', '')$q$),
  ('apply_receipt_scan',        $q$select public.apply_receipt_scan(gen_random_uuid(), null, '{"kind":"increment","qty":1}'::jsonb)$q$),
  ('set_supplier_item_link',    $q$select public.set_supplier_item_link(gen_random_uuid(), 'code:X1', 'X1', 'Articolo', null)$q$),
  ('receive_delivery_note',     $q$select public.receive_delivery_note('{"mode":"catalog","supplier_id":null,"lines":[{"kind":"open"}]}'::jsonb, gen_random_uuid())$q$),
  ('attach_receipt_document',   $q$select public.attach_receipt_document(gen_random_uuid(), gen_random_uuid())$q$),
  ('set_receipt_supplier',      $q$select public.set_receipt_supplier(gen_random_uuid(), gen_random_uuid())$q$),
  ('add_practice_supplier',     $q$select public.add_practice_supplier(gen_random_uuid(), 'Fornitore', null, null, null)$q$);
grant select on writer_calls to authenticated;

-- censimento delle firme con il controllo: 10 firme / 8 nomi dalla 074, più le 8 firme / 8 nomi
-- di vendite e ordini dalla 085 (provate una per una in writer_roles_sales_orders.test.sql)
-- e apply_receipt_scan dalla 091 (qui nel contratto uniforme; il resto in reduction_receiving_documents.test.sql),
-- più le 3 firme / 3 nomi della 094 (collegamento articolo, DDT → catalogo e ricevimento, allegato:
-- qui nel contratto uniforme; il resto in ddt_catalog_receiving.test.sql), più le 2 firme / 2 nomi della 100
-- (fornitore della pratica: sceglierlo e aggiungerlo, qui nel contratto uniforme)
-- e le firme della 113 per i movimenti manuali e della 117 per gli spostamenti di piano.
-- Le migrazioni 123 e 124 aggiungono sei firme per preventivi, prenotazioni e incassi.
-- La 134 aggiunge la registrazione di disponibilità al banco.
-- La 140 aggiunge la modifica atomica della scheda ingrediente.
-- La 148 aggiunge la conferma separata dei prezzi provvisori del DDT.
-- Le 141–145 aggiungono IVA, arrivo da fattura e tre firme per il ricevimento condiviso.
-- Il wrapper prepare_shared_arrival passa dal controllo della funzione sottostante.
-- Dalla 125 alla 127 si aggiungono la creazione della ricetta, il ricevimento totale e il conteggio dei lotti.
do $$ declare n int; begin
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public' and p.prosrc like '%assert_org_writer(%' and p.proname <> 'assert_org_writer';
  if n <> 44 then raise exception '[080-A0] attese 44 firme con assert_org_writer, trovate %', n; end if;
  select count(distinct p.proname) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public' and p.prosrc like '%assert_org_writer(%' and p.proname <> 'assert_org_writer';
  if n <> 42 then raise exception '[080-A0] attesi 42 nomi con assert_org_writer, trovati %', n; end if;
end $$;

select pg_temp.act_as('80000000-0000-0000-0000-0000000000c1');  -- autenticato, senza org
do $$ declare r record; begin
  for r in select * from writer_calls loop
    perform pg_temp.expect_error(r.q, array['P0043'], '080-A1 senza org ' || r.label);
  end loop;
end $$;
reset role;
select pg_temp.act_as(null);  -- non autenticato
do $$ declare r record; begin
  for r in select * from writer_calls loop
    perform pg_temp.expect_error(r.q, array['P0001'], '080-A2 non autenticato ' || r.label);
  end loop;
end $$;
reset role;
select pg_temp.act_as('80000000-0000-0000-0000-0000000000a2');  -- viewer: invariato
do $$ declare r record; begin
  for r in select * from writer_calls loop
    perform pg_temp.expect_error(r.q, array['P0050'], '080-A3 viewer ' || r.label);
  end loop;
end $$;
reset role;

-- ═══ B) ricevimento: identità della riga contabilizzata ══════════════════════
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('80000000-0000-0000-0000-0000000009a1', '80000000-0000-0000-0000-00000000000a', '80000000-0000-0000-0000-0000000005a1',
   'confirmed', current_date, now(), '80000000-0000-0000-0000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('80000000-0000-0000-0000-000000000e01', '80000000-0000-0000-0000-0000000009a1', '80000000-0000-0000-0000-0000000001a1', 10, 4, 'kg'),
  ('80000000-0000-0000-0000-000000000e02', '80000000-0000-0000-0000-0000000009a1', '80000000-0000-0000-0000-0000000001a2', 10, 0, 'kg');
insert into purchase_receipts (id, organization_id, mode, supplier_id, purchase_order_id, status, created_by) values
  ('80000000-0000-0000-0000-0000000008a1', '80000000-0000-0000-0000-00000000000a', 'bakery', '80000000-0000-0000-0000-0000000005a1',
   '80000000-0000-0000-0000-0000000009a1', 'partial', '80000000-0000-0000-0000-0000000000a1');
-- riga già contabilizzata (4 kg) e riga non ancora contabilizzata, scritte come postgres
insert into purchase_receipt_lines (id, receipt_id, product_id, order_line_item_id, raw_product_name, qty_expected, qty_received, qty_posted, unit, line_status) values
  ('80000000-0000-0000-0000-00000000c0a1', '80000000-0000-0000-0000-0000000008a1', '80000000-0000-0000-0000-0000000001a1',
   '80000000-0000-0000-0000-000000000e01', 'Farina A', 10, 4, 4, 'kg', 'matched'),
  ('80000000-0000-0000-0000-00000000c0a2', '80000000-0000-0000-0000-0000000008a1', '80000000-0000-0000-0000-0000000001a1',
   null, 'Farina A', null, 0, 0, 'kg', 'matched');

select pg_temp.act_as('80000000-0000-0000-0000-0000000000a1');  -- owner, scrittura diretta
select pg_temp.expect_error($q$update purchase_receipt_lines set product_id = '80000000-0000-0000-0000-0000000001a2' where id = '80000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '080-B1 prodotto di una riga contabilizzata');
select pg_temp.expect_error($q$update purchase_receipt_lines set unit = 'g' where id = '80000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '080-B2 unità di una riga contabilizzata');
select pg_temp.expect_error($q$update purchase_receipt_lines set order_line_item_id = '80000000-0000-0000-0000-000000000e02' where id = '80000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '080-B3 riga d''ordine di una riga contabilizzata');
select pg_temp.expect_error($q$update purchase_receipt_lines set order_line_item_id = null where id = '80000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '080-B4 scollegare la riga d''ordine');
-- legittimo: ricevere di più sulla stessa riga; cambiare prodotto a una riga non contabilizzata
update purchase_receipt_lines set qty_received = 6, lot_number = 'L-2' where id = '80000000-0000-0000-0000-00000000c0a1';
update purchase_receipt_lines set product_id = '80000000-0000-0000-0000-0000000001a2' where id = '80000000-0000-0000-0000-00000000c0a2';
reset role;
-- anche da writer privilegiato (definer / service role): prodotto e unità fermi
select pg_temp.expect_error($q$update purchase_receipt_lines set product_id = '80000000-0000-0000-0000-0000000001a2' where id = '80000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '080-B5 prodotto da writer privilegiato');
-- eccezione dichiarata: la conferma collega null → riga d'ordine univoca
update purchase_receipt_lines set qty_posted = 1, qty_received = 1 where id = '80000000-0000-0000-0000-00000000c0a2';
update purchase_receipt_lines set order_line_item_id = '80000000-0000-0000-0000-000000000e02' where id = '80000000-0000-0000-0000-00000000c0a2';
do $$ begin
  if (select qty_received from purchase_receipt_lines where id = '80000000-0000-0000-0000-00000000c0a1') <> 6
     or (select order_line_item_id from purchase_receipt_lines where id = '80000000-0000-0000-0000-00000000c0a2') is distinct from '80000000-0000-0000-0000-000000000e02' then
    raise exception '[080-B6] modifiche legittime non applicate';
  end if;
end $$;
-- controfattuale: senza la guardia 080 la stessa scrittura dell'owner passa (difetto dello spot-check)
alter table purchase_receipt_lines disable trigger trg_receipt_line_posted_identity_guard;
select pg_temp.act_as('80000000-0000-0000-0000-0000000000a1');
update purchase_receipt_lines set product_id = '80000000-0000-0000-0000-0000000001a2', unit = 'g' where id = '80000000-0000-0000-0000-00000000c0a1';
reset role;
do $$ begin
  if (select product_id from purchase_receipt_lines where id = '80000000-0000-0000-0000-00000000c0a1') <> '80000000-0000-0000-0000-0000000001a2' then
    raise exception '[080-B7] controfattuale: senza guardia la scrittura doveva passare';
  end if;
end $$;
update purchase_receipt_lines set product_id = '80000000-0000-0000-0000-0000000001a1', unit = 'kg' where id = '80000000-0000-0000-0000-00000000c0a1';
alter table purchase_receipt_lines enable trigger trg_receipt_line_posted_identity_guard;

-- ═══ C) piano di produzione ══════════════════════════════════════════════════
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('80000000-0000-0000-0000-0000000006a1', '80000000-0000-0000-0000-00000000000a', current_date + 31, 'draft', '80000000-0000-0000-0000-0000000000a1');
-- riga con 2 infornate già contabilizzate (produzione rapida) e riga senza
insert into production_plan_items (id, production_plan_id, recipe_id, batch_count, posted_batch_count) values
  ('80000000-0000-0000-0000-00000000d0a1', '80000000-0000-0000-0000-0000000006a1', '80000000-0000-0000-0000-0000000007a1', 3, 2),
  ('80000000-0000-0000-0000-00000000d0a2', '80000000-0000-0000-0000-0000000006a1', '80000000-0000-0000-0000-0000000007a2', 1, 0);

select pg_temp.act_as('80000000-0000-0000-0000-0000000000a2');  -- viewer
select pg_temp.expect_error($q$update production_plan_items set batch_count = 5 where id = '80000000-0000-0000-0000-00000000d0a2'$q$, array['P0050'], '080-C1 viewer modifica una riga');
select pg_temp.expect_error($q$insert into production_plan_items (production_plan_id, recipe_id, batch_count) values ('80000000-0000-0000-0000-0000000006a1', '80000000-0000-0000-0000-0000000007a2', 1)$q$, array['P0050'], '080-C2 viewer aggiunge una riga');
select pg_temp.expect_error($q$delete from production_plan_items where id = '80000000-0000-0000-0000-00000000d0a2'$q$, array['P0050'], '080-C3 viewer elimina una riga');
select pg_temp.expect_error($q$update production_plans set notes = 'x' where id = '80000000-0000-0000-0000-0000000006a1'$q$, array['P0050'], '080-C4 viewer modifica il piano');
select pg_temp.expect_error($q$insert into production_plans (organization_id, plan_date, status, created_by) values ('80000000-0000-0000-0000-00000000000a', current_date + 50, 'draft', '80000000-0000-0000-0000-0000000000a2')$q$, array['P0050'], '080-C5 viewer crea un piano');
reset role;

select pg_temp.act_as('80000000-0000-0000-0000-0000000000a1');  -- owner
select pg_temp.expect_error($q$update production_plan_items set recipe_id = '80000000-0000-0000-0000-0000000007a2' where id = '80000000-0000-0000-0000-00000000d0a1'$q$, array['P0051'], '080-C6 ricetta di una riga contabilizzata');
select pg_temp.expect_error($q$delete from production_plan_items where id = '80000000-0000-0000-0000-00000000d0a1'$q$, array['P0051'], '080-C7 eliminare una riga contabilizzata');
-- legittimo: più infornate sulla riga contabilizzata, ricetta della riga non contabilizzata, note del piano
update production_plan_items set batch_count = 4, notes = 'n' where id = '80000000-0000-0000-0000-00000000d0a1';
update production_plan_items set recipe_id = '80000000-0000-0000-0000-0000000007a3' where id = '80000000-0000-0000-0000-00000000d0a2';
update production_plans set notes = 'ok' where id = '80000000-0000-0000-0000-0000000006a1';
-- writer canonico: sostituisce le righe tenendo il contatore sulla stessa ricetta
select public.save_production_plan('80000000-0000-0000-0000-0000000006a1', current_date + 31, 'ok',
  '[{"recipe_id":"80000000-0000-0000-0000-0000000007a1","batch_count":5}]'::jsonb);
reset role;
select pg_temp.expect_error($q$update production_plan_items set recipe_id = '80000000-0000-0000-0000-0000000007a2' where production_plan_id = '80000000-0000-0000-0000-0000000006a1' and posted_batch_count > 0$q$, array['P0051'], '080-C8 ricetta da writer privilegiato');
do $$ begin
  if (select count(*) from production_plan_items where production_plan_id = '80000000-0000-0000-0000-0000000006a1') <> 1
     or (select posted_batch_count from production_plan_items where production_plan_id = '80000000-0000-0000-0000-0000000006a1') <> 2 then
    raise exception '[080-C9] save_production_plan non ha mantenuto il contatore sulla ricetta';
  end if;
end $$;
-- controfattuale: senza la guardia 080 viewer e cambio di ricetta passano
alter table production_plan_items disable trigger trg_plan_item_client_write_guard;
select pg_temp.act_as('80000000-0000-0000-0000-0000000000a1');
update production_plan_items set recipe_id = '80000000-0000-0000-0000-0000000007a2' where production_plan_id = '80000000-0000-0000-0000-0000000006a1';
reset role;
do $$ begin
  if (select recipe_id from production_plan_items where production_plan_id = '80000000-0000-0000-0000-0000000006a1') <> '80000000-0000-0000-0000-0000000007a2' then
    raise exception '[080-C10] controfattuale: senza guardia il cambio di ricetta doveva passare';
  end if;
end $$;
alter table production_plan_items enable trigger trg_plan_item_client_write_guard;

select '080 posted_rows_identity_guards: OK' as result;
rollback;
