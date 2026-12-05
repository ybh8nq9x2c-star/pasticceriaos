-- =============================================================================
-- reporting_overview.test.sql — migration 097. Aggregati sull'intero insieme (oltre max_rows):
--   1. 1001 ordini da €10 + uno senza importo: conteggio 1002, importi noti €10.010, 1 senza importo;
--   2. scorte: senza prezzo, prezzo zero, saldo negativo, disattivata a zero; valore noto e positivo,
--      «da riordinare» con la regola di stockRowState (saldo ≥ 0, soglia > 0, stato ≠ ok), stati;
--   3. avvisi (v_low_stock_alerts) e i primi per valore positivo, ordine stabile;
--   4. viewer: stessi aggregati (sola lettura);
--   5. altra pasticceria che passa l'id della prima: insiemi vuoti (RLS), mai i suoi dati;
--   6. anon senza execute.
--   7. fonti indipendenti: senza select su v_inventory_stock_full gli ordini si leggono ancora, e
--      senza select su v_open_orders le scorte (le due funzioni non si trascinano a vicenda).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '97000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ro-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '97000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ro-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '97000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'ro-other@test.local');
insert into organizations (id, name, slug) values
  ('97000000-1111-4000-8000-000000000001', 'RO Org', 'ro-org'),
  ('97000000-1111-4000-8000-000000000002', 'RO Altra', 'ro-altra');
insert into org_members (organization_id, user_id, role) values
  ('97000000-1111-4000-8000-000000000001', '97000000-0000-4000-8000-000000000001', 'owner'),
  ('97000000-1111-4000-8000-000000000001', '97000000-0000-4000-8000-000000000002', 'viewer'),
  ('97000000-1111-4000-8000-000000000002', '97000000-0000-4000-8000-000000000003', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('97000000-5555-4000-8000-000000000001', '97000000-1111-4000-8000-000000000001', 'RO Molino', 'ro-molino@test.local'),
  ('97000000-5555-4000-8000-000000000002', '97000000-1111-4000-8000-000000000002', 'RO Altro', 'ro-altro@test.local');

-- Prezzi scritti dal writer di sistema (come il seed): i1 2,5 · i2 nessuno · i3 zero · i4 3 · i5 1 · i6 4 (disattivato).
insert into ingredient_products (id, organization_id, supplier_id, name, unit, unit_price, is_active) values
  ('97000000-3333-4000-8000-000000000001', '97000000-1111-4000-8000-000000000001', '97000000-5555-4000-8000-000000000001', 'RO Farina',  'kg', 2.5,  true),
  ('97000000-3333-4000-8000-000000000002', '97000000-1111-4000-8000-000000000001', null, 'RO Latte',   'l',  null, true),
  ('97000000-3333-4000-8000-000000000003', '97000000-1111-4000-8000-000000000001', null, 'RO Sale',    'kg', 0,    true),
  ('97000000-3333-4000-8000-000000000004', '97000000-1111-4000-8000-000000000001', null, 'RO Burro',   'kg', 3,    true),
  ('97000000-3333-4000-8000-000000000005', '97000000-1111-4000-8000-000000000001', null, 'RO Uova',    'pz', 1,    true),
  ('97000000-3333-4000-8000-000000000006', '97000000-1111-4000-8000-000000000001', null, 'RO Vecchio', 'kg', 4,    false),
  ('97000000-3333-4000-8000-000000000009', '97000000-1111-4000-8000-000000000002', null, 'RO Altrui',  'kg', 100,  true);
insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold) values
  ('97000000-1111-4000-8000-000000000001', '97000000-3333-4000-8000-000000000001', 'kg', 10, 0),   -- 25, ok
  ('97000000-1111-4000-8000-000000000001', '97000000-3333-4000-8000-000000000002', 'l',   5, 0),   -- senza prezzo, ok
  ('97000000-1111-4000-8000-000000000001', '97000000-3333-4000-8000-000000000003', 'kg',  7, 0),   -- 0, ok
  ('97000000-1111-4000-8000-000000000001', '97000000-3333-4000-8000-000000000004', 'kg', -2, 5),   -- −6, sotto zero (da verificare, non da riordinare)
  ('97000000-1111-4000-8000-000000000001', '97000000-3333-4000-8000-000000000005', 'pz',  1, 10),  -- 1, critico, da riordinare
  ('97000000-1111-4000-8000-000000000001', '97000000-3333-4000-8000-000000000006', 'kg',  0, 0),   -- 0, esaurito, disattivato
  ('97000000-1111-4000-8000-000000000002', '97000000-3333-4000-8000-000000000009', 'kg', 50, 0)
on conflict (organization_id, ingredient_product_id) do update set current_quantity = excluded.current_quantity, min_threshold = excluded.min_threshold;

-- 1001 bozze da €10 (nessuna riga: l'importo è quello della testata), una inviata senza importo.
insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by)
select '97000000-1111-4000-8000-000000000001', '97000000-5555-4000-8000-000000000001', 'draft', current_date, 10, '97000000-0000-4000-8000-000000000001'
from generate_series(1, 1001);
insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by, sent_at) values
  ('97000000-1111-4000-8000-000000000001', '97000000-5555-4000-8000-000000000001', 'sent', current_date, null, '97000000-0000-4000-8000-000000000001', now()),
  ('97000000-1111-4000-8000-000000000002', '97000000-5555-4000-8000-000000000002', 'sent', current_date, 99,   '97000000-0000-4000-8000-000000000003', now());

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

