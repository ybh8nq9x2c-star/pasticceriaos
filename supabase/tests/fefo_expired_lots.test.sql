-- =============================================================================
-- fefo_expired_lots.test.sql — regressione V5 (migration 066).
--   1) complete_production_plan: il lotto SCADUTO (ieri, Europe/Rome) non viene
--      consumato; quello che scade OGGI sì, poi il successivo in FEFO;
--      l'esito (versione 7) dichiara il lotto scaduto in expired_lots_skipped;
--   2) se restano solo lotti scaduti, la quantità va in untracked_quantity e il
--      movimento production_usage è comunque l'intera quantità (registro invariato);
--   3) quick_produce usa la stessa regola, e due produzioni rapide nello stesso
--      giorno arrivano entrambe a esito (T5).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '7b000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'v5@test.local');
insert into organizations (id, name, slug, account_type) values
  ('7b000000-0000-0000-0000-00000000000a', 'V5 Org', 'v5-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('7b000000-0000-0000-0000-00000000000a', '7b000000-0000-0000-0000-0000000000a1', 'owner');

insert into ingredient_products (id, organization_id, name, unit) values
  ('7b000000-0000-0000-0000-0000000001f1', '7b000000-0000-0000-0000-00000000000a', 'Farina V5', 'g'),
  ('7b000000-0000-0000-0000-0000000001b1', '7b000000-0000-0000-0000-00000000000a', 'Burro V5', 'g');

-- Farina: SCADUTO ieri (500 g, il primo in FEFO), scade OGGI (100 g), tra 5 giorni (1000 g).
-- Burro: solo un lotto scaduto (200 g).
insert into ingredient_batches (id, organization_id, ingredient_product_id, lot_number, expiry_date, quantity_received, quantity_remaining, unit, received_at) values
  ('7b000000-0000-0000-0000-00000000b0e1', '7b000000-0000-0000-0000-00000000000a', '7b000000-0000-0000-0000-0000000001f1', 'SCADUTO',
     (now() at time zone 'Europe/Rome')::date - 1, 500, 500, 'g', now() - interval '9 days'),
  ('7b000000-0000-0000-0000-00000000b0e2', '7b000000-0000-0000-0000-00000000000a', '7b000000-0000-0000-0000-0000000001f1', 'OGGI',
     (now() at time zone 'Europe/Rome')::date,     100, 100, 'g', now() - interval '5 days'),
  ('7b000000-0000-0000-0000-00000000b0e3', '7b000000-0000-0000-0000-00000000000a', '7b000000-0000-0000-0000-0000000001f1', 'DOPO',
     (now() at time zone 'Europe/Rome')::date + 5, 1000, 1000, 'g', now() - interval '1 day'),
  ('7b000000-0000-0000-0000-00000000b0e4', '7b000000-0000-0000-0000-00000000000a', '7b000000-0000-0000-0000-0000000001b1', 'BURRO-SCAD',
     (now() at time zone 'Europe/Rome')::date - 2, 200, 200, 'g', now() - interval '9 days');

insert into recipes (id, organization_id, name, base_portions) values
  ('7b000000-0000-0000-0000-0000000007e1', '7b000000-0000-0000-0000-00000000000a', 'Pane V5', 10),
  ('7b000000-0000-0000-0000-0000000007e2', '7b000000-0000-0000-0000-00000000000a', 'Frolla V5', 12);
insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values
  ('7b000000-0000-0000-0000-0000000007e1', '7b000000-0000-0000-0000-0000000001f1', 150, 'g'),
  ('7b000000-0000-0000-0000-0000000007e2', '7b000000-0000-0000-0000-0000000001b1',  50, 'g');

-- piano di DOMANI (la rapida di oggi non deve collidere con questo)
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('7b000000-0000-0000-0000-0000000009d1', '7b000000-0000-0000-0000-00000000000a',
   (now() at time zone 'Europe/Rome')::date + 1, 'draft', '7b000000-0000-0000-0000-0000000000a1');
insert into production_plan_items (production_plan_id, recipe_id, batch_count) values
  ('7b000000-0000-0000-0000-0000000009d1', '7b000000-0000-0000-0000-0000000007e1', 2),
  ('7b000000-0000-0000-0000-0000000009d1', '7b000000-0000-0000-0000-0000000007e2', 1);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

select pg_temp.act_as('7b000000-0000-0000-0000-0000000000a1');

do $$
declare
  v_report jsonb; v_flour jsonb; v_butter jsonb; v_q jsonb; v_q2 jsonb;
  v_scad numeric; v_oggi numeric; v_dopo numeric; v_bscad numeric; n int;
begin
  v_report := public.complete_production_plan('7b000000-0000-0000-0000-0000000009d1');
  assert (v_report ->> 'version')::int = 8, 'V5-1: esito versione 8 atteso (092: la v7 più ottenuto e base del consumo), trovato ' || coalesce(v_report ->> 'version', 'null');

  -- 1) farina 300 g: SCADUTO intatto, OGGI 100→0, DOPO 1000→800
  select quantity_remaining into v_scad from ingredient_batches where id = '7b000000-0000-0000-0000-00000000b0e1';
  select quantity_remaining into v_oggi from ingredient_batches where id = '7b000000-0000-0000-0000-00000000b0e2';
  select quantity_remaining into v_dopo from ingredient_batches where id = '7b000000-0000-0000-0000-00000000b0e3';
  assert v_scad = 500, 'V5-1: il lotto scaduto non va consumato, residuo ' || v_scad;
  assert v_oggi = 0,   'V5-1: il lotto che scade oggi va usato per primo, residuo ' || v_oggi;
  assert v_dopo = 800, 'V5-1: il lotto successivo copre il resto, residuo ' || v_dopo;
  select count(*) into n from production_batch_ingredients
  where production_plan_id = '7b000000-0000-0000-0000-0000000009d1'
    and ingredient_batch_id = '7b000000-0000-0000-0000-00000000b0e1';
  assert n = 0, 'V5-1: nessun consumo registrato sul lotto scaduto, trovati ' || n;

  select c into v_flour from jsonb_array_elements(v_report -> 'consumed') c
  where c ->> 'ingredient_name' = 'Farina V5';
  assert jsonb_array_length(v_flour -> 'lots') = 2, 'V5-1: due lotti usati per la farina';
  assert jsonb_array_length(v_flour -> 'expired_lots_skipped') = 1, 'V5-1: un lotto scaduto dichiarato';
  assert v_flour -> 'expired_lots_skipped' -> 0 ->> 'lot_number' = 'SCADUTO', 'V5-1: lotto scaduto dichiarato sbagliato';
  assert (v_flour ->> 'untracked_quantity')::numeric = 0, 'V5-1: farina tutta coperta da lotti validi';

  -- 2) burro: solo lotto scaduto → intatto, quota senza lotto, movimento intero
  select quantity_remaining into v_bscad from ingredient_batches where id = '7b000000-0000-0000-0000-00000000b0e4';
  assert v_bscad = 200, 'V5-2: lotto burro scaduto intatto, residuo ' || v_bscad;
  select c into v_butter from jsonb_array_elements(v_report -> 'consumed') c
  where c ->> 'ingredient_name' = 'Burro V5';
  assert (v_butter ->> 'untracked_quantity')::numeric = 50, 'V5-2: 50 g senza lotto valido, trovati ' || (v_butter ->> 'untracked_quantity');
  assert jsonb_array_length(v_butter -> 'expired_lots_skipped') = 1, 'V5-2: lotto burro scaduto dichiarato';
  assert (select quantity_delta from inventory_movements
          where reference_id = '7b000000-0000-0000-0000-0000000009d1'
            and ingredient_product_id = '7b000000-0000-0000-0000-0000000001b1') = -50,
    'V5-2: il movimento del burro resta -50 g (registro invariato)';

  -- 3) quick_produce: stessa regola, due rapide oggi → entrambe a esito (T5)
  v_q := public.quick_produce('7b000000-0000-0000-0000-0000000007e1', 1, null);
  v_q2 := public.quick_produce('7b000000-0000-0000-0000-0000000007e1', 1, null);
  assert (v_q ->> 'version')::int = 8 and (v_q2 ->> 'version')::int = 8, 'V5-3: rapide con esito versione 8';
  select quantity_remaining into v_scad from ingredient_batches where id = '7b000000-0000-0000-0000-00000000b0e1';
  select quantity_remaining into v_dopo from ingredient_batches where id = '7b000000-0000-0000-0000-00000000b0e3';
  assert v_scad = 500, 'V5-3: la rapida non tocca il lotto scaduto, residuo ' || v_scad;
  assert v_dopo = 500, 'V5-3: due rapide da 150 g dal lotto valido (800→500), residuo ' || v_dopo;
  select count(*) into n from production_plans
  where organization_id = '7b000000-0000-0000-0000-00000000000a'
    and plan_date = (now() at time zone 'Europe/Rome')::date;
  assert n = 1, 'V5-3: un solo piano di oggi per le due rapide, trovati ' || n;
  assert (select batch_count from production_plan_items ppi
          join production_plans pp on pp.id = ppi.production_plan_id
          where pp.organization_id = '7b000000-0000-0000-0000-00000000000a'
            and pp.plan_date = (now() at time zone 'Europe/Rome')::date) = 2,
    'V5-3: la riga della ricetta somma le due infornate rapide';
end $$;

reset role;
do $$ begin raise notice 'fefo_expired_lots: OK'; end $$;
rollback;
