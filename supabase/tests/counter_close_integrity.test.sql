-- =============================================================================
-- counter_close_integrity.test.sql — Chiusura P0, P5 (migration 077).
--   1. replay identico (stessa chiave, stesso prodotto e quantità) ⇒ replayed;
--      stessa chiave con un conteggio diverso ⇒ failed P0052, nessuno scarico;
--   2. saldo visto ≠ saldo attuale ⇒ failed P0053, nessuno scarico; saldo uguale
--      ⇒ recorded; il replay identico resta replayed anche a saldo cambiato;
--   3. righe elaborate in ordine di prodotto (ordine dei lock stabile);
--   4. NaN rifiutato.
-- Due dispositivi in concorrenza reale: concurrency/counter_close_two_devices.sh.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '77000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'p5-baker@test.local');
insert into organizations (id, name, slug) values ('77000000-1111-4000-8000-000000000001', 'P5 Org', 'p5-org');
insert into org_members (organization_id, user_id, role) values
  ('77000000-1111-4000-8000-000000000001', '77000000-0000-4000-8000-000000000001', 'baker');
insert into recipes (id, organization_id, name, base_portions) values
  ('77000000-2222-4000-8000-00000000000a', '77000000-1111-4000-8000-000000000001', 'A Cornetti', 10),
  ('77000000-2222-4000-8000-00000000000b', '77000000-1111-4000-8000-000000000001', 'B Bomboloni', 10);
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type) values
  ('77000000-1111-4000-8000-000000000001', '77000000-2222-4000-8000-00000000000a', 'production_output', 6, 'production_plan'),
  ('77000000-1111-4000-8000-000000000001', '77000000-2222-4000-8000-00000000000b', 'production_output', 5, 'production_plan');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

select pg_temp.act_as('77000000-0000-4000-8000-000000000001');
do $$
declare r jsonb; n int;
begin
  -- 2. saldo visto 6 = saldo attuale 6 ⇒ recorded (cornetti: 2 scartati)
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000001', 'recipe_id', '77000000-2222-4000-8000-00000000000a', 'quantity', 2, 'expected_balance', 6)
  ), null);
  assert r->0->>'status' = 'recorded', '077-2a saldo uguale: ' || r::text;

  -- 1. replay identico ⇒ replayed (anche se il saldo ora è 4, non 6)
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000001', 'recipe_id', '77000000-2222-4000-8000-00000000000a', 'quantity', 2, 'expected_balance', 6)
  ), null);
  assert r->0->>'status' = 'replayed', '077-1a replay identico: ' || r::text;

  -- 1. stessa chiave, conteggio diverso ⇒ P0052, nessun secondo scarico
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000001', 'recipe_id', '77000000-2222-4000-8000-00000000000a', 'quantity', 3, 'expected_balance', 4)
  ), null);
  assert r->0->>'status' = 'failed' and r->0->>'code' = 'P0052', '077-1b chiave riusata con altro conteggio: ' || r::text;

  -- 2. un secondo dispositivo con una chiave NUOVA ha contato sul saldo 6 (ora è 4) ⇒ P0053
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000002', 'recipe_id', '77000000-2222-4000-8000-00000000000a', 'quantity', 2, 'expected_balance', 6)
  ), null);
  assert r->0->>'status' = 'failed' and r->0->>'code' = 'P0053', '077-2b saldo cambiato: ' || r::text;
  assert r->0->>'message' like '%registrato ora: 4%', '077-2c il messaggio dice il saldo attuale: ' || r::text;

  select count(*) into n from finished_goods_movements
   where organization_id = '77000000-1111-4000-8000-000000000001' and movement_type = 'waste';
  assert n = 1, '077-2d un solo scarico registrato, trovati ' || n;
  assert (select current_quantity from finished_goods_levels where recipe_id = '77000000-2222-4000-8000-00000000000a') = 4,
    '077-2e saldo finale 4';

  -- 3. ordine di elaborazione = ordine di prodotto (B prima nell'input, A prima nell'esito)
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000004', 'recipe_id', '77000000-2222-4000-8000-00000000000b', 'quantity', 0),
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000003', 'recipe_id', '77000000-2222-4000-8000-00000000000a', 'quantity', 0)
  ), null);
  assert r->0->>'recipe_id' = '77000000-2222-4000-8000-00000000000a', '077-3 ordine per prodotto: ' || r::text;

  -- 4. NaN
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'c5000000-0000-4000-8000-000000000005', 'recipe_id', '77000000-2222-4000-8000-00000000000b', 'quantity', 'NaN')
  ), null);
  assert r->0->>'status' = 'failed' and r->0->>'code' = 'P0042', '077-4 NaN: ' || r::text;
end $$;
reset role;

select '077 counter_close_integrity: OK' as result;
rollback;
