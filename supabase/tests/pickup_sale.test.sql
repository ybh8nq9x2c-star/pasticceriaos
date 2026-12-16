-- 124. Il pagamento usa il residuo, la vendita l'intero prezzo pattuito.
begin;

do $$
declare
  org uuid:=gen_random_uuid(); second_org uuid:=gen_random_uuid();
  owner_id uuid:=gen_random_uuid(); viewer uuid:=gen_random_uuid(); other_owner uuid:=gen_random_uuid();
  cake uuid:=gen_random_uuid(); other_recipe uuid:=gen_random_uuid();
  booking uuid; no_balance uuid; new_price uuid; pos_order uuid;
  request_key uuid:=gen_random_uuid(); sold uuid; existing uuid;
  day date:=(now() at time zone 'Europe/Rome')::date;
  items jsonb; payload jsonb; bad jsonb; result jsonb;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    select '00000000-0000-0000-0000-000000000000',u,'authenticated','authenticated',u::text||'@test.local'
    from unnest(array[owner_id,viewer,other_owner]) u;
  insert into public.organizations(id,name,slug,account_type)
    values(org,'Laboratorio','test-pickup-sale','customer'),(second_org,'Altra','test-pickup-sale-b','customer');
  insert into public.org_members(organization_id,user_id,role)
    values(org,owner_id,'owner'),(org,viewer,'viewer'),(second_org,other_owner,'owner');
  insert into public.recipes(id,organization_id,name,base_portions,yield_quantity)
    values(cake,org,'Torta',10,1),(other_recipe,org,'Altra',10,1);
  insert into public.finished_goods_movements(organization_id,recipe_id,movement_type,quantity_delta)
    values(org,cake,'production_output',10);
  insert into public.pos_configs(organization_id,provider,store_id,is_active,verified_at)
    values(org,'mipos','pickups',true,now());
  perform set_config('request.jwt.claims',json_build_object('sub',owner_id,'role','authenticated')::text,true);
  set local role authenticated;

  items:=jsonb_build_array(jsonb_build_object('recipe_id',cake,'description','Torta','quantity',1,'unit_price',120));
  payload:=jsonb_build_object(
    'source','manual','external_sale_id','R-124','sold_at',now(),'status','processed',
    'lines',jsonb_build_array(jsonb_build_object('product_name_snapshot','Torta','external_product_ref','Torta',
      'recipe_id',cake,'quantity',1,'unit_price',120,'status','deducted')));
  booking:=public.create_customer_order('Maria',null,null,day,null,null,40,items);
  begin
    perform public.register_pickup_sale(booking,payload,40,80,request_key);
    raise exception 'Venduto prima del ritiro';
  exception when sqlstate 'P0290' then null; end;
  update public.customer_orders set status='ready' where id=booking;
  begin
    update public.customer_orders set status='delivered' where id=booking;
    raise exception 'Consegna manuale senza vendita';
  exception when sqlstate 'P0290' then null; end;
  begin
    perform public.register_pickup_sale(booking,payload,0,0,gen_random_uuid());
    raise exception 'Saldo obsoleto accettato senza richiesta di incasso';
  exception when sqlstate 'P0290' then null; end;
  assert (select status='ready' from public.customer_orders where id=booking);

  for bad in select * from (values
    (jsonb_set(payload,'{lines,0,quantity}','2')),
    (jsonb_set(payload,'{lines,0,unit_price}','80')),
    (jsonb_set(payload,'{lines,0,unit_price}','null')),
    (jsonb_set(payload,'{lines,0,recipe_id}',to_jsonb(other_recipe))),
    (jsonb_set(payload,'{lines,0,recipe_id}','null')),
    (jsonb_set(payload,'{lines}',(payload->'lines')||(payload->'lines'))),
    (jsonb_set(payload,'{lines}','[]'))
  ) as invalid(data) loop
    begin
      perform public.register_pickup_sale(booking,bad,40,80,request_key);
      raise exception 'Registrate righe diverse dalla prenotazione %',bad;
    exception when sqlstate 'P0290' then null; end;
  end loop;
  begin
    perform public.register_pickup_sale(booking,payload,0,120,request_key);
    raise exception 'Acconto ignorato';
  exception when sqlstate 'P0290' then null; end;
  assert not exists(select from public.customer_payments);
  assert not exists(select from public.customer_order_sales);
  assert not exists(select from public.sales);
  assert (select current_quantity=10 from public.finished_goods_levels where recipe_id=cake);

  -- Il totale eventualmente ricevuto dal modulo non può sostituire i prezzi del ritiro.
  payload:=payload||'{"total_amount":80}'::jsonb;
  result:=public.register_pickup_sale(booking,payload,40,80,request_key);
  assert (select status='delivered' from public.customer_orders where id=booking);
  sold:=(result->>'id')::uuid;
  assert (result->>'linked')::int=1 and (result->>'replayed')::boolean=false;
  assert (select total_amount=120 from public.sales where id=sold);
  assert (select unit_price=120 and quantity=1 from public.sale_lines where sale_id=sold);
  assert (select count(*)=1 from public.customer_order_sales s join public.customer_payments p
    on p.id=s.payment_id and p.order_id=s.order_id where s.sale_id=sold and s.order_id=booking
    and p.kind='balance' and p.amount=80);
  assert (select deposit_paid=40 from public.customer_orders where id=booking);
  assert public.register_pickup_sale(booking,payload||jsonb_build_object('sold_at',now()+interval '1 minute'),
    40,80,request_key)=result||'{"replayed":true}'::jsonb;
  begin
    perform public.register_pickup_sale(booking,payload,40,0,request_key);
    raise exception 'Riutilizzo della chiave con dati diversi';
  exception when sqlstate 'P0270' then null; end;
  begin
    perform public.register_pickup_sale(booking,payload||'{"external_sale_id":"R-124-2"}',120,0,gen_random_uuid());
    raise exception 'Seconda vendita per lo stesso ritiro';
  exception when sqlstate 'P0290' then null; end;
  assert (select count(*)=1 from public.sales);
  assert (select count(*)=1 from public.customer_payments);
  assert (select current_quantity=9 from public.finished_goods_levels where recipe_id=cake);

  -- Senza richiesta esplicita di incasso resta il residuo di 80 euro.
  no_balance:=public.create_customer_order('Mario',null,null,day,null,null,40,items);
  -- Ritiro storico già consegnato prima della migrazione.
  reset role;
  update public.customer_orders set status='delivered' where id=no_balance;
  set local role authenticated;
  payload:=payload||'{"external_sale_id":"R-124-3"}'::jsonb;
  result:=public.register_pickup_sale(no_balance,payload,40,0,gen_random_uuid());
  assert (select total_amount=120 from public.sales where id=(result->>'id')::uuid);
  assert (select payment_id is null from public.customer_order_sales where order_id=no_balance);
  assert not exists(select from public.customer_payments where order_id=no_balance);
  assert (select current_quantity=8 from public.finished_goods_levels where recipe_id=cake);

  -- Prezzo ancora da concordare. La collisione di scontrino annulla anche il
  -- completamento del prezzo, il pagamento e il collegamento al ritiro.
  new_price:=public.create_customer_order('Ada',null,null,day,null,null,null,items#-'{0,unit_price}');
  update public.customer_orders set status='ready' where id=new_price;
  payload:=payload||'{"external_sale_id":"R-124-4","total_amount":120}'::jsonb;
  begin
    perform public.register_pickup_sale(new_price,payload#-'{lines,0,unit_price}',0,0,gen_random_uuid());
    raise exception 'Vendita ritiro senza prezzo';
  exception when sqlstate 'P0290' then null; end;
  existing:=public.ingest_sale(payload);
  request_key:=gen_random_uuid();
  begin
    perform public.register_pickup_sale(new_price,payload,0,120,request_key);
    raise exception 'Collegata una vendita appartenente ad altro scontrino';
  exception when sqlstate 'P0290' then null; end;
  assert (select status='ready' and total_amount is null from public.customer_orders where id=new_price);
  assert (select unit_price is null from public.customer_order_items where customer_order_id=new_price);
  assert not exists(select from public.customer_order_sales where order_id=new_price or sale_id=existing);
  assert not exists(select from public.customer_payments where order_id=new_price);
  assert (select current_quantity=7 from public.finished_goods_levels where recipe_id=cake);

  -- La stessa richiesta precedentemente fallita si può completare col codice corretto.
  payload:=payload||'{"external_sale_id":"R-124-5"}'::jsonb;
  result:=public.register_pickup_sale(new_price,payload,0,120,request_key);
  assert (select total_amount=120 from public.customer_orders where id=new_price);
  assert (select unit_price=120 from public.customer_order_items where customer_order_id=new_price);
  assert (select amount=120 and kind='balance' from public.customer_payments where order_id=new_price);
  assert (select current_quantity=6 from public.finished_goods_levels where recipe_id=cake);

  pos_order:=public.create_customer_order('Cassa',null,null,day,null,null,40,items);
  update public.customer_orders set status='ready' where id=pos_order;
  payload:=payload||'{"external_sale_id":"R-124-6"}'::jsonb;
  perform set_config('request.jwt.claims',json_build_object('sub',viewer,'role','authenticated')::text,true);
  assert (select count(*)=3 from public.customer_order_sales);
  begin
    perform public.register_pickup_sale(pos_order,payload,40,80,gen_random_uuid());
    raise exception 'Vendita ammessa con accesso in sola lettura';
  exception when sqlstate 'P0050' then null; end;
  perform set_config('request.jwt.claims',json_build_object('sub',other_owner,'role','authenticated')::text,true);
  assert not exists(select from public.customer_order_sales);
  begin
    perform public.register_pickup_sale(pos_order,payload,40,80,gen_random_uuid());
    raise exception 'Vendita ammessa da un’altra pasticceria';
  exception when sqlstate 'P0290' then null; end;
  perform set_config('request.jwt.claims',json_build_object('sub',owner_id,'role','authenticated')::text,true);
  -- Lo storno ripristina i pezzi, non restituisce denaro. Va riaperta la scheda.
  perform public.reverse_sale(sold);
  assert (select current_quantity=7 from public.finished_goods_levels where recipe_id=cake);
  begin
    perform public.register_pickup_sale(booking,payload,120,0,gen_random_uuid());
    raise exception 'Vendita da una pagina rimasta aperta prima dello storno';
  exception when sqlstate 'P0290' then null; end;
  result:=public.register_pickup_sale(booking,payload||'{"external_sale_id":"R-124-REPLACE","previous_sales":1}',120,0,gen_random_uuid());
  assert (select count(*)=2 from public.customer_order_sales where order_id=booking);
  assert (select count(*)=1 from public.customer_payments where order_id=booking);
  assert (select count(*)=1 from public.customer_order_sales link join public.sales sale on sale.id=link.sale_id
          where link.order_id=booking and sale.status not in ('reversed','void'));
  assert (select current_quantity=6 from public.finished_goods_levels where recipe_id=cake);
  -- Acconto pari al totale. Scarico dei pezzi, nessun altro incasso.
  booking:=public.create_customer_order('Lia',null,null,day,null,null,120,items);
  update public.customer_orders set status='ready' where id=booking;
  result:=public.register_pickup_sale(booking,payload||'{"external_sale_id":"R-146-PAID"}',120,0,gen_random_uuid());
  assert (select status='delivered' from public.customer_orders where id=booking);
  assert (select payment_id is null from public.customer_order_sales where order_id=booking);
  assert not exists(select from public.customer_payments where order_id=booking);
  assert (select current_quantity=5 from public.finished_goods_levels where recipe_id=cake);
  perform public.set_sales_regime('pos');
  update public.customer_orders set status='delivered' where id=pos_order;
  assert (select status='delivered' from public.customer_orders where id=pos_order);
  begin
    perform public.register_pickup_sale(pos_order,payload,40,80,gen_random_uuid());
    raise exception 'Doppia vendita ammessa con cassa collegata';
  exception when sqlstate 'P0290' then null; end;
  assert not exists(select from public.customer_payments where order_id=pos_order);
  assert not exists(select from public.sales where external_sale_id='R-124-6');
  assert (select current_quantity=5 from public.finished_goods_levels where recipe_id=cake);
  assert not exists(select from public.inventory_movements);
  reset role;

  assert (select relrowsecurity from pg_class where oid='public.customer_order_sales'::regclass);
  assert not has_table_privilege('authenticated','public.customer_order_sales','insert,update,delete,truncate');
  assert not has_table_privilege('anon','public.customer_order_sales','select,insert,update,delete,truncate');
  assert not has_function_privilege('anon','public.register_pickup_sale(uuid,jsonb,numeric,numeric,uuid)','execute');
end $$;
rollback;
