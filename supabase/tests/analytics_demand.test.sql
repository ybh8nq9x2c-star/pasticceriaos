-- 134. Portata delle letture, separazione fra pasticcerie, chiusura e canale.
begin;
insert into auth.users(instance_id,id,aud,role,email)
select '00000000-0000-0000-0000-000000000000',('13400000-0000-4000-8000-00000000000'||i)::uuid,
'authenticated','authenticated','demand134-'||i||'@test.local' from generate_series(1,3) i;
insert into public.organizations(id,name,slug,account_type)
select ('13400000-1111-4000-8000-00000000000'||i)::uuid,'Pasticceria '||i,'demand134-'||i,'customer'
from generate_series(1,2) i;
insert into public.org_members(organization_id,user_id,role) values
 ('13400000-1111-4000-8000-000000000001','13400000-0000-4000-8000-000000000001','owner'),
 ('13400000-1111-4000-8000-000000000002','13400000-0000-4000-8000-000000000002','owner'),
 ('13400000-1111-4000-8000-000000000001','13400000-0000-4000-8000-000000000003','viewer');
insert into public.recipes(id,organization_id,name,base_portions,yield_quantity)
select ('13400000-2222-4000-8000-'||lpad(i::text,12,'0'))::uuid,'13400000-1111-4000-8000-000000000001',
'Pasticcino '||i,12,12 from generate_series(1,52) i;
insert into public.product_mappings(organization_id,source,external_product_ref,recipe_id,portions_per_unit)
values ('13400000-1111-4000-8000-000000000001','pos:mipos','torta','13400000-2222-4000-8000-000000000052',8);
select public.ingest_sale_system('13400000-1111-4000-8000-000000000001', jsonb_build_object(
  'external_sale_id','torta','source','pos:mipos','external_store_id','A','sold_at',now(),
  'status','processed','total_amount',24,'lines',jsonb_build_array(jsonb_build_object(
    'external_product_ref','torta','product_name_snapshot','Torta','recipe_id','13400000-2222-4000-8000-000000000052',
    'quantity',8,'unit_price',24,'line_amount',24,'status','deducted'))));
update public.product_mappings set portions_per_unit=9 where organization_id='13400000-1111-4000-8000-000000000001';
-- Una chiusura di importo corretto non copre il reso parziale né un'altra cassa attesa.
insert into public.pos_configs(organization_id,provider,store_id,is_active,verified_at)
values ('13400000-1111-4000-8000-000000000001','mipos','B-134',true,now());
insert into public.pos_events(organization_id,provider,external_receipt_id,external_store_id,event_type,status,raw_payload)
values ('13400000-1111-4000-8000-000000000001','mipos','torta','A','reversal','failed','{"reversal_scope":"partial"}');
select public.record_pos_day_closure('13400000-1111-4000-8000-000000000001','mipos','A',
  (now() at time zone 'Europe/Rome')::date,1,2400,'torta','torta','{}');
create function pg_temp.user134(n integer,channel text default null,surface text default null)
returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated',
    'sub','13400000-0000-4000-8000-00000000000'||n,'bakeryos_channel',channel,'bakeryos_surface',surface)::text,true);
end $$;
select pg_temp.user134(1);
do $$
declare
  today date := (now() at time zone 'Europe/Rome')::date;
  rid uuid := '13400000-2222-4000-8000-000000000051';
  key uuid := gen_random_uuid();
  info jsonb;
