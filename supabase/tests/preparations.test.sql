begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '93000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r5-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('93000000-1111-4000-8000-00000000000a', 'R5 Org', 'r5-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('93000000-1111-4000-8000-00000000000a', '93000000-0000-4000-8000-0000000000a1', 'owner');
insert into ingredient_products (id, organization_id, name, unit,unit_price) values
  ('93000000-2222-4000-8000-0000000000f1', '93000000-1111-4000-8000-00000000000a', 'Latte', 'g',0.002);
insert into recipes (id, organization_id, name, base_portions, yield_quantity) values
  ('93000000-3333-4000-8000-0000000000e1', '93000000-1111-4000-8000-00000000000a', 'Crema', 20, 20),
  ('93000000-3333-4000-8000-0000000000e2', '93000000-1111-4000-8000-00000000000a', 'Cornetto R5', 10, 10);
insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values
  ('93000000-3333-4000-8000-0000000000e1', '93000000-2222-4000-8000-0000000000f1', 1000, 'g'),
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
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
select public.record_inventory_movement('93000000-2222-4000-8000-0000000000f1', 'initial_stock', 5000, 'g', 'carico iniziale');

do $$
declare
  a uuid:='93000000-3333-4000-8000-0000000000e1';
  b uuid:='93000000-3333-4000-8000-0000000000e2';
  raw uuid:='93000000-2222-4000-8000-0000000000f1';
  cream uuid; filling uuid; token uuid:=gen_random_uuid(); fp text; result jsonb; today date:=(now() at time zone 'Europe/Rome')::date;
