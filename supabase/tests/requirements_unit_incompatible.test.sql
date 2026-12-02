-- =============================================================================
-- requirements_unit_incompatible.test.sql — migration 087 (D7).
-- Il fabbisogno non conta più con fattore 1 le righe ricetta con unità non
-- convertibile nell'unità di magazzino:
--   0) prima: la formula della 070 dava un fabbisogno falso (documentato);
--   1) ingrediente solo incompatibile (g → pz): totale 0, nessun «manca», marcato;
--   2) ingrediente misto (kg → g ok, pz → g no): totale delle sole righe convertibili, marcato;
--   3) gli altri ingredienti: totale, scorta e «manca» invariati;
--   4) bozze d'ordine dai mancanti: la riga incompatibile non c'è, la quota
--      convertibile dell'ingrediente misto sì;
--   5) contratto: colonne precedenti invariate e in ordine, security_invoker, grant.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '87000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'd7-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '87000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'd7-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('87000000-1111-4000-8000-00000000000a', 'D7 Org', 'd7-org', 'customer'),
  ('87000000-1111-4000-8000-00000000000b', 'D7 Altra', 'd7-other', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('87000000-1111-4000-8000-00000000000a', '87000000-0000-4000-8000-0000000000a1', 'owner'),
  ('87000000-1111-4000-8000-00000000000b', '87000000-0000-4000-8000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('87000000-2222-4000-8000-0000000000a1', '87000000-1111-4000-8000-00000000000a', 'Molino D7', 'd7@test.local');

-- Farina a kg, Uova a PEZZI, Zucchero a grammi.
insert into ingredient_products (id, organization_id, name, unit, unit_price, supplier_id) values
  ('87000000-3333-4000-8000-0000000000f1', '87000000-1111-4000-8000-00000000000a', 'Farina D7',   'kg', 1.20,  '87000000-2222-4000-8000-0000000000a1'),
  ('87000000-3333-4000-8000-0000000000e1', '87000000-1111-4000-8000-00000000000a', 'Uova D7',     'pz', 0.30,  '87000000-2222-4000-8000-0000000000a1'),
  ('87000000-3333-4000-8000-0000000000c1', '87000000-1111-4000-8000-00000000000a', 'Zucchero D7', 'g',  0.002, '87000000-2222-4000-8000-0000000000a1');

insert into recipes (id, organization_id, name, base_portions) values
  ('87000000-4444-4000-8000-0000000007e1', '87000000-1111-4000-8000-00000000000a', 'Frolla D7', 10),
  ('87000000-4444-4000-8000-0000000007e2', '87000000-1111-4000-8000-00000000000a', 'Glassa D7', 10);
insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values
  ('87000000-4444-4000-8000-0000000007e1', '87000000-3333-4000-8000-0000000000f1', 500, 'g'),   -- g → kg: convertibile
  ('87000000-4444-4000-8000-0000000007e1', '87000000-3333-4000-8000-0000000000e1', 200, 'g'),   -- g → pz: NON convertibile
  ('87000000-4444-4000-8000-0000000007e1', '87000000-3333-4000-8000-0000000000c1', 0.2, 'kg'),  -- kg → g: convertibile
  ('87000000-4444-4000-8000-0000000007e2', '87000000-3333-4000-8000-0000000000c1', 3,   'pz');  -- pz → g: NON convertibile

insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('87000000-5555-4000-8000-0000000009d1', '87000000-1111-4000-8000-00000000000a',
   (now() at time zone 'Europe/Rome')::date + 1, 'draft', '87000000-0000-4000-8000-0000000000a1');
insert into production_plan_items (production_plan_id, recipe_id, batch_count) values
  ('87000000-5555-4000-8000-0000000009d1', '87000000-4444-4000-8000-0000000007e1', 2),
  ('87000000-5555-4000-8000-0000000009d1', '87000000-4444-4000-8000-0000000007e2', 1);

insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold) values
  ('87000000-1111-4000-8000-00000000000a', '87000000-3333-4000-8000-0000000000f1', 'kg', 0.4, 0),
  ('87000000-1111-4000-8000-00000000000a', '87000000-3333-4000-8000-0000000000c1', 'g',  100, 0)
on conflict (organization_id, ingredient_product_id)
  do update set current_quantity = excluded.current_quantity;

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

-- 0) prima (070): coalesce(fattore, 1) → 400 «pz» di uova e 403 g di zucchero
do $$
declare v_uova numeric; v_zucchero numeric;
begin
  select sum(ri.quantity * ppi.batch_count * coalesce(unit_conversion_factor(ri.unit, ip.unit), 1))
    filter (where ip.name = 'Uova D7'),
         sum(ri.quantity * ppi.batch_count * coalesce(unit_conversion_factor(ri.unit, ip.unit), 1))
    filter (where ip.name = 'Zucchero D7')
    into v_uova, v_zucchero
  from production_plan_items ppi
  join recipe_ingredients ri on ri.recipe_id = ppi.recipe_id
  join ingredient_products ip on ip.id = ri.ingredient_product_id
  where ppi.production_plan_id = '87000000-5555-4000-8000-0000000009d1';
  assert v_uova = 400 and v_zucchero = 403, format('087-0 la formula della 070 dava 400 e 403, visto %s e %s', v_uova, v_zucchero);
end $$;

