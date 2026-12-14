-- Nessuna scrittura persistente, compresi i test dei ruoli e dei canali.
begin;
do $$
declare
  org uuid := gen_random_uuid(); org2 uuid := gen_random_uuid();
  owner1 uuid := gen_random_uuid(); owner2 uuid := gen_random_uuid(); viewer uuid := gen_random_uuid();
  ing uuid := gen_random_uuid(); recipe uuid := gen_random_uuid();
  day date := (now() at time zone 'Europe/Rome')::date;
  month date := date_trunc('month',day::timestamp)::date;
  vals jsonb := '{"staff":250000,"energy":31000,"rent":64000,"utilities":0,"packaging":0,"maintenance":0,"fees":0,"other":0,"food":null,"waste":null}';
  j jsonb;
  surface text;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    select '00000000-0000-0000-0000-000000000000',id,'authenticated','authenticated',id::text||'@costs.test'
      from unnest(array[owner1,owner2,viewer]) id;
  insert into public.organizations(id,name,slug,account_type,vat_regime)
    values(org,'Prova costi','costs-a','customer','ordinario'),(org2,'B','costs-b','customer','forfettario');
  insert into public.org_members(organization_id,user_id,role)
    values(org,owner1,'owner'),(org2,owner2,'owner'),(org,viewer,'viewer');
  insert into public.ingredient_products(id,organization_id,name,unit,unit_price,vat_rate)
    values(ing,org,'Burro','kg',12,4);
  insert into public.recipes(id,organization_id,name,base_portions,yield_quantity,vat_rate)
    values(recipe,org,'Brioche',20,10,10);
  insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
    values(recipe,ing,500,'g');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner1,'role','authenticated')::text,true);
  set local role authenticated;
  perform public.record_inventory_movement(ing,'initial_stock',5,'kg','Test');
  perform public.record_inventory_movement(ing,'waste',-0.5,'kg','Test');
  perform public.ingest_sale(jsonb_build_object('external_sale_id','A','source','manual','sold_at',now(),
    'status','processed','total_amount',11,'lines',jsonb_build_array(jsonb_build_object(
      'external_product_ref','brioche','product_name_snapshot','Brioche','recipe_id',recipe,'quantity',2,
      'unit_price',5.50,'line_amount',11,'status','deducted'))));
  assert public.save_expense_month(month,0,vals,true,'ordinario')=1;
  assert public.save_expense_month(month,0,vals,true,'ordinario')=1;
  assert public.save_expense_month(month,1,vals,false,'ordinario')=2;
  begin
    perform public.save_expense_month(month,1,vals,true,'ordinario');
    raise exception 'Revisione obsoleta accettata';
  exception when sqlstate 'P0409' then null;
  end;
  begin
    perform public.save_expense_month(month,2,vals||'{"energy":-1}',false,'ordinario');
    raise exception 'Importo negativo accettato';
  exception when sqlstate '22023' then null;
  end;
  assert (select count(*)=2 from public.expense_history(month));
  j := public.analytics_period(day,day)->0;
  assert (j->>'revenue')::int=1000 and (j->>'gross')::int=1100 and (j->>'tickets')::int=1, j::text;
  assert (j->>'food')::int=120 and (j->>'waste')::int=600, j::text;
  assert (j#>>'{amounts,energy}')::int=31000 and not (j->>'estimated')::boolean;
  perform public.record_ingredient_price(ing,25,'kg','manual');
  assert public.analytics_period(day,day)->0=j, 'Costo alterato dal nuovo listino';
  foreach surface in array array['web','telegram','whatsapp'] loop
    perform set_config('request.jwt.claims',jsonb_build_object('sub',owner1,'role','authenticated',
      'bakeryos_channel','whatsapp','bakeryos_surface',surface)::text,true);
    if surface='whatsapp' then
      begin
        perform public.analytics_period(day,day);
        raise exception 'Accesso da WhatsApp';
      exception when insufficient_privilege then null;
      end;
    else
      assert public.analytics_period(day,day)->0=j, 'Aggregato diverso tra sito e canale';
    end if;
    begin
      perform public.save_expense_month(month,2,vals,true,'ordinario');
      raise exception 'Scrittura da chat';
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.expense_history(month);
      raise exception 'Storico accessibile dalla chat';
    exception when insufficient_privilege then null;
    end;
  end loop;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',viewer,'role','authenticated')::text,true);
  begin
    perform public.analytics_period(day,day);
    raise exception 'Lettura costi operatore';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner2,'role','authenticated')::text,true);
  assert public.analytics_period(day,day)#>'{0,amounts}'='null'::jsonb;
  assert not exists(select from public.expense_history(month));
  begin
    perform 1 from public.expense_months;
    raise exception 'Lettura tabella diretta';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