begin
  cream:=public.configure_preparation(a,'kg',10,2);
  fp:=public.recipe_production_fingerprint(a)||'|10|2|'||today;
  result:=public.make_preparation(a,1,10,token,fp);
  perform public.make_preparation(a,1,10,token,fp);
  if pg_temp.stock(cream)<>10 or pg_temp.stock(raw)<>4000 or pg_temp.fg(a)<>0
    or (result->>'unit_cost')::numeric is distinct from 0.2 or (result->>'expiry_date')::date<>today+2
    then raise exception 'Carico errato o doppio %', result; end if;
  begin
    perform public.make_preparation(a,1,9,token,fp);
    raise exception 'Riuso chiave con resa diversa';
  exception when sqlstate 'P0270' then null; end;
  begin
    perform public.make_preparation(a,1,9,gen_random_uuid(),'vecchia');
    raise exception 'Proposta obsoleta';
  exception when sqlstate 'P0274' then null; end;
  perform public.replace_recipe_lines(b,jsonb_build_array(jsonb_build_object('ingredientProductId',cream,'quantity',3000,'unit','g')));
  result:=public.quick_produce(b,1,null,gen_random_uuid());
  if (result#>>'{consumed,0,line_cost}')::numeric is distinct from 0.6 then raise exception 'Costo lotto mancante %',result; end if;
  if pg_temp.stock(raw)<>4000 or pg_temp.stock(cream)<>7 or pg_temp.fg(b)<>10 then raise exception 'Doppio scarico'; end if;
  if (select available from v_preparations where recipe_id=a)<>7 then raise exception 'Residuo errato'; end if;
  begin
    perform public.quick_produce(b,3,null,gen_random_uuid());
    raise exception 'Consumo oltre disponibilità';
  exception when sqlstate 'P0042' then null; end;
  filling:=public.configure_preparation(b,'kg',2,1);
  begin
    perform public.replace_recipe_lines(a,jsonb_build_array(jsonb_build_object('ingredientProductId',filling,'quantity',1,'unit','kg')), '{"name":"Nome rifiutato"}');
    raise exception 'Ciclo consentito';
  exception when sqlstate 'P0042' then null; end;
  if exists(select from recipes where id=a and name='Nome rifiutato') then raise exception 'Testata modificata'; end if;
  if not exists(select from recipe_ingredients where recipe_id=a and ingredient_product_id=raw) then raise exception 'Ricetta persa'; end if;
  result:=public.make_preparation(b,1,1.5,gen_random_uuid(),public.recipe_production_fingerprint(b)||'|2|1|'||today);
  if (result->>'unit_cost')::numeric is distinct from 0.4 or pg_temp.stock(filling)<>1.5 or pg_temp.stock(cream)<>4
     or pg_temp.stock(raw)<>4000 or pg_temp.fg(b)<>10 then raise exception 'Costo multilivello errato %',result; end if;
end $$;
-- Due lotti con costi diversi. Il secondo rende la metà e scade dopo il primo.
savepoint costs;
do $$
declare
  a uuid:='93000000-3333-4000-8000-0000000000e1';
  b uuid:='93000000-3333-4000-8000-0000000000e2';
  cream uuid; result jsonb;
begin
  cream:=public.configure_preparation(a,'kg',10,3);
  perform public.make_preparation(a,1,5,gen_random_uuid(),public.recipe_production_fingerprint(a)||'|10|3|'||(now() at time zone 'Europe/Rome')::date);
  result:=public.quick_produce(b,2,null,gen_random_uuid());
  if jsonb_array_length(result#>'{consumed,0,lots}')<>2
    or (result#>>'{consumed,0,line_cost}')::numeric is distinct from 1.6 or pg_temp.stock(cream)<>3
    then raise exception 'Il costo deve sommare 4 kg a 0,20 e 2 kg a 0,40 %',result; end if;
  begin
    perform public.record_ingredient_price(cream,999,'kg','manual');
    raise exception 'Prezzo manuale consentito sulla base';
  exception when sqlstate 'P0042' then null; end;
end $$;
rollback to costs;

-- Il lotto con un prezzo mancante lascia intatto l’ultimo costo noto nel ricettario.
savepoint missing_price;
reset role;
insert into ingredient_products(id,organization_id,name,unit)
  values ('93000000-2222-4000-8000-0000000000f9','93000000-1111-4000-8000-00000000000a','Zucchero senza prezzo','g');
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
do $$
declare
  a uuid:='93000000-3333-4000-8000-0000000000e1';
  b uuid:='93000000-3333-4000-8000-0000000000e2';
  sugar uuid:='93000000-2222-4000-8000-0000000000f9'; result jsonb;
begin
  perform public.record_inventory_movement(sugar,'initial_stock',20,'g','carico iniziale');
  perform public.replace_recipe_lines(a,jsonb_build_array(jsonb_build_object('ingredientProductId',sugar,'quantity',20,'unit','g')));
  perform public.configure_preparation(a,'kg',10,0);
  result:=public.make_preparation(a,1,10,gen_random_uuid(),public.recipe_production_fingerprint(a)||'|10|0|'||(now() at time zone 'Europe/Rome')::date);
  if result->>'unit_cost' is not null or (select unit_price from v_preparations where recipe_id=a) is distinct from 0.2
    then raise exception 'Prezzo mancante trattato come zero'; end if;
  result:=public.quick_produce(b,1,null,gen_random_uuid());
  if (result#>>'{consumed,0,line_cost}') is not null then raise exception 'Usato un vecchio costo su lotto senza prezzo'; end if;
end $$;
rollback to missing_price;
reset role;
-- Domani si pianificano tre dosi, due già scaricate. Fra tre giorni la crema sarà scaduta.
insert into production_plans(id,organization_id,plan_date,status,created_by)
select plan.id,'93000000-1111-4000-8000-00000000000a',(now() at time zone 'Europe/Rome')::date + plan.days,
  'in_progress','93000000-0000-4000-8000-0000000000a1' from (values
  ('93000000-4444-4000-8000-000000000001'::uuid,1),
  ('93000000-4444-4000-8000-000000000003'::uuid,3)
) plan(id,days);
insert into production_plan_items(production_plan_id,recipe_id,batch_count,posted_batch_count)
values ('93000000-4444-4000-8000-000000000001','93000000-3333-4000-8000-0000000000e2',3,2),
       ('93000000-4444-4000-8000-000000000003','93000000-3333-4000-8000-0000000000e2',1,0);
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
do $$ begin
  if not exists(select from v_ingredient_requirements where production_plan_id='93000000-4444-4000-8000-000000000001'
    and total_required=3 and current_stock=4 and estimated_shortage=0) then raise exception 'Piano parziale errato'; end if;
  if not exists(select from v_ingredient_requirements where production_plan_id='93000000-4444-4000-8000-000000000003'
    and current_stock=0 and estimated_shortage=3) then raise exception 'Data di scadenza ignorata'; end if;
end $$;
reset role;
update ingredient_batches set expiry_date=(now() at time zone 'Europe/Rome')::date-1
where ingredient_product_id=(select product_id from preparations where recipe_id='93000000-3333-4000-8000-0000000000e1');
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
do $$ begin
  begin
    perform public.quick_produce('93000000-3333-4000-8000-0000000000e2',1,null,gen_random_uuid());
    raise exception 'Lotto scaduto utilizzato';
  exception when sqlstate 'P0042' then null; end;
end $$;
reset role;
insert into ingredient_batches(organization_id,ingredient_product_id,quantity_received,quantity_remaining,unit,expiry_date)
  values ('93000000-1111-4000-8000-00000000000a','93000000-2222-4000-8000-0000000000f1',4,4,'kg',(now() at time zone 'Europe/Rome')::date-1);
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
do $$
declare a uuid:='93000000-3333-4000-8000-0000000000e1';
begin
  begin
    perform public.make_preparation(a,1,10,gen_random_uuid(),public.recipe_production_fingerprint(a)||'|10|2|'||(now() at time zone 'Europe/Rome')::date);
    raise exception 'Materia prima scaduta consumata come non tracciata';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.record_inventory_movement((select product_id from preparations where recipe_id=a),'manual_adjustment',-1,'kg','rettifica vietata');
    raise exception 'Rettifica libera della base';
  exception when sqlstate 'P0042' then null; end;
  if (select count(*) from preparation_runs)<>2 then raise exception 'Lotti duplicati'; end if;
end $$;
reset role;
update org_members set role='viewer' where user_id='93000000-0000-4000-8000-0000000000a1';
select pg_temp.act_as('93000000-0000-4000-8000-0000000000a1');
do $$ begin
  begin
    perform public.configure_preparation('93000000-3333-4000-8000-0000000000e1','kg',1,1);
    raise exception 'Viewer autorizzato';
  exception when sqlstate 'P0050' then null; end;
end $$;
reset role;
insert into auth.users(instance_id,id,aud,role,email)
  values ('00000000-0000-0000-0000-000000000000','93000000-0000-4000-8000-0000000000b1','authenticated','authenticated','other-r5@test.local');
insert into organizations(id,name,slug,account_type)
  values ('93000000-1111-4000-8000-00000000000b','Altra pasticceria','other-r5','customer');
insert into org_members(organization_id,user_id,role)
  values ('93000000-1111-4000-8000-00000000000b','93000000-0000-4000-8000-0000000000b1','owner');
select pg_temp.act_as('93000000-0000-4000-8000-0000000000b1');
do $$ begin
  if exists(select from preparation_runs) or exists(select from v_preparations) or exists(select from v_preparation_inputs)
    then raise exception 'Basi visibili da un’altra pasticceria'; end if;
  begin
    perform public.make_preparation('93000000-3333-4000-8000-0000000000e1',1,10,gen_random_uuid(),'esterno');
    raise exception 'Produzione consentita su ricetta altrui';
  exception when sqlstate 'P0045' then null; end;
end $$;
rollback;
