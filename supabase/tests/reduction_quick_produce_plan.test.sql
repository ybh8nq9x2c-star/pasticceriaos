-- =============================================================================
-- reduction_quick_produce_plan.test.sql — migration 093 (Reduction System R5).
-- «Ho sfornato» e il piano del giorno parlano della stessa produzione: un fatto, una volta.
--   A) Piano con 2 infornate di Brioche; produzione rapida di 1: conta fra quelle del
--      piano (riga 2 previste / 1 registrata), NON 3 / 1. Il completamento scarica solo
--      l'infornata che manca: in tutto 2 infornate di ingredienti e 40 pezzi, non 3 e 60.
--   B) Più infornate di quelle previste: l'eccedenza allunga il piano, e il rapporto la dichiara.
--   C) Senza righe previste e a piano completato: comportamento di prima (si aggiunge).
--   D) Reinvio con la stessa chiave: stesso rapporto, nessun secondo conteggio.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '93000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r5-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('93000000-1111-4000-8000-00000000000a', 'R5 Org', 'r5-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('93000000-1111-4000-8000-00000000000a', '93000000-0000-4000-8000-0000000000a1', 'owner');
insert into ingredient_products (id, organization_id, name, unit) values
  ('93000000-2222-4000-8000-0000000000f1', '93000000-1111-4000-8000-00000000000a', 'Farina R5', 'g');
insert into recipes (id, organization_id, name, base_portions, yield_quantity) values
  ('93000000-3333-4000-8000-0000000000e1', '93000000-1111-4000-8000-00000000000a', 'Brioche R5', 20, 20),
  ('93000000-3333-4000-8000-0000000000e2', '93000000-1111-4000-8000-00000000000a', 'Cornetto R5', 10, 10);
insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values
  ('93000000-3333-4000-8000-0000000000e1', '93000000-2222-4000-8000-0000000000f1', 100, 'g'),
  ('93000000-3333-4000-8000-0000000000e2', '93000000-2222-4000-8000-0000000000f1', 50, 'g');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;
create or replace function pg_temp.stock(p uuid) returns numeric language sql as $$
  select coalesce((select current_quantity from public.inventory_levels where ingredient_product_id = p), 0);
$$;
create or replace function pg_temp.fg(p uuid) returns numeric language sql as $$
  select coalesce((select current_quantity from public.finished_goods_levels where recipe_id = p), 0);
$$;
create or replace function pg_temp.line(p uuid) returns text language sql as $$
  select batch_count || '/' || posted_batch_count from public.production_plan_items where recipe_id = p;
$$;

create temp table r5 (label text primary key, result jsonb);
grant all on r5 to authenticated;

select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
select public.record_inventory_movement('93000000-2222-4000-8000-0000000000f1', 'initial_stock', 5000, 'g', 'carico iniziale');

-- ═════════════ A) la rapida conta fra le infornate del piano ═════════════════
insert into r5 select 'plan', to_jsonb(public.save_production_plan(
  null, (now() at time zone 'Europe/Rome')::date, 'Piano del giorno',
  '[{"recipe_id":"93000000-3333-4000-8000-0000000000e1","batch_count":2}]'::jsonb));
insert into r5 select 'q1', public.quick_produce('93000000-3333-4000-8000-0000000000e1', 1, null,
  '93000000-9999-4000-8000-000000000001');
reset role;
do $$
declare o jsonb := (select result -> 'plan_line' from r5 where label = 'q1');
begin
  assert pg_temp.line('93000000-3333-4000-8000-0000000000e1') = '2/1',
    '093-A1 piano da 2, rapida 1: riga 2 previste / 1 registrata, trovato ' || pg_temp.line('93000000-3333-4000-8000-0000000000e1');
  assert (o ->> 'planned_before')::int = 2 and (o ->> 'posted_before')::int = 0 and (o ->> 'from_plan')::int = 1
     and (o ->> 'extra')::int = 0 and (o ->> 'remaining')::int = 1, '093-A2 rapporto: ' || coalesce(o::text, 'null');
  assert pg_temp.stock('93000000-2222-4000-8000-0000000000f1') = 4900, '093-A3 una infornata scaricata: ' || pg_temp.stock('93000000-2222-4000-8000-0000000000f1');
  assert pg_temp.fg('93000000-3333-4000-8000-0000000000e1') = 20, '093-A4 20 pezzi a banco: ' || pg_temp.fg('93000000-3333-4000-8000-0000000000e1');
end $$;

-- D) reinvio con la stessa chiave: stesso rapporto, niente di più
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
insert into r5 select 'q1bis', public.quick_produce('93000000-3333-4000-8000-0000000000e1', 1, null,
  '93000000-9999-4000-8000-000000000001');
reset role;
do $$ begin
  assert (select result -> 'plan_line' from r5 where label = 'q1bis') = (select result -> 'plan_line' from r5 where label = 'q1'),
    '093-D1 il reinvio restituisce lo stesso rapporto';
  assert pg_temp.line('93000000-3333-4000-8000-0000000000e1') = '2/1', '093-D2 riga invariata dopo il reinvio: ' || pg_temp.line('93000000-3333-4000-8000-0000000000e1');
  assert pg_temp.stock('93000000-2222-4000-8000-0000000000f1') = 4900, '093-D3 nessun secondo scarico';