create or replace function pg_temp.overview(p_org uuid) returns jsonb language sql as $$
  select public.reporting_stock_overview(p_org) || public.reporting_orders_overview(p_org);
$$;

create or replace function pg_temp.check_org_a(j jsonb, who text) returns void language plpgsql as $$
begin
  assert (j->'orders'->>'count')::int = 1002, who || ' 097-1a ordini: ' || (j->'orders')::text;
  assert (j->'orders'->>'total_known')::numeric = 10010, who || ' 097-1b importi noti: ' || (j->'orders')::text;
  assert (j->'orders'->>'without_total')::int = 1, who || ' 097-1c senza importo';
  assert (j->'orders'->'by_status'->>'draft')::int = 1001 and (j->'orders'->'by_status'->>'sent')::int = 1, who || ' 097-1d stati';
  assert (j->'stock'->>'total')::int = 6, who || ' 097-2a righe: ' || (j->'stock')::text;
  assert (j->'stock'->>'unpriced')::int = 1, who || ' 097-2b senza prezzo';
  assert (j->'stock'->>'value_known')::numeric = 20, who || ' 097-2c valore noto (saldi negativi compresi): ' || (j->'stock')::text;
  assert (j->'stock'->>'value_positive')::numeric = 26, who || ' 097-2d valore positivo';
  assert (j->'stock'->>'to_order')::int = 1, who || ' 097-2e da riordinare (sotto zero escluso)';
  assert j->'stock'->'by_status' = '{"ok":3,"low":0,"critical":1,"out_of_stock":2}'::jsonb, who || ' 097-2f stati: ' || (j->'stock'->'by_status')::text;
  assert j->'alerts' = '{"out_of_stock":2,"low":1}'::jsonb, who || ' 097-3a avvisi: ' || (j->'alerts')::text;
  assert jsonb_array_length(j->'top_value') = 2
     and j->'top_value'->0->>'ingredient_name' = 'RO Farina' and (j->'top_value'->0->>'stock_value')::numeric = 25
     and j->'top_value'->1->>'ingredient_name' = 'RO Uova', who || ' 097-3b primi per valore: ' || (j->'top_value')::text;
end; $$;

-- 1–3. titolare
select pg_temp.act_as('97000000-0000-4000-8000-000000000001');
select pg_temp.check_org_a(pg_temp.overview('97000000-1111-4000-8000-000000000001'), 'titolare');
reset role;

-- 4. viewer
select pg_temp.act_as('97000000-0000-4000-8000-000000000002');
select pg_temp.check_org_a(pg_temp.overview('97000000-1111-4000-8000-000000000001'), 'viewer');
reset role;

-- 5. altra pasticceria con l'id della prima: niente
select pg_temp.act_as('97000000-0000-4000-8000-000000000003');
do $$ declare j jsonb := pg_temp.overview('97000000-1111-4000-8000-000000000001'); begin
  assert (j->'orders'->>'count')::int = 0 and (j->'orders'->>'total_known')::numeric = 0, '097-5a ordini altrui visibili: ' || (j->'orders')::text;
  assert (j->'stock'->>'total')::int = 0 and jsonb_array_length(j->'top_value') = 0, '097-5b scorte altrui visibili';
  -- la propria: un ordine da 99, una scorta da 5000
  j := pg_temp.overview('97000000-1111-4000-8000-000000000002');
  assert (j->'orders'->>'total_known')::numeric = 99 and (j->'stock'->>'value_known')::numeric = 5000, '097-5c la propria: ' || j::text;
end $$;
reset role;

-- 6. anon
do $$ begin
  assert not has_function_privilege('anon', 'public.reporting_stock_overview(uuid)', 'execute'), '097-6a anon senza execute (scorte)';
  assert not has_function_privilege('anon', 'public.reporting_orders_overview(uuid)', 'execute'), '097-6b anon senza execute (ordini)';
end $$;

-- 7. fonti indipendenti (revoche dentro la transazione, annullate dal rollback)
revoke select on public.v_inventory_stock_full from authenticated;
select pg_temp.act_as('97000000-0000-4000-8000-000000000001');
do $$ declare ok boolean := false; begin
  assert (public.reporting_orders_overview('97000000-1111-4000-8000-000000000001')->'orders'->>'count')::int = 1002, '097-7a ordini senza la vista scorte';
  begin perform public.reporting_stock_overview('97000000-1111-4000-8000-000000000001');
  exception when insufficient_privilege then ok := true; end;
  assert ok, '097-7b scorte senza permesso: deve fallire, mai zero';
end $$;
reset role;
grant select on public.v_inventory_stock_full to authenticated;
revoke select on public.v_open_orders from authenticated;
select pg_temp.act_as('97000000-0000-4000-8000-000000000001');
do $$ declare ok boolean := false; begin
  assert (public.reporting_stock_overview('97000000-1111-4000-8000-000000000001')->'stock'->>'total')::int = 6, '097-7c scorte senza la vista ordini';
  begin perform public.reporting_orders_overview('97000000-1111-4000-8000-000000000001');
  exception when insufficient_privilege then ok := true; end;
  assert ok, '097-7d ordini senza permesso: deve fallire, mai zero';
end $$;
reset role;
grant select on public.v_open_orders to authenticated;

select '097 reporting_overview: OK' as result;
rollback;
