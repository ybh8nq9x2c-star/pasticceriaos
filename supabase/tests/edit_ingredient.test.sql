-- Modifica della scheda e registro prezzi (140). Tutti i dati sono temporanei.
begin;
do $$
declare
  org uuid := gen_random_uuid();
  other_org uuid := gen_random_uuid();
  usr uuid := gen_random_uuid();
  reader uuid := gen_random_uuid();
  item uuid := gen_random_uuid();
  other_item uuid := gen_random_uuid();
  used_item uuid := gen_random_uuid();
  supplier uuid := gen_random_uuid();
  other_supplier uuid := gen_random_uuid();
  opened_at timestamptz := now() - interval '1 minute';
  stamp timestamptz;
  bad_patch jsonb;
begin
  assert not has_function_privilege('anon', 'public.edit_ingredient(uuid,timestamptz,jsonb)', 'execute');
  insert into auth.users(instance_id,id,aud,role,email)
    values ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','ingredient-editor@test.local'),
           ('00000000-0000-0000-0000-000000000000',reader,'authenticated','authenticated','ingredient-reader@test.local');
  insert into public.organizations(id,name,slug,account_type)
    values (org,'Laboratorio','ingredient-editor','customer'),(other_org,'Altro','ingredient-other','customer');
  insert into public.org_members(organization_id,user_id,role) values (org,usr,'baker'),(org,reader,'viewer');
  insert into public.suppliers(id,organization_id,name,email)
    values (supplier,org,'Molino','molino@test.local'),(other_supplier,other_org,'Altro','altro@test.local');
  insert into public.ingredient_products(id,organization_id,name,unit,updated_at)
    values (item,org,'Farina','kg',opened_at),(used_item,org,'Burro','kg',opened_at),
           (other_item,other_org,'Zucchero','kg',opened_at);
  insert into public.inventory_movements(organization_id,ingredient_product_id,movement_type,quantity_delta,unit)
    values (org,used_item,'initial_stock',2,'kg');

  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  -- Senza modifiche, la versione resta quella dell'apertura.
  perform public.edit_ingredient(item,opened_at,'{}');
  assert (select updated_at = opened_at from public.ingredient_products where id=item);

  -- Un prezzo registrato da un altro flusso invalida la scheda aperta.
  perform public.record_ingredient_price(item,2,'kg','manual');
  select updated_at into strict stamp from public.ingredient_products where id=item;
  assert stamp <> opened_at;
  begin
    perform public.edit_ingredient(item,opened_at,'{"notes":"vecchia scheda","unit_price":1}');
    raise exception 'Prezzo sovrascritto da una scheda superata';
  exception when sqlstate 'P0290' then null; end;
  assert (select notes is null and unit_price=2 from public.ingredient_products where id=item);

  -- Solo il cambio di unità riproietta il prezzo. Anche confermare il valore
  -- convertito o modificare le note deve lasciare intatti gli eventi esistenti.
  perform public.edit_ingredient(item,stamp,'{"unit":"g"}');
  assert (select unit='g' and unit_price=0.002 from public.ingredient_products where id=item);
  perform public.edit_ingredient(item,stamp,'{"unit_price":0.002}');
  perform public.edit_ingredient(item,stamp,jsonb_build_object(
    'sku','F00','notes','sacco','supplier_id',supplier,'vat_rate',4));
  assert (select count(*)=1 and min(unit_price)=2 from public.ingredient_price_events where ingredient_product_id=item);

  -- Il prezzo esplicito è nell'unità finale. Le chiavi assenti restano invariate.
  perform public.edit_ingredient(item,stamp,'{"unit":"kg","unit_price":2.5,"name":"Farina 00"}');
  assert exists(select from public.ingredient_products where id=item and name='Farina 00' and sku='F00'
    and supplier_id=supplier and vat_rate=4 and notes='sacco' and unit='kg' and unit_price=2.5 and is_active);
  assert exists(select from public.ingredient_price_events where ingredient_product_id=item
    and unit_price=2.5 and unit='kg' and source='manual' and recorded_by=usr);

  -- Il passaggio a pezzi senza nuovo prezzo fallisce dopo la riproiezione.
  -- Anche in questo caso l'intera modifica deve essere annullata.
  for bad_patch in select value from jsonb_array_elements(
    '[{"unit":"pz"},{"unit_price":null},{"unit_price":-1},{"unit_price":0.000000001},
      {"unit_price":"2.5"},{"is_active":false},{"name":null},{"vat_rate":5.001}]'
  ) loop
    begin
      perform public.edit_ingredient(item,stamp,bad_patch || '{"notes":"da annullare"}'::jsonb);
      raise exception 'Modifica non valida accettata %',bad_patch;
    exception when sqlstate 'P0042' then null; end;
    assert (select unit='kg' and unit_price=2.5 and notes='sacco' and is_active from public.ingredient_products where id=item);
  end loop;
  assert (select count(*)=2 from public.ingredient_price_events where ingredient_product_id=item);
  begin
    perform public.edit_ingredient(used_item,opened_at,'{"unit":"g","unit_price":0.006}');
    raise exception 'Cambio di unità ammesso dopo il primo movimento';
  exception when sqlstate 'P0333' then null; end;
  begin
    perform public.edit_ingredient(other_item,opened_at,'{"name":"Altro"}');
    raise exception 'Modifica di un ingrediente di un’altra pasticceria';
  exception when sqlstate 'P0045' then null; end;
  begin
    perform public.edit_ingredient(item,stamp,jsonb_build_object('supplier_id',other_supplier));
    raise exception 'Collegamento a un fornitore di un’altra pasticceria';
  exception when sqlstate 'P0045' then null; end;
  perform public.edit_ingredient(item,stamp,'{"sku":null,"supplier_id":null,"notes":null,"vat_rate":null}');
  assert exists(select from public.ingredient_products where id=item and sku is null and supplier_id is null
    and notes is null and vat_rate is null and unit_price=2.5 and is_active);
  perform set_config('request.jwt.claims',json_build_object('sub',reader,'role','authenticated')::text,true);
  begin
    perform public.edit_ingredient(item,stamp,'{"unit_price":1}');
    raise exception 'Modifica ammessa in sola lettura';
  exception when sqlstate 'P0050' then null; end;
end $$;
rollback;
