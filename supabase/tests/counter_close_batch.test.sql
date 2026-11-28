-- =============================================================================
-- counter_close_batch.test.sql — 072 (V7, chiusura banco multi-prodotto)
--   1. una conferma per più prodotti: un movimento 'waste' per riga con qty > 0,
--      nessun movimento per qty 0 («nessuno scarto»);
--   2. esito per riga: una riga rifiutata (prodotto di un'altra org) non annulla
--      le altre (sottotransazione);
--   3. riprova con la stessa chiave ⇒ «replayed», nessun secondo scarico;
--      la riga fallita, ritentata corretta con la sua chiave, passa;
--   4. viewer escluso (P0050), nessuna riga scritta;
--   5. le materie prime non vengono toccate.
-- Gira in transazione e fa ROLLBACK.
-- =============================================================================

begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '72727272-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'cc-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '72727272-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'cc-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '72727272-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'cc-other@test.local');
insert into organizations (id, name, slug) values
  ('72727272-1111-4000-8000-000000000001', 'CC Org', 'cc-org'),
  ('72727272-1111-4000-8000-000000000002', 'CC Altra', 'cc-altra');
insert into org_members (organization_id, user_id, role) values
  ('72727272-1111-4000-8000-000000000001', '72727272-0000-4000-8000-000000000001', 'baker'),
  ('72727272-1111-4000-8000-000000000001', '72727272-0000-4000-8000-000000000002', 'viewer'),
  ('72727272-1111-4000-8000-000000000002', '72727272-0000-4000-8000-000000000003', 'owner');
insert into recipes (id, organization_id, name, base_portions) values
  ('72727272-2222-4000-8000-000000000001', '72727272-1111-4000-8000-000000000001', 'Cornetti', 10),
  ('72727272-2222-4000-8000-000000000002', '72727272-1111-4000-8000-000000000001', 'Sfogliatelle', 10),
  ('72727272-2222-4000-8000-000000000003', '72727272-1111-4000-8000-000000000001', 'Crostata', 4),
  ('72727272-2222-4000-8000-000000000009', '72727272-1111-4000-8000-000000000002', 'Torta altrui', 8);
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type) values
  ('72727272-1111-4000-8000-000000000001', '72727272-2222-4000-8000-000000000001', 'production_output', 14, 'production_plan'),
  ('72727272-1111-4000-8000-000000000001', '72727272-2222-4000-8000-000000000002', 'production_output', 10, 'production_plan'),
  ('72727272-1111-4000-8000-000000000001', '72727272-2222-4000-8000-000000000003', 'production_output', 3, 'production_plan');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

select pg_temp.act_as('72727272-0000-4000-8000-000000000001');
do $$
declare r jsonb; n int; v numeric; failed boolean := false;
begin
  -- 1+2: cornetti 6, sfogliatelle 0, «crostata» con la ricetta di un'altra org (rifiutata)
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000001', 'recipe_id', '72727272-2222-4000-8000-000000000001', 'quantity', 6),
    jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000002', 'recipe_id', '72727272-2222-4000-8000-000000000002', 'quantity', 0),
    jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000003', 'recipe_id', '72727272-2222-4000-8000-000000000009', 'quantity', 1)
  ), null);
  assert jsonb_array_length(r) = 3, 'one outcome per row';
  assert r->0->>'status' = 'recorded', 'row 1 recorded, got ' || (r->0)::text;
  assert r->1->>'status' = 'none', 'row 2 = no waste, got ' || (r->1)::text;
  assert r->2->>'status' = 'failed' and r->2->>'code' = 'P0045', 'row 3 failed (other org), got ' || (r->2)::text;

  select count(*) into n from finished_goods_movements
  where organization_id = '72727272-1111-4000-8000-000000000001' and movement_type = 'waste';
  assert n = 1, 'exactly one waste movement, got ' || n;
  select current_quantity into v from finished_goods_levels where recipe_id = '72727272-2222-4000-8000-000000000001';
  assert v = 8, 'cornetti 14 - 6 = 8, got ' || v;
  select count(*) into n from finished_goods_movements where recipe_id = '72727272-2222-4000-8000-000000000009';
  assert n = 0, 'nothing written on the other org';

  -- 3: riprova la riga 1 (stessa chiave) e la riga 3 corretta (stessa chiave, prodotto giusto)
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000001', 'recipe_id', '72727272-2222-4000-8000-000000000001', 'quantity', 6),
    jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000003', 'recipe_id', '72727272-2222-4000-8000-000000000003', 'quantity', 1)
  ), null);
  assert r->0->>'status' = 'replayed', 'same key ⇒ replayed, got ' || (r->0)::text;
  assert r->1->>'status' = 'recorded', 'retried row recorded, got ' || (r->1)::text;
  select current_quantity into v from finished_goods_levels where recipe_id = '72727272-2222-4000-8000-000000000001';
  assert v = 8, 'retry must not scrap twice, got ' || v;
  select current_quantity into v from finished_goods_levels where recipe_id = '72727272-2222-4000-8000-000000000003';
  assert v = 2, 'crostata 3 - 1 = 2, got ' || v;

  -- quantità negativa: riga fallita, nessun movimento
  r := public.close_counter_batch(jsonb_build_array(
    jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000004', 'recipe_id', '72727272-2222-4000-8000-000000000002', 'quantity', -2)
  ), null);
  assert r->0->>'status' = 'failed' and r->0->>'code' = 'P0042', 'negative qty rejected per row';

  -- lista vuota rifiutata per intero
  begin
    perform public.close_counter_batch('[]'::jsonb, null);
  exception when sqlstate 'P0042' then failed := true;
  end;
  assert failed, 'empty batch rejected';

  -- 5: materie prime intatte
  select count(*) into n from inventory_movements where organization_id = '72727272-1111-4000-8000-000000000001';
  assert n = 0, 'counter close must never touch raw materials';
end $$;

reset role;
select pg_temp.act_as('72727272-0000-4000-8000-000000000002');
do $$
declare failed boolean := false;
begin
  begin
    perform public.close_counter_batch(jsonb_build_array(
      jsonb_build_object('key', 'aaaaaaaa-0000-4000-8000-000000000009', 'recipe_id', '72727272-2222-4000-8000-000000000002', 'quantity', 1)
    ), null);
  exception when sqlstate 'P0050' then failed := true;
  end;
  assert failed, 'viewer must be rejected (P0050)';
end $$;
reset role;

do $$
declare n int;
begin
  select count(*) into n from finished_goods_movements where request_key = 'aaaaaaaa-0000-4000-8000-000000000009';
  assert n = 0, 'viewer wrote nothing';
end $$;

select 'COUNTER CLOSE BATCH ASSERTIONS PASSED' as result;

rollback;
