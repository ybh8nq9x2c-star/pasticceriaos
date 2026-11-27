-- =============================================================================
-- price_precision.test.sql — Pre-V7, migration 070 (precisione dei prezzi convertiti).
--   1. €0,45/kg su un prodotto in g = 0,00045 €/g ESATTO (069: 0,0005, +11%)
--   2. €1,20/l e €1,35/l su un prodotto in ml = 0,0012 / 0,00135
--   3. prezzo dato direttamente al grammo: il registro non lo tronca
--   4. cambio di unità: riproiezione g → kg → g senza perdita
--   5. viste ricreate: stesso risultato su un caso noto, security_invoker, ACL
--      come le viste non toccate, RLS dell'org chiamante
--   6. v_ingredient_purchase_stats: first/last price e quantità nell'unità del
--      PRODOTTO; NULL se la riga non è convertibile
-- Controllo negativo (documentato in UX_REMEDIATION_REPORT.md, «Pre-V7»): la
-- stessa suite su una catena ferma alla 069 fallisce su PP-1a con 0.0005.
--     psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/price_precision.test.sql
-- Gira in transazione e fa ROLLBACK: non lascia dati.
-- =============================================================================

begin;

-- ── Fixture (ruolo migration) ────────────────────────────────────────────────
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '70a11111-1111-1111-1111-111111111111', 'authenticated', 'authenticated', 'pp-ownerA@test.local'),
  ('00000000-0000-0000-0000-000000000000', '70a33333-3333-3333-3333-333333333333', 'authenticated', 'authenticated', 'pp-ownerB@test.local');

