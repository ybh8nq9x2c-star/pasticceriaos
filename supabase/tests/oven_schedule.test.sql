-- =============================================================================
-- oven_schedule.test.sql — migration 099 («Riesco a consegnare per le 7:30?», turno punto 5).
--   1) il client legge forno, profili e occupazioni della propria pasticceria, mai di un'altra;
--   2) non li scrive direttamente (insert/update/delete revocati): solo `save_oven_profile`;
--   3) chi è in sola lettura non salva (P0050); titolare e chi produce sì;
--   4) si salvano solo le chiavi presenti, le altre restano; NULL = non dichiarato, 0 = nessuno;
--   5) con la capacità nasce (o si aggiorna) il forno «Forno»; gli stessi valori danno lo stesso stato;
--   6) chiavi sconosciute, decimali e valori fuori dai limiti: P0042; ricetta di un'altra pasticceria: P0002;
--   7) salvare non tocca occupazioni, piani né prenotazioni.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '99000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'ov-owner@example.test'),
  ('00000000-0000-0000-0000-000000000000', '99000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'ov-baker@example.test'),
  ('00000000-0000-0000-0000-000000000000', '99000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'ov-viewer@example.test'),
  ('00000000-0000-0000-0000-000000000000', '99000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'ov-other@example.test');
insert into organizations (id, name, slug, account_type) values
  ('99000000-1111-4000-8000-00000000000a', 'OV Org', 'ov-org', 'customer'),
  ('99000000-1111-4000-8000-00000000000b', 'OV Altra', 'ov-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('99000000-1111-4000-8000-00000000000a', '99000000-0000-4000-8000-0000000000a1', 'owner'),
  ('99000000-1111-4000-8000-00000000000a', '99000000-0000-4000-8000-0000000000a2', 'baker'),
  ('99000000-1111-4000-8000-00000000000a', '99000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('99000000-1111-4000-8000-00000000000b', '99000000-0000-4000-8000-0000000000b1', 'owner');
insert into recipes (id, organization_id, name, base_portions) values
  ('99000000-2222-4000-8000-00000000000a', '99000000-1111-4000-8000-00000000000a', 'OV Brioche', 20),
  ('99000000-2222-4000-8000-00000000000b', '99000000-1111-4000-8000-00000000000b', 'OV Torta', 8);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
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

-- Un'occupazione del forno dell'altra pasticceria (service role, come i dati di prova): non deve vedersi.
insert into production_resources (id, organization_id, name, capacity_loads) values
  ('99000000-3333-4000-8000-00000000000b', '99000000-1111-4000-8000-00000000000b', 'Forno', 3);
insert into resource_occupations (organization_id, resource_id, starts_at, ends_at, label) values
  ('99000000-1111-4000-8000-00000000000b', '99000000-3333-4000-8000-00000000000b', '2026-12-08 05:30+00', '2026-12-08 06:15+00', 'Pane');

-- 2) scritture dirette revocate
select pg_temp.act_as('99000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$insert into recipe_oven_profiles (recipe_id, organization_id, rest_minutes) values ('99000000-2222-4000-8000-00000000000a', '99000000-1111-4000-8000-00000000000a', 90)$q$, array['42501'], '099-2 profilo diretto');
select pg_temp.expect_error($q$insert into production_resources (organization_id, name, capacity_loads) values ('99000000-1111-4000-8000-00000000000a', 'Forno', 2)$q$, array['42501'], '099-2 forno diretto');
select pg_temp.expect_error($q$insert into resource_occupations (organization_id, resource_id, starts_at, ends_at, label) values ('99000000-1111-4000-8000-00000000000a', '99000000-3333-4000-8000-00000000000b', now(), now() + interval '1 hour', 'X')$q$, array['42501'], '099-2 occupazione diretta');
reset role;

-- 3) sola lettura: rifiutato
select pg_temp.act_as('99000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"rest_minutes": 90}')$q$, array['P0050'], '099-3 viewer');
reset role;

do $$
declare r jsonb; n int;
begin
  -- 3–4) chi produce salva UNA durata: le altre restano non dichiarate, nessun forno ancora
  perform pg_temp.act_as('99000000-0000-4000-8000-0000000000a2');
  r := public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"rest_minutes": 90}');
  assert (r ->> 'rest_minutes')::int = 90, '099-4 riposo: ' || r::text;
  assert r -> 'prep_minutes' = 'null'::jsonb and r -> 'bake_minutes' = 'null'::jsonb and r -> 'pieces_per_load' = 'null'::jsonb, '099-4 altre chiavi null: ' || r::text;
  assert r -> 'resource_id' = 'null'::jsonb, '099-4 nessun forno: ' || r::text;
  execute 'reset role';

  -- 5) il titolare dichiara la capacità: nasce «Forno», la ricetta lo usa
  perform pg_temp.act_as('99000000-0000-4000-8000-0000000000a1');
  r := public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"capacity_loads": 2}');
  assert (r ->> 'capacity_loads')::int = 2 and r ->> 'resource_id' is not null, '099-5 forno: ' || r::text;
  assert (r ->> 'rest_minutes')::int = 90, '099-5 riposo resta: ' || r::text;
  select count(*) into n from production_resources where organization_id = '99000000-1111-4000-8000-00000000000a' and name = 'Forno';
  assert n = 1, '099-5 un forno: ' || n;

  -- 4) le altre chiavi; zero di riposo è «nessuno», non «mancante»
  r := public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"pieces_per_load": 20, "prep_minutes": 45, "bake_minutes": 18, "rest_minutes": 0}');
  assert (r ->> 'pieces_per_load')::int = 20 and (r ->> 'prep_minutes')::int = 45 and (r ->> 'bake_minutes')::int = 18 and (r ->> 'rest_minutes')::int = 0, '099-4 tutto: ' || r::text;
  -- 5) stessi valori, stesso stato (idempotente per natura)
  assert public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"pieces_per_load": 20, "prep_minutes": 45, "bake_minutes": 18, "rest_minutes": 0}') = r, '099-5 ripetuto';
  r := public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"capacity_loads": 3}');
  select count(*) into n from production_resources where organization_id = '99000000-1111-4000-8000-00000000000a';
  assert n = 1 and (r ->> 'capacity_loads')::int = 3, '099-5 capacità aggiornata, nessun secondo forno: ' || r::text;

  -- 1) letture della propria pasticceria soltanto
  select count(*) into n from recipe_oven_profiles;
  assert n = 1, '099-1 profili visibili: ' || n;
  select count(*) into n from production_resources;
  assert n = 1, '099-1 forni visibili: ' || n;
  select count(*) into n from resource_occupations;
  assert n = 0, '099-1 occupazioni di un''altra pasticceria: ' || n;
  execute 'reset role';

  perform pg_temp.act_as('99000000-0000-4000-8000-0000000000b1');
  select count(*) into n from recipe_oven_profiles;
  assert n = 0, '099-1 l''altra pasticceria non vede il profilo: ' || n;
  select count(*) into n from resource_occupations;
  assert n = 1, '099-1 la propria occupazione: ' || n;
  execute 'reset role';
