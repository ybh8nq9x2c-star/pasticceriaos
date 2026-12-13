-- Un solo carico, anche quando si passa dalla chat al sito o al marketplace.
begin;
do $$
declare
  org uuid:=gen_random_uuid(); vendor uuid:=gen_random_uuid();
  usr uuid:=gen_random_uuid(); other_usr uuid:=gen_random_uuid();
  supplier uuid:=gen_random_uuid(); product uuid:=gen_random_uuid();
  conn uuid:=gen_random_uuid(); catalog uuid:=gen_random_uuid();
  ordered uuid:=gen_random_uuid(); mo uuid; po uuid; session_id uuid;
  edited_order uuid:=gen_random_uuid(); fresh_order uuid:=gen_random_uuid(); draft_id uuid;
  first_id uuid:=gen_random_uuid(); second_id uuid:=gen_random_uuid();
  d date:=(now() at time zone 'Europe/Rome')::date;
  token text; preview jsonb;
begin
  insert into auth.users(instance_id,id,aud,role,email) values
    ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','ricezione124@test.local'),
    ('00000000-0000-0000-0000-000000000000',other_usr,'authenticated','authenticated','fornitore124@test.local');
  insert into organizations(id,name,slug,account_type) values
    (org,'Laboratorio','laboratorio-124','customer'),(vendor,'Molino','molino-124','supplier');
  insert into org_members(organization_id,user_id,role) values(org,usr,'owner'),(vendor,other_usr,'owner');
  insert into supplier_customer_connections(id,customer_org_id,supplier_org_id,status) values(conn,org,vendor,'active');
  insert into supplier_catalog_items(id,supplier_org_id,name,unit,unit_price,is_active) values(catalog,vendor,'Farina','kg',1,true);
  insert into suppliers(id,organization_id,supplier_org_id,name,email) values(supplier,org,vendor,'Molino','molino124@test.local');
  insert into ingredient_products(id,organization_id,supplier_id,name,unit) values(product,org,supplier,'Farina','kg');
  insert into purchase_receipts(id,organization_id,mode,supplier_id,status,created_by) values
    (first_id,org,'bakery',supplier,'draft',usr),(second_id,org,'bakery',supplier,'draft',usr);
  insert into purchase_receipt_lines(receipt_id,product_id,raw_product_name,qty_received,unit,line_status)
    values(first_id,product,'Farina',5,'kg','matched'),(second_id,product,'Farina',5000,'g','matched');
  insert into purchase_orders(id,organization_id,supplier_id,status,order_date,sent_at,created_by)
    values(ordered,org,supplier,'confirmed',d,now(),usr),
          (edited_order,org,supplier,'confirmed',d,now(),usr),
          (fresh_order,org,supplier,'confirmed',d,now(),usr);
  insert into order_line_items(purchase_order_id,ingredient_product_id,quantity_ordered,quantity_received,unit)
    values(ordered,product,9,0,'kg'),(edited_order,product,5,0,'kg'),(fresh_order,product,5,0,'kg');
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  perform public.complete_purchase_receipt(first_id);
  begin
    perform public.complete_purchase_receipt(second_id);
    raise exception 'Secondo carico manuale privo di DDT accettato senza verifica';
  exception when sqlstate 'P0295' then get stacked diagnostics token=pg_exception_detail;
  end;
  assert length(token)=32;
  assert (select current_quantity=5 from inventory_levels where ingredient_product_id=product);
  assert (select qty_posted=0 from purchase_receipt_lines where receipt_id=second_id);
  preview:=public.receipt_repeat_preview(supplier,d,null,null,
    jsonb_build_array(jsonb_build_object('product_id',product,'quantity',5000,'unit','g')));
  assert preview is not null;
  assert public.receipt_repeat_preview(null,d,null,null,
    jsonb_build_array(jsonb_build_object('product_id',product,'quantity',5,'unit','kg'))) is not null;
  assert public.receipt_repeat_preview(null,d+1,null,null,
    jsonb_build_array(jsonb_build_object('product_id',product,'quantity',5,'unit','kg'))) is null;
  assert public.receipt_repeat_preview(supplier,d+1,null,null,
    jsonb_build_array(jsonb_build_object('product_id',product,'quantity',5,'unit','kg'))) is null;
  -- La chat non ha ancora l'identificativo della nuova sessione.
  perform public.complete_distinct_receipt(second_id,preview->>'review',true);
  assert (select current_quantity=10 from inventory_levels where ingredient_product_id=product);

  -- Anche l'ordine incontra la consegna manuale. Un nuovo parziale di 4
  -- passa senza conferma e resta riconoscibile separatamente dai primi 5.
  preview:=public.receipt_repeat_preview(supplier,d,null,null,jsonb_build_array(
    jsonb_build_object('product_id',product,'quantity',5,'unit','kg','order_id',ordered)));
  session_id:=public.open_receipt_for_order(ordered);
  update purchase_receipt_lines set qty_received=5 where receipt_id=session_id;
  begin
    perform public.complete_distinct_receipt(session_id,token);
    raise exception 'Usata una conferma vecchia per un altro ordine';
  exception when sqlstate 'P0295' then null;
  end;
  assert (select quantity_received=0 from order_line_items where purchase_order_id=ordered);
  perform public.complete_distinct_receipt(session_id,preview->>'review',true);
  -- «Tutto» dopo 5 kg già contabilizzati carica solo i 4 residui.
  assert public.receive_in_full(p_order_id=>ordered)='completed';
  assert (select quantity_received=9 from order_line_items where purchase_order_id=ordered);
  assert public.receipt_repeat_preview(supplier,d,null,'124',
    jsonb_build_array(jsonb_build_object('product_id',product,'quantity',4,'unit','kg'))) is not null;
  assert (select current_quantity=19 from inventory_levels where ingredient_product_id=product);
  assert (select count(distinct receipt_posting_id)=2 from inventory_movements where reference_id=session_id);
  assert public.receipt_repeat_preview(supplier,d,session_id,null,jsonb_build_array(
    jsonb_build_object('product_id',product,'quantity',4,'unit','kg'))) is null;

  mo:=public.place_marketplace_order(conn,jsonb_build_array(jsonb_build_object('catalog_item_id',catalog,'quantity',9)),null,'marketplace-repeat-124');
  perform set_config('request.jwt.claims',json_build_object('sub',other_usr,'role','authenticated')::text,true);
  assert public.receipt_repeat_preview(supplier,d,null,null,
    jsonb_build_array(jsonb_build_object('product_id',product,'quantity',5,'unit','kg'))) is null;
  update marketplace_orders set status='accepted' where id=mo;
  update marketplace_orders set status='in_preparation' where id=mo;
  update marketplace_orders set status='shipped' where id=mo;
  update marketplace_orders set status='delivered' where id=mo;
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  begin
    perform public.receive_marketplace_order(mo);
    raise exception 'Ordine marketplace duplicato senza avviso';
  exception when sqlstate 'P0295' then get stacked diagnostics token=pg_exception_detail;
  end;
  assert not exists(select from purchase_orders where marketplace_order_id=mo);
  assert (select current_quantity=19 from inventory_levels where ingredient_product_id=product);
  po:=public.receive_distinct_marketplace_order(mo,token);
  assert public.receive_marketplace_order(mo)=po;
  assert (select current_quantity=28 from inventory_levels where ingredient_product_id=product);
  -- La stessa sessione è esclusa, perciò l'unico candidato da 9 è il marketplace.
  preview:=public.receipt_repeat_preview(supplier,d,session_id,null,jsonb_build_array(
    jsonb_build_object('product_id',product,'quantity',9,'unit','kg')));
  assert preview->>'message' like '%marketplace%';

  -- Il ricevimento veloce non riscrive la quantità salvata dal collega.
  draft_id:=public.open_receipt_for_order(edited_order);
  update purchase_receipt_lines set qty_received=2 where receipt_id=draft_id;
  begin
    perform public.receive_in_full(p_order_id=>edited_order);
    raise exception 'Sovrascritta una quantità di bozza';
  exception when sqlstate 'P0296' then null;
  end;
  assert (select qty_received=2 and qty_posted=0 from purchase_receipt_lines where receipt_id=draft_id);
  update purchase_receipt_lines set qty_received=0 where receipt_id=draft_id;
  begin
    perform public.receive_in_full(p_receipt_id=>draft_id);
    raise exception 'Ricevimento identico senza conferma';
  exception when sqlstate 'P0295' then null;
  end;
  assert (select qty_received=0 and qty_posted=0 and line_status='matched'
    from purchase_receipt_lines where receipt_id=draft_id);
  insert into purchase_receipt_lines(receipt_id,product_id,raw_product_name,qty_received,unit,line_status)
    values(draft_id,product,'Farina extra',1,'kg','matched');
  begin
    perform public.receive_in_full(p_order_id=>edited_order);
    raise exception 'Caricata una riga extra non confermata';
  exception when sqlstate 'P0296' then null;
  end;
  assert (select quantity_received=0 from order_line_items where purchase_order_id=edited_order);
  assert not exists(select from inventory_movements where reference_id=draft_id);

  -- Senza sessione iniziale non resta una bozza dopo il rifiuto. Il
  -- secondo tap vale per questo ordine anche se nasce un nuovo id.
  begin
    perform public.receive_in_full(p_order_id=>fresh_order);
    raise exception 'Caricata una consegna identica senza conferma';
  exception when sqlstate 'P0295' then get stacked diagnostics token=pg_exception_detail;
  end;
  assert not exists(select from purchase_receipts where purchase_order_id=fresh_order);
  assert (select current_quantity=28 from inventory_levels where ingredient_product_id=product);
  assert public.receive_in_full(p_order_id=>fresh_order,p_review=>token)='completed';
  assert (select current_quantity=33 from inventory_levels where ingredient_product_id=product);
end $$;
rollback;