insert into organizations (id, name, slug, account_type) values
  ('70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'PP Pasticceria A', 'pp-a', 'customer'),
  ('70bbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'PP Pasticceria B', 'pp-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '70a11111-1111-1111-1111-111111111111', 'owner'),
  ('70bbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '70a33333-3333-3333-3333-333333333333', 'owner');

insert into suppliers (id, organization_id, name, email) values
  ('70e00000-0000-0000-0000-0000000005a1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'PP Molino', 'pp-molino@test.local');

-- Prodotti senza prezzo: i prezzi passano dal registro (RPC), come nell'app.
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('70e00000-0000-0000-0000-0000000000f1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '70e00000-0000-0000-0000-0000000005a1', 'PP Farina',  'g'),
  ('70e00000-0000-0000-0000-0000000000a1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', null, 'PP Latte',   'ml'),
  ('70e00000-0000-0000-0000-0000000000a2', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', null, 'PP Panna',   'ml'),
  ('70e00000-0000-0000-0000-0000000000c1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', null, 'PP Vaniglia','g'),
  ('70e00000-0000-0000-0000-0000000000e1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', null, 'PP Uova',    'pz');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

-- ═════════════ 1–3. proiezione alla scala 8 ══════════════════════════════════
select pg_temp.act_as('70a11111-1111-1111-1111-111111111111');
do $$ declare p numeric; e numeric; begin
  perform record_ingredient_price('70e00000-0000-0000-0000-0000000000f1', 0.45, 'kg', 'manual');
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000f1';
  assert p = 0.00045, 'PP-1a: €0,45/kg su un prodotto in g = 0.00045 €/g esatto, trovato ' || p;
  assert p * 1000 = 0.45, 'PP-1b: riportato al kg torna 0,45 (nessun +11%), trovato ' || (p * 1000);

  perform record_ingredient_price('70e00000-0000-0000-0000-0000000000a1', 1.20, 'l', 'manual');
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000a1';
  assert p = 0.0012, 'PP-2a: €1,20/l su un prodotto in ml = 0.0012 €/ml, trovato ' || p;
  perform record_ingredient_price('70e00000-0000-0000-0000-0000000000a2', 1.35, 'l', 'manual');
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000a2';
  assert p = 0.00135, 'PP-2b: €1,35/l su un prodotto in ml = 0.00135 €/ml (069: 0.0014), trovato ' || p;

  -- prezzo dato al grammo: né il registro né la proiezione lo arrotondano a 4
  perform record_ingredient_price('70e00000-0000-0000-0000-0000000000c1', 0.00045, 'g', 'manual');
  select e.unit_price into e from ingredient_price_events e
   where e.ingredient_product_id = '70e00000-0000-0000-0000-0000000000c1' order by seq desc limit 1;
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000c1';
  assert e = 0.00045 and p = 0.00045, format('PP-3a: 0,00045 €/g resta tale nel registro (%s) e nella proiezione (%s)', e, p);
end $$;

-- ═════════════ 4. cambio di unità: riproiezione senza perdita ════════════════
-- (il client può cambiare l'unità: il guard riproietta l'ultimo evento)
update ingredient_products set unit = 'kg' where id = '70e00000-0000-0000-0000-0000000000f1';
do $$ declare p numeric; begin
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000f1';
  assert p = 0.45, 'PP-4a: g → kg: 0.45 €/kg, trovato ' || p;
end $$;
update ingredient_products set unit = 'g' where id = '70e00000-0000-0000-0000-0000000000f1';
do $$ declare p numeric; begin
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000f1';
  assert p = 0.00045, 'PP-4b: kg → g di nuovo: 0.00045 €/g, nessuna perdita, trovato ' || p;
end $$;
-- evento al grammo, prodotto portato a kg e ritorno: 0,00045 €/g ↔ 0,45 €/kg
update ingredient_products set unit = 'kg' where id = '70e00000-0000-0000-0000-0000000000c1';
do $$ declare p numeric; begin
  select unit_price into p from ingredient_products where id = '70e00000-0000-0000-0000-0000000000c1';
  assert p = 0.45, 'PP-4c: evento in g, prodotto in kg: 0.45 €/kg, trovato ' || p;
end $$;
reset role;

-- ═════════════ 5. viste ricreate: caso noto ══════════════════════════════════
-- Crema: 200 g farina (0,00045) + 100 ml panna (0,00135), 1 porzione.
--   batch_cost = 0,09 + 0,135 = 0,225 (con la 069: 0,10 + 0,14 = 0,24)
insert into recipes (id, organization_id, name, base_portions, sell_price_per_portion) values
  ('70e00000-0000-0000-0000-0000000007e1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'PP Crema', 1, 0.45);
insert into recipe_ingredients (id, recipe_id, ingredient_product_id, quantity, unit) values
  ('70e00000-0000-0000-0000-000000000d01', '70e00000-0000-0000-0000-0000000007e1', '70e00000-0000-0000-0000-0000000000f1', 200, 'g'),
  ('70e00000-0000-0000-0000-000000000d02', '70e00000-0000-0000-0000-0000000007e1', '70e00000-0000-0000-0000-0000000000a2', 0.1, 'l');
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('70e00000-0000-0000-0000-0000000009d1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', current_date + 1, 'draft', '70a11111-1111-1111-1111-111111111111');
insert into production_plan_items (production_plan_id, recipe_id, batch_count) values
  ('70e00000-0000-0000-0000-0000000009d1', '70e00000-0000-0000-0000-0000000007e1', 2);
insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold) values
  ('70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '70e00000-0000-0000-0000-0000000000f1', 'g', 100, 1000)
on conflict (organization_id, ingredient_product_id)
  do update set current_quantity = excluded.current_quantity, min_threshold = excluded.min_threshold;

-- opzioni e ACL: come prima della 070 e come le viste non toccate (v_open_orders, 021)
do $$ declare v text; acl_ref aclitem[]; begin
  select relacl into acl_ref from pg_class where oid = 'public.v_open_orders'::regclass;
  foreach v in array array['v_low_stock_alerts','v_inventory_stock_full','v_ingredient_requirements',
                           'v_recipe_costs','v_recipe_cost_breakdown','v_ingredient_purchase_stats'] loop
    assert (select reloptions from pg_class where oid = ('public.' || v)::regclass) = array['security_invoker=on'],
      'PP-5a: ' || v || ' ricreata con security_invoker = on';
    assert (select relacl from pg_class where oid = ('public.' || v)::regclass) = acl_ref,
      'PP-5b: ' || v || ' ha la stessa ACL delle viste non toccate';
  end loop;
  assert obj_description('public.v_recipe_costs'::regclass, 'pg_class') like 'Food cost reale per ricetta%',
    'PP-5c: commento della vista conservato';
  assert (select format_type(atttypid, atttypmod) from pg_attribute
          where attrelid = 'public.ingredient_products'::regclass and attname = 'unit_price') = 'numeric(18,8)',
    'PP-5d: ingredient_products.unit_price è numeric(18,8)';
  assert (select format_type(atttypid, atttypmod) from pg_attribute
          where attrelid = 'public.ingredient_price_events'::regclass and attname = 'unit_price') = 'numeric(18,8)',
    'PP-5e: ingredient_price_events.unit_price è numeric(18,8)';
end $$;

select pg_temp.act_as('70a11111-1111-1111-1111-111111111111');
do $$ declare r record; begin
  select * into r from v_recipe_costs where recipe_id = '70e00000-0000-0000-0000-0000000007e1';
  assert r.ingredient_count = 2 and r.priced_ingredient_count = 2, 'PP-5f: due ingredienti con prezzo';
  assert r.batch_cost = 0.225, 'PP-5g: v_recipe_costs.batch_cost = 0.225 (069: 0.24), trovato ' || r.batch_cost;
  assert r.cost_per_portion = 0.225, 'PP-5h: cost_per_portion = 0.225, trovato ' || r.cost_per_portion;
  assert r.margin_pct = 50.0, 'PP-5i: margine (0,45 − 0,225)/0,45 = 50.0%, trovato ' || r.margin_pct;

  select * into r from v_recipe_cost_breakdown where recipe_ingredient_id = '70e00000-0000-0000-0000-000000000d01';
  assert r.unit_price = 0.00045 and r.price_unit = 'g' and r.line_cost = 0.09,
    format('PP-5j: breakdown farina 200 g × 0.00045 = 0.09 (prezzo %s, riga %s)', r.unit_price, r.line_cost);
  select * into r from v_recipe_cost_breakdown where recipe_ingredient_id = '70e00000-0000-0000-0000-000000000d02';
  assert r.line_cost = 0.135, 'PP-5k: breakdown panna 0,1 l = 100 ml × 0.00135 = 0.135, trovato ' || r.line_cost;

  select * into r from v_ingredient_requirements
   where production_plan_id = '70e00000-0000-0000-0000-0000000009d1'
     and ingredient_product_id = '70e00000-0000-0000-0000-0000000000f1';
  assert r.total_required = 400 and r.current_stock = 100 and r.estimated_shortage = 300,
    'PP-5l: fabbisogno 2 × 200 g, giacenza 100, mancano 300 g';
  assert r.current_unit_price = 0.00045 and r.estimated_shortage_cost = 0.135,
    format('PP-5m: costo mancanza 300 × 0.00045 = 0.135, trovato %s', r.estimated_shortage_cost);

  select * into r from v_inventory_stock_full where ingredient_product_id = '70e00000-0000-0000-0000-0000000000f1';
  assert r.unit_price = 0.00045 and r.stock_status = 'critical' and r.deficit = 900,
    format('PP-5n: magazzino: prezzo 0.00045, critico, deficit 900 (%s, %s, %s)', r.unit_price, r.stock_status, r.deficit);
  select * into r from v_low_stock_alerts where ingredient_product_id = '70e00000-0000-0000-0000-0000000000f1';
  assert r.unit_price = 0.00045 and r.alert_level = 'critical' and r.supplier_name = 'PP Molino',
    'PP-5o: allerta sotto soglia con prezzo 0.00045 e fornitore';
end $$;
reset role;

-- RLS: le viste restano security_invoker → l'org B non vede nulla di A
select pg_temp.act_as('70a33333-3333-3333-3333-333333333333');
do $$ begin
  assert (select count(*) from v_recipe_costs          where organization_id = '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 0, 'PP-5p: v_recipe_costs isolata';
  assert (select count(*) from v_recipe_cost_breakdown where organization_id = '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 0, 'PP-5q: v_recipe_cost_breakdown isolata';
  assert (select count(*) from v_inventory_stock_full  where organization_id = '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 0, 'PP-5r: v_inventory_stock_full isolata';
  assert (select count(*) from v_ingredient_requirements where organization_id = '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 0, 'PP-5s: v_ingredient_requirements isolata';
  assert (select count(*) from v_low_stock_alerts      where organization_id = '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') = 0, 'PP-5t: v_low_stock_alerts isolata';
end $$;
reset role;

-- ═════════════ 6. «ultimo prezzo» di Analisi nell'unità del prodotto ═════════
-- Farina (g): ordine 1 a €0,40/kg × 10 kg, ordine 2 a €0,45/kg × 5 kg (più recente).
-- Uova (pz): una riga in kg (non convertibile) → prezzo e quantità NULL.
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('70e00000-0000-0000-0000-0000000009a1', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '70e00000-0000-0000-0000-0000000005a1',
   'received', current_date - 10, now() - interval '11 days', '70a11111-1111-1111-1111-111111111111'),
  ('70e00000-0000-0000-0000-0000000009a2', '70aaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '70e00000-0000-0000-0000-0000000005a1',
   'received', current_date - 2, now() - interval '3 days', '70a11111-1111-1111-1111-111111111111');
insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit, unit_price_snapshot) values
  ('70e00000-0000-0000-0000-0000000009a1', '70e00000-0000-0000-0000-0000000000f1', 10, 10, 'kg', 0.40),
  ('70e00000-0000-0000-0000-0000000009a2', '70e00000-0000-0000-0000-0000000000f1',  5,  5, 'kg', 0.45),
  ('70e00000-0000-0000-0000-0000000009a2', '70e00000-0000-0000-0000-0000000000e1',  2,  2, 'kg', 3.00);
insert into order_status_history (purchase_order_id, from_status, to_status, changed_at) values
  ('70e00000-0000-0000-0000-0000000009a1', 'confirmed', 'received', now() - interval '10 days'),
  ('70e00000-0000-0000-0000-0000000009a2', 'confirmed', 'received', now() - interval '2 days');

select pg_temp.act_as('70a11111-1111-1111-1111-111111111111');
do $$ declare r record; begin
  select * into r from v_ingredient_purchase_stats where ingredient_product_id = '70e00000-0000-0000-0000-0000000000f1';
  assert r.unit = 'g', 'PP-6a: la vista espone l''unità del prodotto (g)';
  assert r.last_price = 0.00045, 'PP-6b: last_price €0,45/kg → 0.00045 €/g (prima: 0.45 mostrato come €/g), trovato ' || r.last_price;
  assert r.first_price = 0.0004, 'PP-6c: first_price €0,40/kg → 0.0004 €/g, trovato ' || r.first_price;
  assert r.total_quantity = 15000, 'PP-6d: 10 kg + 5 kg = 15000 g, trovato ' || r.total_quantity;
  assert r.total_spend = 6.25 and r.orders_count = 2, format('PP-6e: spesa 4,00 + 2,25 = 6,25 su 2 ordini (%s, %s)', r.total_spend, r.orders_count);

  select * into r from v_ingredient_purchase_stats where ingredient_product_id = '70e00000-0000-0000-0000-0000000000e1';
  assert r.last_price is null and r.first_price is null and r.total_quantity is null,
    'PP-6f: riga in kg su un prodotto a pezzi → prezzo e quantità NULL, non un numero nell''unità sbagliata';
  assert r.total_spend = 6.00, 'PP-6g: la spesa resta (non dipende dall''unità)';
end $$;
reset role;

do $$ begin raise notice 'price_precision: OK'; end $$;

rollback;