end $$;

-- A5) il completamento scarica SOLO l'infornata che manca: 2 fatte = 2 scaricate, 40 pezzi
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
select public.complete_production_plan(
  (select id from production_plans where organization_id = '93000000-1111-4000-8000-00000000000a'
     and plan_date = (now() at time zone 'Europe/Rome')::date));
reset role;
do $$ begin
  assert pg_temp.line('93000000-3333-4000-8000-0000000000e1') = '2/2', '093-A5 riga 2/2: ' || pg_temp.line('93000000-3333-4000-8000-0000000000e1');
  assert pg_temp.stock('93000000-2222-4000-8000-0000000000f1') = 4800,
    '093-A6 due infornate in tutto (4.800 g), non tre: ' || pg_temp.stock('93000000-2222-4000-8000-0000000000f1');
  assert pg_temp.fg('93000000-3333-4000-8000-0000000000e1') = 40, '093-A7 40 pezzi a banco, non 60: ' || pg_temp.fg('93000000-3333-4000-8000-0000000000e1');
end $$;

-- ═════════════ C) a piano completato: si aggiunge, come prima ═════════════════
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
insert into r5 select 'q2', public.quick_produce('93000000-3333-4000-8000-0000000000e1', 1);
-- senza riga prevista (Cornetto non è nel piano): riga nuova, tutta registrata
insert into r5 select 'q3', public.quick_produce('93000000-3333-4000-8000-0000000000e2', 2);
reset role;
do $$
declare o2 jsonb := (select result -> 'plan_line' from r5 where label = 'q2');
        o3 jsonb := (select result -> 'plan_line' from r5 where label = 'q3');
begin
  assert (select sum((item->>'quantity')::numeric) from production_plans p,
    jsonb_array_elements(p.completion_report->'output') item
    where p.organization_id='93000000-1111-4000-8000-00000000000a' and item->>'recipe_id'='93000000-3333-4000-8000-0000000000e1') = 60,
    '116 il resoconto include la rapida iniziale, il completamento e la rapida successiva una sola volta';
  assert (select sum((item->>'quantity')::numeric) from production_plans p,
    jsonb_array_elements(p.completion_report->'output') item
    where p.organization_id='93000000-1111-4000-8000-00000000000a' and item->>'recipe_id'='93000000-3333-4000-8000-0000000000e2') = 20,
    '116 la ricetta aggiunta a chiusura già avvenuta compare nel resoconto';
  assert pg_temp.line('93000000-3333-4000-8000-0000000000e1') = '3/3', '093-C1 in più a piano completato: 3/3, trovato ' || pg_temp.line('93000000-3333-4000-8000-0000000000e1');
  assert (o2 ->> 'from_plan')::int = 0 and (o2 ->> 'extra')::int = 1 and (o2 ->> 'remaining')::int = 0, '093-C2 rapporto: ' || o2::text;
  assert pg_temp.line('93000000-3333-4000-8000-0000000000e2') = '2/2', '093-C3 ricetta fuori piano: 2/2, trovato ' || pg_temp.line('93000000-3333-4000-8000-0000000000e2');
  assert (o3 ->> 'planned_before')::int = 0 and (o3 ->> 'extra')::int = 2, '093-C4 rapporto: ' || o3::text;
  assert pg_temp.fg('93000000-3333-4000-8000-0000000000e1') = 60 and pg_temp.fg('93000000-3333-4000-8000-0000000000e2') = 20, '093-C5 banco';
end $$;

-- ═════════════ B) più infornate di quelle previste: l'eccedenza allunga il piano
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
insert into r5 select 'plan2', to_jsonb(public.save_production_plan(
  null, (now() at time zone 'Europe/Rome')::date + 1, 'Piano di domani',
  '[{"recipe_id":"93000000-3333-4000-8000-0000000000e2","batch_count":2}]'::jsonb));
insert into r5 select 'q4', public.quick_produce('93000000-3333-4000-8000-0000000000e2', 3,
  (now() at time zone 'Europe/Rome')::date + 1);
reset role;
do $$
declare o jsonb := (select result -> 'plan_line' from r5 where label = 'q4');
        v text;
begin
  select i.batch_count || '/' || i.posted_batch_count into v
  from production_plan_items i join production_plans p on p.id = i.production_plan_id
  where p.plan_date = (now() at time zone 'Europe/Rome')::date + 1 and i.recipe_id = '93000000-3333-4000-8000-0000000000e2';
  assert v = '3/3', '093-B1 previste 2, fatte 3: riga 3/3, trovato ' || v;
  assert (o ->> 'from_plan')::int = 2 and (o ->> 'extra')::int = 1 and (o ->> 'remaining')::int = 0, '093-B2 rapporto: ' || o::text;
end $$;

rollback;
