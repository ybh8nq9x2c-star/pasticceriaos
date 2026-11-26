-- =============================================================================
-- request_key_idempotency.test.sql — regressione V5 (migration 067, ADR 008).
--   1) save_production_plan con chiave: il ritentativo non crea un secondo piano
--      (niente «data già occupata»), restituisce lo stesso id con replayed=true
--      e, in bozza, applica le righe inviate;
--   2) ritentativo su piano completato: id restituito, piano non toccato;
--   3) create_customer_order con chiave: il ritentativo non crea una seconda
--      prenotazione e non modifica la prima;
--   4) la stessa chiave in un'altra organizzazione non collide;
--   5) senza chiave, comportamento 063 invariato (due prenotazioni).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '7c000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'v5a@test.local'),
  ('00000000-0000-0000-0000-000000000000', '7c000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated', 'v5b@test.local');
insert into organizations (id, name, slug, account_type) values
  ('7c000000-0000-0000-0000-00000000000a', 'V5 Req A', 'v5-req-a', 'customer'),
  ('7c000000-0000-0000-0000-00000000000b', 'V5 Req B', 'v5-req-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('7c000000-0000-0000-0000-00000000000a', '7c000000-0000-0000-0000-0000000000a1', 'owner'),
  ('7c000000-0000-0000-0000-00000000000b', '7c000000-0000-0000-0000-0000000000b1', 'owner');

insert into recipes (id, organization_id, name, base_portions) values
  ('7c000000-0000-0000-0000-0000000007a1', '7c000000-0000-0000-0000-00000000000a', 'Torta A', 8),
  ('7c000000-0000-0000-0000-0000000007a2', '7c000000-0000-0000-0000-00000000000a', 'Crostata A', 10),
  ('7c000000-0000-0000-0000-0000000007b1', '7c000000-0000-0000-0000-00000000000b', 'Torta B', 8);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

select pg_temp.act_as('7c000000-0000-0000-0000-0000000000a1');

do $$
declare
  k  uuid := '7c000000-0000-0000-0000-00000000c0de';
  r1 jsonb; r2 jsonb; n int;
begin
  -- 1) piano: primo salvataggio + ritentativo con righe cambiate
  r1 := public.save_production_plan(null, current_date + 30, 'prima', '[{"recipe_id":"7c000000-0000-0000-0000-0000000007a1","batch_count":2}]'::jsonb, k);
  assert (r1 ->> 'replayed')::boolean = false, 'V5-K1: primo salvataggio non è un replay';
  r2 := public.save_production_plan(null, current_date + 30, 'seconda', '[{"recipe_id":"7c000000-0000-0000-0000-0000000007a1","batch_count":3},{"recipe_id":"7c000000-0000-0000-0000-0000000007a2","batch_count":1}]'::jsonb, k);
  assert (r2 ->> 'replayed')::boolean = true, 'V5-K1: il ritentativo deve risultare replayed';
  assert r2 ->> 'id' = r1 ->> 'id', 'V5-K1: stesso piano restituito';
  select count(*) into n from production_plans where organization_id = '7c000000-0000-0000-0000-00000000000a';
  assert n = 1, 'V5-K1: un solo piano, trovati ' || n;
  select count(*) into n from production_plan_items where production_plan_id = (r1 ->> 'id')::uuid;
  assert n = 2, 'V5-K1: righe del ritentativo applicate in bozza, trovate ' || n;

end $$;

-- 2) piano completato (stato forzato da superuser): il ritentativo non lo tocca
reset role;
update production_plans set status = 'completed', completed_at = now()
where organization_id = '7c000000-0000-0000-0000-00000000000a';
select pg_temp.act_as('7c000000-0000-0000-0000-0000000000a1');

do $$
declare
  k  uuid := '7c000000-0000-0000-0000-00000000c0de';
  r1 jsonb; r3 jsonb; b1 jsonb; b2 jsonb; n int; v_batches int; v_name text;
begin
  select jsonb_build_object('id', id) into r1 from production_plans
  where organization_id = '7c000000-0000-0000-0000-00000000000a';
  r3 := public.save_production_plan(null, current_date + 30, 'terza', '[{"recipe_id":"7c000000-0000-0000-0000-0000000007a1","batch_count":9}]'::jsonb, k);
  assert (r3 ->> 'replayed')::boolean = true and r3 ->> 'id' = r1 ->> 'id', 'V5-K2: replay su piano completato restituisce lo stesso id';
  select batch_count into v_batches from production_plan_items
  where production_plan_id = (r1 ->> 'id')::uuid and recipe_id = '7c000000-0000-0000-0000-0000000007a1';
  assert v_batches = 3, 'V5-K2: il piano completato non va modificato, infornate ' || v_batches;

  -- 3) prenotazione: ritentativo = stessa prenotazione, non modificata
  b1 := public.create_customer_order('Rossi', null, null, current_date + 3, '16:00', null, 0,
          '[{"recipe_id":"7c000000-0000-0000-0000-0000000007a1","description":"Torta A","quantity":1}]'::jsonb, k);
  b2 := public.create_customer_order('Rossi Mario', null, null, current_date + 3, '16:00', null, 0,
          '[{"recipe_id":"7c000000-0000-0000-0000-0000000007a1","description":"Torta A","quantity":2}]'::jsonb, k);
  assert (b1 ->> 'replayed')::boolean = false and (b2 ->> 'replayed')::boolean = true, 'V5-K3: flag replayed';
  assert b1 ->> 'id' = b2 ->> 'id', 'V5-K3: stessa prenotazione';
  select count(*) into n from customer_orders where organization_id = '7c000000-0000-0000-0000-00000000000a';
  assert n = 1, 'V5-K3: una sola prenotazione, trovate ' || n;
  select customer_name into v_name from customer_orders where id = (b1 ->> 'id')::uuid;
  assert v_name = 'Rossi', 'V5-K3: la prenotazione esistente non va modificata';

  -- 5) senza chiave: comportamento 063 (due prenotazioni)
  perform public.create_customer_order('Bianchi', null, null, current_date + 3, null, null, 0,
          '[{"description":"Torta libera","quantity":1}]'::jsonb, null);
  perform public.create_customer_order('Bianchi', null, null, current_date + 3, null, null, 0,
          '[{"description":"Torta libera","quantity":1}]'::jsonb, null);
  select count(*) into n from customer_orders where organization_id = '7c000000-0000-0000-0000-00000000000a';
  assert n = 3, 'V5-K5: senza chiave nessuna deduplica, trovate ' || n;
end $$;

-- 4) stessa chiave, altra org: nessuna collisione
select pg_temp.act_as('7c000000-0000-0000-0000-0000000000b1');
do $$
declare r jsonb; n int;
begin
  r := public.save_production_plan(null, current_date + 30, null, '[{"recipe_id":"7c000000-0000-0000-0000-0000000007b1","batch_count":1}]'::jsonb,
         '7c000000-0000-0000-0000-00000000c0de');
  assert (r ->> 'replayed')::boolean = false, 'V5-K4: la chiave di un''altra org non è un replay';
  select count(*) into n from production_plans where organization_id = '7c000000-0000-0000-0000-00000000000b';
  assert n = 1, 'V5-K4: piano creato nella seconda org';
end $$;

reset role;
do $$ begin raise notice 'request_key_idempotency: OK'; end $$;
rollback;
