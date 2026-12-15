-- Ordine condiviso, carico parziale e due DDT già contabilizzati senza ordine.
begin;
do $$
declare
  org uuid:=gen_random_uuid(); vendor uuid:=gen_random_uuid();
  usr uuid:=gen_random_uuid(); viewer uuid:=gen_random_uuid(); seller uuid:=gen_random_uuid();
  supplier uuid:=gen_random_uuid(); other_supplier uuid:=gen_random_uuid(); conn uuid:=gen_random_uuid();
  catalog uuid:=gen_random_uuid(); product uuid:=gen_random_uuid(); sugar uuid:=gen_random_uuid();
  pieces uuid:=gen_random_uuid(); foreign_product uuid:=gen_random_uuid();
  first_doc uuid:=gen_random_uuid(); second_doc uuid:=gen_random_uuid();
  first_id uuid:=gen_random_uuid(); second_id uuid:=gen_random_uuid();
  d date:=(now() at time zone 'Europe/Rome')::date;
  mo uuid; ml uuid; po uuid; session_id uuid; links jsonb;
  mo_cancel uuid; po_cancel uuid; session_cancel uuid; mo_small uuid; small_line uuid;
  order_items jsonb; stock_before numeric; movements_before bigint;
begin
  insert into auth.users(instance_id,id,aud,role,email) values
    ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','cliente144@test.local'),
    ('00000000-0000-0000-0000-000000000000',viewer,'authenticated','authenticated','lettore144@test.local'),
    ('00000000-0000-0000-0000-000000000000',seller,'authenticated','authenticated','fornitore144@test.local');
  insert into public.organizations(id,name,slug,account_type) values
    (org,'Laboratorio','laboratorio-144','customer'),(vendor,'Molino','molino-144','supplier');
  insert into public.org_members(organization_id,user_id,role) values
    (org,usr,'owner'),(org,viewer,'viewer'),(vendor,seller,'owner');
  insert into public.supplier_customer_connections(id,customer_org_id,supplier_org_id,status) values(conn,org,vendor,'active');
  insert into public.supplier_catalog_items(id,supplier_org_id,name,unit,unit_price,is_active)
    values(catalog,vendor,'Sacco del molino','kg',1.50,true);
  insert into public.suppliers(id,organization_id,supplier_org_id,name,email) values
    (supplier,org,vendor,'Molino','molino144@test.local'),(other_supplier,org,null,'Altro','altro144@test.local');
  insert into public.ingredient_products(id,organization_id,supplier_id,name,unit) values
    (product,org,supplier,'Farina bianca','g'),(sugar,org,supplier,'Zucchero','kg'),
    (pieces,org,supplier,'Uova','pz'),(foreign_product,vendor,null,'Articolo esterno','kg');

  insert into public.commercial_documents(id,organization_id,supplier_id,document_type,document_number,document_date)
    values (first_doc,org,supplier,'delivery_note','1442',d),(second_doc,org,supplier,'delivery_note','1443',d);
  insert into public.purchase_receipts(id,organization_id,mode,supplier_id,status,created_by,ddt_number,ddt_date,source_document_id)
    values(first_id,org,'bakery',supplier,'draft',usr,'1442',d,first_doc),
          (second_id,org,'bakery',supplier,'draft',usr,'1443',d,second_doc);
  insert into public.purchase_receipt_lines(receipt_id,product_id,raw_product_name,qty_received,unit,line_status)
    values (first_id,product,'Farina',3000,'g','matched'),(second_id,product,'Farina',2,'kg','matched');

  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  order_items:=jsonb_build_array(jsonb_build_object('catalog_item_id',catalog,'quantity',10));
  mo:=public.place_marketplace_order(conn,order_items,null,'shared-receipt-144');
  mo_cancel:=public.place_marketplace_order(conn,order_items,null,'shared-cancel-144');
  mo_small:=public.place_marketplace_order(conn,jsonb_build_array(jsonb_build_object('catalog_item_id',catalog,'quantity',1)),null,'shared-small-144');
  select id into ml from public.marketplace_order_lines where order_id=mo;
  select id into small_line from public.marketplace_order_lines where order_id=mo_small;
  links:=jsonb_build_object(ml,product);

  perform set_config('request.jwt.claims',json_build_object('sub',viewer,'role','authenticated')::text,true);
  begin
    perform public.prepare_shared_arrival(mo,links);
    raise exception 'Il lettore ha preparato un ordine.';
  exception when sqlstate 'P0050' then null;
  end;
  begin
    perform public.link_shared_receipt(mo,first_id);
    raise exception 'Il lettore ha collegato un carico.';
  exception when sqlstate 'P0050' then null;
  end;
  perform set_config('request.jwt.claims',json_build_object('sub',seller,'role','authenticated')::text,true);
  begin
    perform public.prepare_shared_receipt(mo,links);
    raise exception 'Il fornitore ha preparato il ricevimento del cliente.';
  exception when sqlstate 'P0044' then null;
  end;
  update public.marketplace_orders set status='accepted' where id=mo_cancel;
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  begin
    perform public.prepare_shared_receipt(mo,jsonb_build_object(ml,foreign_product));
    raise exception 'Ingrediente di un’altra organizzazione accettato.';
  exception when sqlstate 'P0045' then null;
  end;
  begin
    perform public.prepare_shared_receipt(mo,jsonb_build_object(ml,pieces));
    raise exception 'Unità incompatibile accettata.';
  exception when sqlstate 'P0212' then null;
  end;
  begin
    perform public.prepare_shared_receipt(mo,jsonb_build_object(small_line,product));
    raise exception 'Riga di un altro ordine accettata.';
  exception when sqlstate 'P0042' then null;
  end;
  assert not exists (select from public.purchase_orders where marketplace_order_id=mo);

  po:=public.prepare_shared_arrival(mo,links);
  assert public.prepare_shared_receipt(mo,links)=po;
  assert (select status='sent' from public.purchase_orders where id=po);
  assert (select status='submitted' from public.marketplace_orders where id=mo);
  assert (select ingredient_product_id=product and quantity_received=0 and quantity_ordered=10
            from public.order_line_items where marketplace_order_line_id=ml);
  assert (select ingredient_product_id=product from public.shared_item_links where catalog_item_id=catalog);
  assert not exists(select from public.inventory_movements where organization_id=org);
  assert not exists(select from public.ingredient_price_events where ingredient_product_id=product);
  assert (select count(*)=3 from public.ingredient_products where organization_id=org);
  begin
    perform public.prepare_shared_receipt(mo,jsonb_build_object(ml,sugar));
    raise exception 'La riconferma ha sostituito l’ingrediente.';
  exception when sqlstate 'P0290' then null;
  end;
  begin
    perform public.set_order_status(po,'cancelled');
    raise exception 'Annullamento del solo ordine locale accettato.';
  exception when sqlstate 'P0040' then null;
  end;

  -- Un annullamento legittimo prima del carico chiude anche la sessione vuota.
  po_cancel:=public.prepare_shared_receipt(mo_cancel,
    (select jsonb_build_object(id,product) from public.marketplace_order_lines where order_id=mo_cancel));
  assert (select status='confirmed' from public.purchase_orders where id=po_cancel);
  session_cancel:=public.open_receipt_for_order(po_cancel);
  perform set_config('request.jwt.claims',json_build_object('sub',seller,'role','authenticated')::text,true);
  assert not exists(select from public.shared_item_links where catalog_item_id=catalog);
  update public.marketplace_orders set status='cancelled' where id=mo_cancel;
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  assert (select status='cancelled' from public.purchase_orders where id=po_cancel);
  assert (select status='cancelled' from public.purchase_receipts where id=session_cancel);
  begin
    perform public.receive_in_full(p_order_id=>po_cancel);
    raise exception 'Carico da ordine annullato.';
  exception when sqlstate 'P0041' then null;
  end;

  session_id:=public.open_receipt_for_order(po,'bakery','1441',d);
  begin
    update public.purchase_receipts set supplier_id=other_supplier where id=session_id;
    raise exception 'Il ricevimento ha accettato un altro fornitore.';
  exception when sqlstate 'P0045' then null;
  end;
  begin
    update public.purchase_receipt_lines set product_id=sugar,qty_received=4 where receipt_id=session_id;
    perform public.complete_purchase_receipt(session_id);
    raise exception 'È stato evaso un articolo diverso.';
  exception when sqlstate 'P0290' then null;
  end;
  assert not exists(select from public.inventory_movements where organization_id=org);
  update public.purchase_receipt_lines set qty_received=4 where receipt_id=session_id;
  assert public.complete_purchase_receipt(session_id)='partial';
  assert (select current_quantity=4000 from public.inventory_levels where ingredient_product_id=product);
  begin
    update public.marketplace_orders set status='cancelled' where id=mo;
    raise exception 'Ordine condiviso annullato dopo il parziale.';
  exception when sqlstate 'P0040' then null;
  end;
  perform set_config('request.jwt.claims',json_build_object('sub',seller,'role','authenticated')::text,true);
  update public.marketplace_orders set status='accepted' where id=mo;
  begin
    update public.marketplace_orders set status='cancelled' where id=mo;
    raise exception 'Il fornitore ha annullato un ordine parziale.';
  exception when sqlstate 'P0040' then null;
  end;
  update public.marketplace_orders set status='in_preparation' where id=mo;
  update public.marketplace_orders set status='shipped' where id=mo;
  update public.marketplace_orders set status='delivered' where id=mo;
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  begin
    perform public.receive_marketplace_order(mo);
    raise exception 'Ricevimento parziale scambiato per ricevimento integrale.';
  exception when sqlstate 'P0296' then null;
  end;

  -- Due DDT caricati fuori ordine. Il richiamo idempotente non incrementa il saldo.
  assert public.complete_purchase_receipt(first_id)='completed';
  assert public.complete_purchase_receipt(second_id)='completed';
  select count(*) into movements_before from public.inventory_movements where organization_id=org;
  select current_quantity into stock_before from public.inventory_levels where ingredient_product_id=product;
  assert stock_before=9000 and movements_before=3;
  -- Documento già attribuito a un ordine diverso. L'avviso rimane,
  -- ma la scheda non deve offrire un collegamento che la RPC rifiuterebbe.
  assert (select posted_items->0->>'finished'='true' from public.shared_receipt_candidates(mo) where receipt_id=first_id);
  update public.commercial_documents set purchase_order_id=po_cancel where id=first_doc;
  assert (select posted_items->0->>'finished'='false' from public.shared_receipt_candidates(mo) where receipt_id=first_id);
  update public.commercial_documents set purchase_order_id=null where id=first_doc;
  begin
    perform public.prepare_shared_arrival(mo_small,jsonb_build_object(small_line,sugar),first_id);
    raise exception 'Consegna di un ingrediente estraneo collegata.';
  exception when sqlstate 'P0046' then null;
  end;
  begin
    perform public.prepare_shared_arrival(mo_small,jsonb_build_object(small_line,product),first_id);
    raise exception 'Eccedenza attribuita all’ordine.';
  exception when sqlstate 'P0046' then null;
  end;
  assert not exists(select from public.purchase_orders where marketplace_order_id=mo_small);
  assert (select ingredient_product_id=product from public.shared_item_links where catalog_item_id=catalog);
  assert (select purchase_order_id is null from public.purchase_receipts where id=first_id);
  update public.purchase_receipt_lines set qty_received=5 where receipt_id=session_id;
  begin
    perform public.link_shared_receipt(mo,first_id);
    raise exception 'Il collegamento ha assorbito una bozza compilata.';
  exception when sqlstate 'P0290' then null;
  end;
  update public.purchase_receipt_lines set qty_received=4 where receipt_id=session_id;
  assert public.prepare_shared_arrival(mo,links,first_id)=po;
  assert public.link_shared_receipt(mo,first_id)=po;
  assert public.link_shared_receipt(mo,second_id)=po;
  assert (select quantity_received=9 from public.order_line_items where purchase_order_id=po);
  assert (select qty_expected=5 and qty_posted=4 from public.purchase_receipt_lines where receipt_id=session_id);
  assert (select count(*)=2 from public.commercial_documents where id in (first_doc,second_doc) and purchase_order_id=po);
  assert (select count(*)=movements_before from public.inventory_movements where organization_id=org);
  assert (select current_quantity=stock_before from public.inventory_levels where ingredient_product_id=product);
  assert public.receive_in_full(p_order_id=>po)='completed';
  assert public.receive_marketplace_order(mo)=po;
  assert public.link_shared_receipt(mo,first_id)=po;
  assert (select status='received' from public.purchase_orders where id=po);
  assert (select status='delivered' from public.marketplace_orders where id=mo);
  assert (select quantity_received=10 from public.order_line_items where purchase_order_id=po);
  assert (select current_quantity=10000 from public.inventory_levels where ingredient_product_id=product);
  assert (select count(*)=4 from public.inventory_movements where organization_id=org);
end $$;
reset role;
rollback;