end $$;

-- 6) valori non ammessi
select pg_temp.act_as('99000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"oven_temp": 180}')$q$, array['P0042'], '099-6 chiave sconosciuta');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"rest_minutes": 90.5}')$q$, array['P0042'], '099-6 decimale');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"rest_minutes": "90"}')$q$, array['P0042'], '099-6 testo');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"bake_minutes": 0}')$q$, array['P0042'], '099-6 cottura zero');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{"capacity_loads": 99}')$q$, array['P0042'], '099-6 capacità fuori limite');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000a', '{}')$q$, array['P0042'], '099-6 niente da salvare');
select pg_temp.expect_error($q$select public.save_oven_profile('99000000-2222-4000-8000-00000000000b', '{"rest_minutes": 30}')$q$, array['P0002'], '099-6 ricetta di un''altra pasticceria');
reset role;

-- 7) occupazioni: vincolo sull'intervallo; salvare il profilo non ne crea
select pg_temp.expect_error($q$insert into resource_occupations (organization_id, resource_id, starts_at, ends_at, label) values ('99000000-1111-4000-8000-00000000000b', '99000000-3333-4000-8000-00000000000b', '2026-12-08 06:00+00', '2026-12-08 05:00+00', 'Al contrario')$q$, array['23514'], '099-7 intervallo');
do $$
declare n int;
begin
  select count(*) into n from resource_occupations;
  assert n = 1, '099-7 nessuna occupazione creata dal salvataggio: ' || n;
end $$;

rollback;
