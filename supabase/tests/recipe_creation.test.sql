-- Un errore sulle righe deve lasciare libero anche il nome della nuova ricetta.
begin;
do $$
declare
  org uuid := gen_random_uuid();
  usr uuid := gen_random_uuid();
  reader uuid := gen_random_uuid();
  product uuid := gen_random_uuid();
  header jsonb := '{"name":"Frolla","basePortions":12,"vatRate":10,"sellPricePerPortion":1.5}';
  lines jsonb;
  recipe uuid;
  invalid_yield jsonb;
begin
  insert into auth.users(instance_id,id,aud,role,email)
  values ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','recipe-creator@test.local'),
         ('00000000-0000-0000-0000-000000000000',reader,'authenticated','authenticated','recipe-reader@test.local');
  insert into public.organizations(id,name,slug,account_type) values(org,'Ricette','recipe-create-test','customer');
  insert into public.org_members(organization_id,user_id,role) values(org,usr,'baker'),(org,reader,'viewer');
  insert into public.ingredient_products(id,organization_id,name,unit) values(product,org,'Burro','kg');
  lines := jsonb_build_array(jsonb_build_object('ingredientProductId',product,'quantity',150.1234,'unit','g'));
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  begin
    perform public.create_recipe_with_lines(org,header,lines || lines);
    raise exception 'Riga duplicata accettata';
  exception when unique_violation then null; end;
  assert not exists(select from public.recipes where organization_id = org);
  begin
    perform public.create_recipe_with_lines(org,header,'[]');
    raise exception 'Ricetta vuota accettata';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.create_recipe_with_lines(org,header,jsonb_set(lines,'{0,quantity}','0.00001'));
    raise exception 'Dose non rappresentabile accettata';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.create_recipe_with_lines(org,header,jsonb_set(lines,'{0,unit}','"l"'));
    raise exception 'Unità incompatibile accettata';
  exception when sqlstate 'P0045' then null; end;
  begin
    perform public.create_recipe_with_lines(gen_random_uuid(),header,lines);
    raise exception 'Organizzazione diversa accettata';
  exception when sqlstate 'P0045' then null; end;
  assert not exists(select from public.recipes where organization_id = org);
  for invalid_yield in select value from jsonb_array_elements('[null,"4",0,-1,1.5,100001]') loop
    begin
      perform public.create_recipe_with_lines(org,header || jsonb_build_object('piecesPerBatch', invalid_yield),lines);
      raise exception 'Pezzi per dose non validi accettati';
    exception when sqlstate 'P0042' then null; end;
  end loop;
  recipe := public.create_recipe_with_lines(org,header,lines);
  assert exists(select from public.recipes where id=recipe and name='Frolla' and base_portions=12
    and vat_rate=10 and sell_price_per_portion=1.5 and yield_quantity is null);
  assert exists(select from public.recipe_ingredients where recipe_id=recipe and ingredient_product_id=product
    and quantity=150.1234 and unit='g');
  recipe := public.create_recipe_with_lines(org,header || '{"name":"Crostata","piecesPerBatch":2}',lines);
  assert exists(select from public.recipes where id=recipe and base_portions=12 and yield_quantity=2 and yield_unit='pz');
  perform set_config('request.jwt.claims',json_build_object('sub',reader,'role','authenticated')::text,true);
  begin
    perform public.create_recipe_with_lines(org,header || '{"name":"Crema"}',lines);
    raise exception 'Creazione ammessa in sola lettura';
  exception when sqlstate 'P0050' then null; end;
  assert (select count(*)=2 from public.recipes where organization_id=org);
end $$;
rollback;