begin
  perform public.ingest_sale(jsonb_build_object('external_sale_id','manual-51','source','manual',
    'sold_at',now(),'status','processed','lines',(select jsonb_agg(jsonb_build_object(
      'external_product_ref',r.name,'product_name_snapshot',r.name,'recipe_id',r.id,'quantity',
      case when r.id=rid then 1 else 4 end,'status','deducted'))
      from public.recipes r where r.name<>'Pasticcino 52')));
  assert not exists(select 1 from public.analytics_products(today,today,null,50) where recipe_id=rid);
  assert exists(select 1 from public.analytics_products(today,today,array[rid],null)
    where quantity=1 and unit='pz' and receipts=1), 'ricetta fuori classifica';
  assert exists(select 1 from public.sale_lines where analytics_unit='porzioni' and analytics_factor=8 and line_amount=24);
  assert exists(select 1 from public.analytics_products(today,today,null,10) where unit='porzioni' and quantity=8);
  assert public.record_demand_observation(today-6,array[rid],'available','[]',key)=1;
  assert public.record_demand_observation(today-6,array[rid],'available','[]',key)=0;
  perform public.record_demand_observation(today+1,array[rid],'planned','[]',gen_random_uuid());
  info:=public.analytics_demand(today,today,today+1);
  assert jsonb_array_length(info->'products')=52;
  assert exists(select 1 from jsonb_array_elements(info->'products') p where p->>'recipeId'=rid::text
    and p->>'targetState'='planned' and (p->>'sold')::numeric=1 and p#>>'{history,0,quantity}'='0'), info::text;
  perform public.record_demand_observation(today-6,array[rid],'stockout',
    '[{"from":"11:10","to":"12:05"},{"from":"15:00","to":null}]',gen_random_uuid());
  assert exists(select 1 from jsonb_array_elements(public.analytics_demand(today,today,today+1)->'products') p
    where p->>'recipeId'=rid::text and p#>>'{history,0,state}'='stockout');
  assert (select count(*)=2 from public.analytics_sales_days(today-1,today));
  assert (select pending_returns=1 and missing_closures=1 from public.analytics_sales_days(today,today)),
    'la chiusura della sola cassa A non prova che il turno sia completo';
  begin
    perform public.record_demand_observation(today,array[rid],'stockout',
      '[{"from":"11:10","to":"12:05"},{"from":"12:00","to":null}]',gen_random_uuid());
    raise exception 'Orari sovrapposti ammessi' using errcode='22023';
  exception when sqlstate 'P0001' then null;
  end;
end $$;
-- 136. Due nomi di cassa nella stessa vendita indicano la stessa ricetta.
-- Sommare entrambe le righe e contare una sola volta lo scontrino.
do $$
declare
  today date := (now() at time zone 'Europe/Rome')::date;
  rid uuid := '13400000-2222-4000-8000-000000000051';
begin
  perform public.ingest_sale(jsonb_build_object('external_sale_id','manual-136','source','manual',
    'sold_at',now(),'status','processed','lines',(select jsonb_agg(jsonb_build_object(
      'external_product_ref','rif-'||i,'product_name_snapshot','Nome di cassa '||i,
      'recipe_id',rid,'quantity',i,'status','deducted')) from generate_series(1,2) i)));
  assert (select count(*)=1 and min(product_name)='Pasticcino 51' and min(quantity)=4 and min(receipts)=2
    from public.analytics_products(today,today,array[rid],null)), 'nome corrente, quantità e scontrini distinti';
  assert not exists(select 1 from public.analytics_products(today,today,array[]::uuid[],null));
  assert not has_function_privilege('anon','public.analytics_products(date,date,uuid[],integer)','execute');
end $$;
reset role;
select pg_temp.user134(2);
do $$ declare today date := (now() at time zone 'Europe/Rome')::date; begin
  assert public.analytics_demand(today,today,today+1)->'products'='[]'::jsonb;
  assert not exists(select 1 from public.analytics_products(today,today,null,null));
  begin
    perform public.record_demand_observation(today,array['13400000-2222-4000-8000-000000000051'::uuid],'available','[]',gen_random_uuid());
    raise exception 'Ricetta estranea ammessa';
  exception when sqlstate 'P0045' then null;
  end;
end $$;
reset role;
select pg_temp.user134(3);
do $$ declare today date := (now() at time zone 'Europe/Rome')::date; begin
  begin
    perform public.record_demand_observation(today,array['13400000-2222-4000-8000-000000000051'::uuid],'available','[]',gen_random_uuid());
    raise exception 'Scrittura del lettore ammessa';
  exception when sqlstate 'P0050' then null;
  end;
end $$;
reset role;
select pg_temp.user134(1,'whatsapp');
do $$ declare today date := (now() at time zone 'Europe/Rome')::date; begin
  begin
    perform public.analytics_demand(today,today,today+1);
    raise exception 'Lettura da canale non riconosciuto';
  exception when sqlstate 'P0050' then null;
  end;
end $$;
reset role;
select pg_temp.user134(1,'whatsapp','telegram');
do $$ declare today date := (now() at time zone 'Europe/Rome')::date; begin
  assert jsonb_array_length(public.analytics_demand(today,today,today+1)->'products')=52;
  begin
    perform public.record_demand_observation(today,array['13400000-2222-4000-8000-000000000051'::uuid],'available','[]',gen_random_uuid());
    raise exception 'Scrittura dal canale ammessa';
  exception when sqlstate 'P0261' then null;
  end;
end $$;
rollback;
