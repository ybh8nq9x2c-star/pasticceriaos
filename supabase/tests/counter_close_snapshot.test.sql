-- =============================================================================
-- counter_close_snapshot.test.sql — Chiusura P0 · round 2, P5 (migration 083).
--   1. la vista dà rimanenza proposta e saldo atteso nella stessa riga (una lettura);
--   2. ingresso «movimento tra le due letture»: un conteggio proposto sulla lettura
--      e mandato con il saldo DELLA STESSA lettura viene respinto (P0053) se intanto
--      il banco è cambiato; nessuno scarico;
--      controfattuale: con il saldo letto DOPO il movimento (le due query di prima)
--      la RPC accettava il conteggio vecchio;
--   3. RLS: un'altra organizzazione non vede le righe; anon non ha la vista.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '83000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'p5r2-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '83000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'p5r2-other@test.local');
insert into organizations (id, name, slug) values
  ('83000000-1111-4000-8000-000000000001', 'P5r2 Org', 'p5r2-org'),
  ('83000000-1111-4000-8000-000000000002', 'P5r2 Altra', 'p5r2-altra');
insert into org_members (organization_id, user_id, role) values
  ('83000000-1111-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', 'baker'),
  ('83000000-1111-4000-8000-000000000002', '83000000-0000-4000-8000-000000000002', 'owner');
insert into recipes (id, organization_id, name, base_portions) values
  ('83000000-2222-4000-8000-00000000000a', '83000000-1111-4000-8000-000000000001', 'Cornetti', 10);
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type) values
  ('83000000-1111-4000-8000-000000000001', '83000000-2222-4000-8000-00000000000a', 'production_output', 10, 'production_plan');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

-- 1. una lettura: rimanenza e saldo nella stessa riga
create temp table snap as select 0::numeric as remaining, 0::numeric as balance;
grant all on snap to authenticated;
select pg_temp.act_as('83000000-0000-4000-8000-000000000001');
do $$
declare r record;
begin
  select remaining_theoretical, balance into r from public.v_counter_close_snapshot
  where sellable_product_id = '83000000-2222-4000-8000-00000000000a'
    and business_date = (now() at time zone 'Europe/Rome')::date;
  assert r.remaining_theoretical = 10 and r.balance = 10, '083-1 rimanenza e saldo coerenti: ' || coalesce(r::text, 'nessuna riga');
  update snap set remaining = r.remaining_theoretical, balance = r.balance;
end $$;
reset role;

-- 2. movimento tra la lettura e la conferma (una vendita di 3 su un altro dispositivo)
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type) values
  ('83000000-1111-4000-8000-000000000001', '83000000-2222-4000-8000-00000000000a', 'sale_deduction', -3, 'sale_line');

select pg_temp.act_as('83000000-0000-4000-8000-000000000001');
do $$
declare r jsonb; s record; n int;
begin
  select * into s from snap;
  -- conteggio proposto sulla lettura (10 avanzati) col saldo della STESSA lettura (10)
  r := public.close_counter_batch(jsonb_build_array(jsonb_build_object(
    'key', 'c8300000-0000-4000-8000-000000000001', 'recipe_id', '83000000-2222-4000-8000-00000000000a',
    'quantity', s.remaining, 'expected_balance', s.balance)), null);
  assert r->0->>'status' = 'failed' and r->0->>'code' = 'P0053', '083-2a conteggio sul banco di prima respinto: ' || r::text;
  select count(*) into n from finished_goods_movements
  where organization_id = '83000000-1111-4000-8000-000000000001' and movement_type = 'waste';
  assert n = 0, '083-2b nessuno scarico';

  -- controfattuale (due query di prima): saldo letto DOPO il movimento, conteggio della lettura vecchia
  select balance into s from public.v_counter_close_snapshot
  where sellable_product_id = '83000000-2222-4000-8000-00000000000a'
    and business_date = (now() at time zone 'Europe/Rome')::date;
  r := public.close_counter_batch(jsonb_build_array(jsonb_build_object(
    'key', 'c8300000-0000-4000-8000-000000000002', 'recipe_id', '83000000-2222-4000-8000-00000000000a',
    'quantity', 10, 'expected_balance', s.balance)), null);
  assert r->0->>'status' = 'recorded', '083-2c controfattuale: con il saldo di una seconda lettura il conteggio vecchio passava: ' || r::text;
  assert (select current_quantity from finished_goods_levels where recipe_id = '83000000-2222-4000-8000-00000000000a') = -3,
    '083-2d il controfattuale porta il banco sotto zero (10 scartati su 7)';
end $$;
reset role;

-- 3. isolamento
select pg_temp.act_as('83000000-0000-4000-8000-000000000002');
do $$ begin
  assert not exists (select 1 from public.v_counter_close_snapshot where organization_id = '83000000-1111-4000-8000-000000000001'),
    '083-3a un''altra org non vede il banco';
end $$;
reset role;
do $$ begin
  assert not has_table_privilege('anon', 'public.v_counter_close_snapshot', 'select'), '083-3b anon senza la vista';
end $$;

select '083 counter_close_snapshot: OK' as result;
rollback;