select pg_temp.act_as('87000000-0000-4000-8000-0000000000a1');
do $$
declare r record; v_po uuid; v_lines jsonb; n int;
begin
  select count(*) into n from v_ingredient_requirements where production_plan_id = '87000000-5555-4000-8000-0000000009d1';
  assert n = 3, '087 il piano ha tre ingredienti (anche quello escluso resta in elenco), visti ' || n;

  -- 1) solo incompatibile: escluso dal totale, nessun «manca», marcato con la ricetta da correggere
  select * into r from v_ingredient_requirements
   where production_plan_id = '87000000-5555-4000-8000-0000000009d1' and ingredient_name = 'Uova D7';
  assert r.total_required = 0, '087-1a uova: totale 0 (prima 400), visto ' || r.total_required;
  assert r.estimated_shortage = 0 and r.estimated_shortage_cost = 0, '087-1b uova: nessun mancante né costo';
  assert r.unit_incompatible and r.excluded_lines = 1, '087-1c uova: marcata, una riga esclusa';
  assert r.excluded_recipe_ids = array['87000000-4444-4000-8000-0000000007e1']::uuid[], '087-1d uova: ricetta da correggere';

  -- 2) misto: conta solo la riga convertibile (0,2 kg × 2 = 400 g), marcato
  select * into r from v_ingredient_requirements
   where production_plan_id = '87000000-5555-4000-8000-0000000009d1' and ingredient_name = 'Zucchero D7';
  assert r.total_required = 400, '087-2a zucchero: 400 g (prima 403), visto ' || r.total_required;
  assert r.current_stock = 100 and r.estimated_shortage = 300, '087-2b zucchero: manca 300 g';
  assert r.estimated_shortage_cost = 0.6, '087-2c zucchero: costo del mancante 0,60, visto ' || r.estimated_shortage_cost;
  assert r.unit_incompatible and r.excluded_lines = 1
     and r.excluded_recipe_ids = array['87000000-4444-4000-8000-0000000007e2']::uuid[], '087-2d zucchero: marcato, ricetta Glassa';

  -- 3) gli altri restano corretti: 500 g × 2 = 1 kg, in casa 0,4, manca 0,6
  select * into r from v_ingredient_requirements
   where production_plan_id = '87000000-5555-4000-8000-0000000009d1' and ingredient_name = 'Farina D7';
  assert r.total_required = 1 and r.current_stock = 0.4 and r.estimated_shortage = 0.6, '087-3a farina: 1 / 0,4 / 0,6';
  assert r.estimated_shortage_cost = 0.72, '087-3b farina: costo 0,72, visto ' || r.estimated_shortage_cost;
  assert not r.unit_incompatible and r.excluded_lines = 0 and r.excluded_recipe_ids = '{}'::uuid[], '087-3c farina: nessuna esclusione';

  -- 4) bozze dai mancanti (stessa regola dell'app: righe con estimated_shortage > 0)
  select jsonb_agg(jsonb_build_object('ingredient_product_id', ingredient_product_id,
                                      'quantity_ordered', estimated_shortage, 'unit', unit))
    into v_lines
  from v_ingredient_requirements
  where production_plan_id = '87000000-5555-4000-8000-0000000009d1' and estimated_shortage > 0;
  assert jsonb_array_length(v_lines) = 2, '087-4a due righe mancanti (farina, zucchero), viste ' || jsonb_array_length(v_lines);
  v_po := public.create_purchase_order('87000000-1111-4000-8000-00000000000a', '87000000-2222-4000-8000-0000000000a1',
                                       current_date, null, null, v_lines, 'Bozza dai mancanti');
  select count(*) into n from order_line_items
   where purchase_order_id = v_po and ingredient_product_id = '87000000-3333-4000-8000-0000000000e1';
  assert n = 0, '087-4b la riga incompatibile (uova) non entra nella bozza';
  assert (select quantity_ordered from order_line_items
           where purchase_order_id = v_po and ingredient_product_id = '87000000-3333-4000-8000-0000000000c1') = 300,
    '087-4c zucchero: in bozza solo la quota convertibile (300 g)';
  assert (select quantity_ordered from order_line_items
           where purchase_order_id = v_po and ingredient_product_id = '87000000-3333-4000-8000-0000000000f1') = 0.6,
    '087-4d farina: 0,6 kg';
end $$;

-- 5a) un'altra organizzazione non vede nulla (security_invoker + RLS)
select pg_temp.act_as('87000000-0000-4000-8000-0000000000b1');
do $$ begin
  assert (select count(*) from v_ingredient_requirements
           where production_plan_id = '87000000-5555-4000-8000-0000000009d1') = 0, '087-5a isolamento tra organizzazioni';
end $$;
reset role;

-- 5b) contratto della vista
do $$
declare v_cols text;
begin
  select string_agg(column_name, ',' order by ordinal_position) into v_cols
  from information_schema.columns where table_schema = 'public' and table_name = 'v_ingredient_requirements';
  assert v_cols = 'production_plan_id,organization_id,plan_date,plan_status,ingredient_product_id,ingredient_name,'
               || 'ingredient_sku,unit,total_required,current_stock,estimated_shortage,current_unit_price,'
               || 'estimated_shortage_cost,supplier_id,supplier_name,supplier_email,'
               || 'unit_incompatible,excluded_lines,excluded_recipe_ids', '087-5b colonne: ' || v_cols;
  assert (select 'security_invoker=on' = any(reloptions) from pg_class
           where oid = 'public.v_ingredient_requirements'::regclass), '087-5c security_invoker';
  assert has_table_privilege('authenticated', 'public.v_ingredient_requirements', 'select'), '087-5d grant di lettura';
end $$;

select '087 requirements_unit_incompatible: OK' as result;
rollback;
