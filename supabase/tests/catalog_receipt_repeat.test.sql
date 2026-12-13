-- F01, F13, F18. Dati locali e rollback integrale.
begin;
do $$
declare
  org uuid := gen_random_uuid();
  usr uuid := gen_random_uuid();
  supplier uuid := gen_random_uuid();
  ingredient uuid := gen_random_uuid();
  first_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid();
  day date := (now() at time zone 'Europe/Rome')::date;
  warning jsonb;
  token text;
  request_key uuid := gen_random_uuid();
  movement uuid;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    values ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','test-repeat@test.local');
  insert into organizations(id,name,slug,account_type) values(org,'Prova','test-repeat','customer');
  insert into org_members(organization_id,user_id,role) values(org,usr,'owner');
  insert into suppliers(id,organization_id,name,email) values(supplier,org,'Molino','supplier-repeat@test.local');
  set local timezone to 'Pacific/Honolulu';
  insert into purchase_orders(organization_id,supplier_id,status,created_by) values(org,supplier,'draft',usr);
  assert (select order_date = day from purchase_orders where organization_id = org);
  insert into ingredient_products(id,organization_id,supplier_id,name,unit) values(ingredient,org,supplier,'Farina','g');
  update ingredient_products set unit='kg' where id=ingredient;
  begin
    insert into inventory_movements(organization_id,ingredient_product_id,movement_type,quantity_delta,unit)
      values(org,ingredient,'initial_stock',25,'g');
    raise exception 'Unità errata accettata';
  exception when sqlstate 'P0333' then null;
  end;
  insert into purchase_receipts(id,organization_id,mode,supplier_id,status,ddt_number,ddt_date,created_by)
    values(first_id,org,'bakery',supplier,'draft','123',day,usr),
          (second_id,org,'bakery',supplier,'draft',null,null,usr);
  insert into purchase_receipt_lines(receipt_id,product_id,raw_product_name,qty_received,unit,line_status)
    values(first_id,ingredient,'Farina',15,'kg','matched'),
          (first_id,ingredient,'Farina',10000,'g','matched'),
          (second_id,ingredient,'Farina',25,'kg','matched');
  perform set_config('request.jwt.claims', json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  perform public.complete_purchase_receipt(first_id);
  warning := public.receipt_repeat_preview(supplier,day+1,null,'123-A',
    jsonb_build_array(jsonb_build_object('product_id',ingredient,'quantity',25000,'unit','g')));
  assert warning->>'message' like '%123%';
  assert public.receipt_repeat_preview(supplier,day+4,second_id,null,
    jsonb_build_array(jsonb_build_object('product_id',ingredient,'quantity',25,'unit','kg'))) is null;
  assert public.receipt_repeat_preview(supplier,day,second_id,null,
    jsonb_build_array(jsonb_build_object('product_id',ingredient,'quantity',24,'unit','kg'))) is null;
  begin
    perform public.complete_purchase_receipt(second_id);
    raise exception 'Accettata seconda consegna identica senza conferma';
  exception when sqlstate 'P0295' then get stacked diagnostics token = pg_exception_detail;
  end;
  assert length(token) = 32;
  assert (select current_quantity=25 from inventory_levels where ingredient_product_id=ingredient);
  assert (select qty_posted=0 from purchase_receipt_lines where receipt_id=second_id);
  begin
    perform public.complete_distinct_receipt(second_id, warning->>'review');
    raise exception 'Accettata conferma di un altro DDT';
  exception when sqlstate 'P0295' then null;
  end;
  perform public.complete_distinct_receipt(second_id,token);
  assert (select current_quantity=50 from inventory_levels where ingredient_product_id=ingredient);
  perform public.record_inventory_movement(ingredient,'manual_adjustment',-50,'kg','azzero saldo');
  assert (select current_quantity=0 from inventory_levels where ingredient_product_id=ingredient);
  begin
    update ingredient_products set unit='g' where id=ingredient;
    raise exception 'Storico reinterpretato a saldo zero';
  exception when sqlstate 'P0333' then null;
  end;
  update ingredient_products set unit='kg', name='Farina 00' where id=ingredient;
  movement := public.record_inventory_movement_once(request_key,ingredient,'manual_adjustment',5,'kg','rettifica');
  assert public.record_inventory_movement_once(request_key,ingredient,'manual_adjustment',5.0,'kg','rettifica') = movement;
  begin
    perform public.record_inventory_movement_once(request_key,ingredient,'manual_adjustment',6,'kg','rettifica');
    raise exception 'Accettata chiave riutilizzata con quantità diversa';
  exception when sqlstate 'P0270' then null;
  end;
  assert (select current_quantity=5 from inventory_levels where ingredient_product_id=ingredient);
end $$;
rollback;
