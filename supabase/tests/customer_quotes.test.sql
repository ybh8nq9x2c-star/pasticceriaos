-- 123. Test end-to-end delle RPC con due pasticcerie, tre ruoli e un fornitore.
begin;

insert into auth.users(instance_id,id,aud,role,email)
select '00000000-0000-0000-0000-000000000000',u.id::uuid,'authenticated','authenticated',u.email from (values
  ('12300000-0000-4000-8000-0000000000a1','preventivo-owner@test.local'),
  ('12300000-0000-4000-8000-0000000000a2','preventivo-viewer@test.local'),
  ('12300000-0000-4000-8000-0000000000a3','preventivo-baker@test.local'),
  ('12300000-0000-4000-8000-0000000000b1','preventivo-other@test.local'),
  ('12300000-0000-4000-8000-0000000000c1','preventivo-supplier@test.local')
) u(id,email);
insert into public.organizations(id,name,slug,account_type) values
  ('12300000-1111-4000-8000-00000000000a','Laboratorio A','test-preventivi-a','customer'),
  ('12300000-1111-4000-8000-00000000000b','Laboratorio B','test-preventivi-b','customer'),
  ('12300000-1111-4000-8000-00000000000c','Fornitore','test-preventivi-c','supplier');
insert into public.org_members(organization_id,user_id,role) values
  ('12300000-1111-4000-8000-00000000000a','12300000-0000-4000-8000-0000000000a1','owner'),
  ('12300000-1111-4000-8000-00000000000a','12300000-0000-4000-8000-0000000000a2','viewer'),
  ('12300000-1111-4000-8000-00000000000a','12300000-0000-4000-8000-0000000000a3','baker'),
  ('12300000-1111-4000-8000-00000000000b','12300000-0000-4000-8000-0000000000b1','owner'),
  ('12300000-1111-4000-8000-00000000000c','12300000-0000-4000-8000-0000000000c1','owner');
insert into public.recipes(id,organization_id,name,base_portions,yield_quantity) values
  ('12300000-3333-4000-8000-0000000000e1','12300000-1111-4000-8000-00000000000a','Torta',10,1),
  ('12300000-3333-4000-8000-0000000000e2','12300000-1111-4000-8000-00000000000a','Cornetto',10,10),
  ('12300000-3333-4000-8000-0000000000e3','12300000-1111-4000-8000-00000000000a','Da verificare',10,null),
  ('12300000-3333-4000-8000-0000000000e4','12300000-1111-4000-8000-00000000000b','Torta di B',10,1);

-- Per sfornare i cornetti della prenotazione occorre una ricetta completa.
insert into public.ingredient_products(id,organization_id,name,unit) values
  ('12300000-2222-4000-8000-0000000000f1','12300000-1111-4000-8000-00000000000a','Farina','kg');
insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit) values
  ('12300000-3333-4000-8000-0000000000e2','12300000-2222-4000-8000-0000000000f1',500,'g');

create function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',json_build_object('sub',uid,'role','authenticated')::text,true);
end $$;

-- Prima della 123 si poteva ricevere un acconto senza conoscere il prezzo.
insert into public.customer_orders(id,organization_id,customer_name,pickup_date,deposit_paid)
  values ('12300000-4444-4000-8000-0000000000ab','12300000-1111-4000-8000-00000000000a',
    'Senza totale',current_date+2,10);

insert into public.customer_order_items(customer_order_id,description,quantity,unit_price,sort_order) values
  ('12300000-4444-4000-8000-0000000000ab','Cornetti',2,null,0),
  ('12300000-4444-4000-8000-0000000000ab','Pane',1,3,1);

select pg_temp.act_as('12300000-0000-4000-8000-0000000000a3');
do $$
declare
  cake uuid:='12300000-3333-4000-8000-0000000000e1';
  roll uuid:='12300000-3333-4000-8000-0000000000e2';
  other uuid:='12300000-3333-4000-8000-0000000000e4';
  day date:=(now() at time zone 'Europe/Rome')::date+5;
  photo text:='12300000-1111-4000-8000-00000000000a/12300000-1111-4000-8000-0000000000aa.jpg';
  input jsonb; k uuid:=gen_random_uuid(); bad jsonb; quote_id uuid; r jsonb; plan uuid; line_id uuid; booking uuid;
  deposit jsonb; p record;
begin
  if to_regclass('storage.objects') is not null then
    insert into storage.objects(bucket_id,name) values('customer-quotes',photo);
    begin
      insert into storage.objects(bucket_id,name) values('customer-quotes',replace(photo,'00000a/','00000b/'));
      raise exception 'Fotografia scritta nella cartella altrui';
    exception when insufficient_privilege then null; end;
  else
    photo:=null;
  end if;
  input:=jsonb_build_object('customer_name','Maria Rossi','pickup_date',day,'pickup_time','16:00',
    'notes','Auguri Anna','deposit_requested',40,'photo_path',photo,'items',jsonb_build_array(
       jsonb_build_object('recipe_id',cake,'description','Torta','quantity',1,'unit_price',100,'notes','Fragole'),
       jsonb_build_object('recipe_id',roll,'description','Cornetti','quantity',8,'unit_price',2.50)));
  for bad in select * from (values
    (input||'{"deposit_requested":120.01}'::jsonb),
    (input||'{"deposit_requested":-1}'::jsonb),
    (input||'{"deposit_requested":3.456}'::jsonb),
    (input||'{"pickup_time":"25:00"}'::jsonb),
    (input||'{"pickup_date":"2026-02-30"}'::jsonb),
    (input||'{"items":[]}'::jsonb),
    (input||'{"photo_path":"12300000-1111-4000-8000-00000000000b/12300000-1111-4000-8000-0000000000aa.jpg"}'::jsonb),
    (jsonb_set(input,'{items,0,quantity}','-1')),
    (jsonb_set(input,'{items,0,recipe_id}','""')),
    (jsonb_set(input,'{items,0,unit_price}','1.235')),
    (jsonb_set(input,'{items,0,unit_price}','null')),
    (jsonb_set(input,'{items,1,description}','" "'))
  ) as invalid(payload) loop
    begin
      perform public.save_customer_quote(null,null,bad,gen_random_uuid());
      raise exception 'Preventivo non valido accettato %',bad;
    exception when sqlstate 'P0042' then null; end;
  end loop;
  begin
    perform public.save_customer_quote(null,null,jsonb_set(input,'{items,0,recipe_id}',to_jsonb(other)),k);
    raise exception 'Ricetta di B accettata da A';
  exception when sqlstate 'P0045' then null; end;

  r:=public.save_customer_quote(null,null,input,k);
  quote_id:=(r->>'id')::uuid;
  assert public.save_customer_quote(null,null,input,k)=r||'{"replayed":true}'::jsonb;
  assert (select count(*)=1 from public.customer_quotes);
  assert (select total_amount=120 and deposit_requested=40 and status='draft' and revision=1
    from public.customer_quotes where id=quote_id);
  assert not exists(select from public.customer_orders where customer_name='Maria Rossi');
  assert not exists(select from public.production_plans);
  begin
    perform public.save_customer_quote(null,null,input||'{"customer_name":"Ada"}',k);
    raise exception 'Chiave del preventivo accettata con dati diversi';
  exception when sqlstate 'P0270' then null; end;
  perform public.save_customer_quote(quote_id,1,input||'{"pickup_time":"16:15"}',gen_random_uuid());
  begin
    perform public.save_customer_quote(quote_id,1,input,gen_random_uuid());
    raise exception 'Una modifica vecchia ha sostituito la nuova';
  exception when sqlstate 'P0290' then null; end;
  begin
    perform public.decide_customer_quote(quote_id,1,true,gen_random_uuid());
    raise exception 'Accettata una revisione superata';
  exception when sqlstate 'P0290' then null; end;

  -- Sono già prenotati 6 pezzi e c'è una dose da 10. Gli 8 nuovi richiedono
  -- una sola dose in più. La torta ha 10 porzioni ma la resa è un pezzo.
  perform public.create_customer_order('Già registrato',null,null,day,null,null,null,
    jsonb_build_array(jsonb_build_object('recipe_id',roll,'description','Cornetti','quantity',6)));
  plan:=public.save_production_plan(null,day,'Banco',jsonb_build_array(
    jsonb_build_object('recipe_id',roll,'batch_count',1,'notes','Mattino','sort_order',3)));
  select id into strict line_id from public.production_plan_items where production_plan_id=plan;
  k:=gen_random_uuid();
  r:=public.decide_customer_quote(quote_id,2,true,k);
  booking:=(r->>'order_id')::uuid;
  assert r->>'plan_status'='updated' and (r->>'plan_id')::uuid=plan;
  assert public.decide_customer_quote(quote_id,2,true,k)=r||'{"replayed":true}'::jsonb;
  begin
    perform public.decide_customer_quote(quote_id,2,true,gen_random_uuid());
    raise exception 'Seconda conferma accettata';
  exception when sqlstate 'P0290' then null; end;
  assert (select count(*)=1 from public.customer_orders where customer_name='Maria Rossi');
  assert (select status='confirmed' and pickup_time='16:15'::time and total_amount=120 and deposit_paid=0
    and notes='Auguri Anna' from public.customer_orders where id=booking);
  assert (select count(*)=2 from public.customer_order_items where customer_order_id=booking);
  assert (select unit_price=100 and notes='Fragole' from public.customer_order_items
    where customer_order_id=booking and recipe_id=cake);
  assert not exists(select from public.customer_payments);
  assert (select notes='Banco' from public.production_plans where id=plan);
  assert (select batch_count=2 and sort_order=3 and notes='Mattino' from public.production_plan_items where id=line_id);
  assert (select batch_count=1 from public.production_plan_items where production_plan_id=plan and recipe_id=cake);
  assert public.plan_customer_order(booking,gen_random_uuid())->>'plan_status'='covered';
  assert (select sum(batch_count)=3 from public.production_plan_items where production_plan_id=plan);
  assert not exists(select from public.inventory_movements);
  assert not exists(select from public.finished_goods_movements);
  begin
    update public.customer_orders set deposit_paid=40 where id=booking;
    raise exception 'Acconto scritto a mano in testata';
  exception when sqlstate 'P0051' then null; end;
  begin
    update public.customer_order_items set quantity=4 where customer_order_id=booking;
    raise exception 'Quantità pattuite modificate';
  exception when sqlstate 'P0051' then null; end;
  begin
    update public.customer_order_items set unit_price=0 where customer_order_id=booking;
    raise exception 'Prezzo pattuito modificato';
  exception when sqlstate 'P0051' then null; end;

  -- Il doppio tocco è innocuo. Anche un altro preventivo in un'altra chat
  -- non può usare il saldo visto prima del primo acconto.
  k:=gen_random_uuid();
  deposit:=public.record_customer_payment(booking,'deposit',40,0,k);
  assert (deposit->>'paid')::numeric=40;
  assert public.record_customer_payment(booking,'deposit',40,0,k)=deposit||'{"replayed":true}'::jsonb;
  begin
    perform public.record_customer_payment(booking,'deposit',45,0,k);
    raise exception 'Chiave riutilizzata con importo diverso';
  exception when sqlstate 'P0270' then null; end;
  begin
    perform public.record_customer_payment(booking,'deposit',40,0,gen_random_uuid());
    raise exception 'Saldo superato accettato';
  exception when sqlstate 'P0290' then null; end;
  for p in select * from (values ('deposit',0),('deposit',-1),('deposit',1.001),('deposit',81),
    ('balance',79.99),('balance',80.01),('refund',40.01),('errato',12)) t(kind,amount)
  loop
    begin
      perform public.record_customer_payment(booking,p.kind,p.amount,40,gen_random_uuid());
      raise exception 'Incasso non valido accettato %',p;
    exception when sqlstate 'P0042' then null; end;
  end loop;
  r:=public.record_customer_payment(booking,'balance',80,40,gen_random_uuid());
  assert (r->>'paid')::numeric=120;
  assert (select count(*)=2 and sum(amount)=120 from public.customer_payments where order_id=booking);
  assert (select deposit_paid=0 from public.customer_orders where id=booking);
  assert not exists(select from public.sales);
  perform set_config('test.quote',quote_id::text,true);
  perform set_config('test.booking',booking::text,true);
end $$;
reset role;

select pg_temp.act_as('12300000-0000-4000-8000-0000000000a1');
do $$
declare
  cake uuid:='12300000-3333-4000-8000-0000000000e1';
  unknown_yield uuid:='12300000-3333-4000-8000-0000000000e3';
  legacy uuid:='12300000-4444-4000-8000-0000000000ab';
  day date:=(now() at time zone 'Europe/Rome')::date+7;
  booking uuid; other uuid; q uuid; plan uuid; k uuid:=gen_random_uuid(); r jsonb; input jsonb;
  lines jsonb:=jsonb_build_array(jsonb_build_object('description','Torta','quantity',1,'unit_price',20));
begin
  input:=jsonb_build_object('customer_name','Irene','pickup_date',day,'items',lines);
  q:=(public.save_customer_quote(null,null,input,k)->>'id')::uuid;
  r:=public.decide_customer_quote(q,1,false,gen_random_uuid());
  assert r->>'order_id' is null and r->>'plan_id' is null;
  assert (select status='declined' and order_id is null from public.customer_quotes where id=q);
  assert not exists(select from public.customer_orders where customer_name='Irene');
  begin
    perform public.decide_customer_quote(q,2,true,gen_random_uuid());
    raise exception 'Preventivo rifiutato riaperto';
  exception when sqlstate 'P0290' then null; end;

  begin
    perform public.create_customer_order('Acconto elevato',null,null,day,null,null,21,lines);
    raise exception 'Acconto superiore al totale';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.create_customer_order('Prezzo non indicato',null,null,day,null,null,10,lines#-'{0,unit_price}');
    raise exception 'Acconto senza totale';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.create_customer_order('Prezzo impreciso',null,null,day,null,null,0,
      jsonb_set(lines,'{0,unit_price}','0.005'));
    raise exception 'Importo arrotondato prima della conferma';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.record_customer_payment(legacy,'deposit',1,10,gen_random_uuid());
    raise exception 'Acconto aggiunto senza totale';
  exception when sqlstate 'P0042' then null; end;
  declare
    prices jsonb; bad jsonb; key_prices uuid:=gen_random_uuid(); cancelled uuid;
  begin
    select jsonb_agg(jsonb_build_object('id',id,'quantity',quantity,'description',description,
      'unit_price',coalesce(unit_price,2)) order by sort_order) into prices
    from public.customer_order_items where customer_order_id=legacy;
    for bad in select * from (values
      (prices), -- totale 7, acconto storico 10
      (jsonb_set(prices,'{0,unit_price}','null')),
      (jsonb_set(prices,'{0,unit_price}','10.001')),
      (jsonb_set(prices,'{0,unit_price}','-1')),
      (jsonb_set(prices,'{0,unit_price}','50000000'))
    ) t(lines) loop
      begin
        perform public.complete_customer_prices(legacy,bad,key_prices);
        raise exception 'Prezzi non validi accettati %',bad;
      exception when sqlstate 'P0042' then null; end;
    end loop;
    r:=public.record_customer_payment(legacy,'refund',10,10,gen_random_uuid());
    assert (r->>'paid')::numeric=0;
    for bad in select * from (values
      (prices-1),(prices||prices),
      (jsonb_set(prices,'{0,id}',prices#>'{1,id}')),
      (jsonb_set(prices,'{0,description}','"Altro"')),
      (jsonb_set(prices,'{0,quantity}','3')),
      (jsonb_set(prices,'{1,unit_price}','4'))
    ) t(lines) loop
      begin
        perform public.complete_customer_prices(legacy,bad,key_prices);
        raise exception 'Righe diverse accettate %',bad;
      exception when sqlstate 'P0290' then null; end;
    end loop;
    assert (select unit_price is null from public.customer_order_items where customer_order_id=legacy and sort_order=0);
    r:=public.complete_customer_prices(legacy,prices,key_prices);
    assert r=jsonb_build_object('id',legacy,'replayed',false);
    assert public.complete_customer_prices(legacy,prices,key_prices)=r||'{"replayed":true}'::jsonb;
    assert (select total_amount=7 and deposit_paid=10 and status='pending' from public.customer_orders where id=legacy);
    assert (select unit_price=2 from public.customer_order_items where customer_order_id=legacy and sort_order=0);
    assert (select count(*)=1 from public.customer_payments where order_id=legacy);
    assert not exists(select from public.sales);
    begin
      perform public.complete_customer_prices(legacy,prices-1,key_prices);
      raise exception 'Stessa chiave con prezzi diversi';
    exception when sqlstate 'P0270' then null; end;
    begin
      perform public.complete_customer_prices(legacy,prices,gen_random_uuid());
      raise exception 'Seconda assegnazione dei prezzi';
    exception when sqlstate 'P0290' then null; end;
    begin
      insert into public.customer_order_items(customer_order_id,description,quantity) values(legacy,'Altra voce',1);
      raise exception 'Aggiunta una voce dopo il completamento dei prezzi';
    exception when sqlstate 'P0051' then null; end;
    r:=public.record_customer_payment(legacy,'balance',7,0,gen_random_uuid());
    assert (r->>'paid')::numeric=7;
    cancelled:=public.create_customer_order('Annullata',null,null,day,null,null,null,lines#-'{0,unit_price}');
    update public.customer_orders set status='cancelled' where id=cancelled;
    begin
      perform public.complete_customer_prices(cancelled,prices,gen_random_uuid());
      raise exception 'Completati prezzi di prenotazione annullata';
    exception when sqlstate 'P0290' then null; end;
  end;
  booking:=public.create_customer_order('Irene',null,null,day,null,null,5,lines);
  r:=public.record_customer_payment(booking,'balance',15,5,gen_random_uuid());
  assert (r->>'paid')::numeric=20;
  assert (select deposit_paid=5 from public.customer_orders where id=booking);
  assert (select count(*)=1 and sum(amount)=15 from public.customer_payments where order_id=booking);

  r:=public.plan_customer_order(booking,k);
  assert r->>'plan_status'='manual' and r->>'plan_id' is null;
  begin
    update public.customer_order_items set recipe_id='12300000-3333-4000-8000-0000000000e4'
      where customer_order_id=booking;
    raise exception 'Ricetta esterna collegata';
  exception when sqlstate 'P0045' then null; end;
  update public.customer_order_items set recipe_id=cake where customer_order_id=booking;
  k:=gen_random_uuid();
  r:=public.plan_customer_order(booking,k);
  assert r->>'plan_status'='updated';
  assert public.plan_customer_order(booking,k)=r||'{"replayed":true}'::jsonb;
  plan:=(r->>'plan_id')::uuid;
  assert (select count(*)=1 and sum(batch_count)=1 from public.production_plan_items where production_plan_id=plan);
  other:=public.create_customer_order('Torta e prodotto da verificare',null,null,day,null,null,null,
    jsonb_set(lines,'{0,recipe_id}',to_jsonb(cake))||jsonb_set(lines,'{0,recipe_id}',to_jsonb(unknown_yield)));
  assert public.plan_customer_order(other,gen_random_uuid())->>'plan_status'='partial';
  assert (select count(*)=1 and sum(batch_count)=2 from public.production_plan_items where production_plan_id=plan);
  update public.customer_orders set status='cancelled' where id=booking;
  r:=public.record_customer_payment(booking,'refund',20,20,gen_random_uuid());
  assert (r->>'paid')::numeric=0;
  begin
    perform public.record_customer_payment(booking,'deposit',5,0,gen_random_uuid());
    raise exception 'Incasso dopo annullamento';
  exception when sqlstate 'P0290' then null; end;
  begin
    perform public.plan_customer_order(booking,gen_random_uuid());
    raise exception 'Pianificata una prenotazione annullata';
  exception when sqlstate 'P0290' then null; end;
  -- Una dose è già stata sfornata con 7 cornetti ottenuti su 10 previsti.
  -- Delle due dosi pianificate ne resta una. Per 18 pezzi occorre una dose in più.
  declare
    roll uuid:='12300000-3333-4000-8000-0000000000e2';
    today date:=(now() at time zone 'Europe/Rome')::date;
    planned uuid; existing uuid; pickup uuid;
  begin
    planned:=public.save_production_plan(null,today,'Turno',jsonb_build_array(
      jsonb_build_object('recipe_id',roll,'batch_count',2)));
    perform public.quick_produce(roll,1,today,gen_random_uuid(),7,null);
    select id into strict existing from public.production_plan_items where production_plan_id=planned;
    pickup:=public.create_customer_order('Cornetti',null,null,today,null,null,null,
      jsonb_build_array(jsonb_build_object('recipe_id',roll,'description','Cornetti','quantity',18)));
    assert public.plan_customer_order(pickup,gen_random_uuid())->>'plan_status'='updated';
    assert (select batch_count=3 and posted_batch_count=1 from public.production_plan_items where id=existing);
    assert public.plan_customer_order(pickup,gen_random_uuid())->>'plan_status'='covered';
    assert (select sum(quantity_delta)=7 from public.finished_goods_movements where recipe_id=roll);
  end;
  perform set_config('test.plan',plan::text,true);
end $$;
reset role;

update public.production_plans set status='completed',completed_at=now() where id=current_setting('test.plan')::uuid;
select pg_temp.act_as('12300000-0000-4000-8000-0000000000a1');
do $$
declare
  plan uuid:=current_setting('test.plan')::uuid; q uuid; r jsonb;
begin
  q:=(public.save_customer_quote(null,null,jsonb_build_object(
    'customer_name','Ritiro a piano chiuso','pickup_date',(select plan_date from public.production_plans where id=plan),
    'items','[{"description":"Torta","quantity":6,"unit_price":10,"recipe_id":"12300000-3333-4000-8000-0000000000e1"}]'::jsonb
  ),gen_random_uuid())->>'id')::uuid;
  r:=public.decide_customer_quote(q,1,true,gen_random_uuid());
  assert r->>'plan_status'='manual' and (r->>'plan_id')::uuid=plan;
  assert (select count(*)=1 and sum(batch_count)=2 from public.production_plan_items where production_plan_id=plan);
  assert (select status='confirmed' from public.customer_orders where id=(r->>'order_id')::uuid);
end $$;
reset role;

select pg_temp.act_as('12300000-0000-4000-8000-0000000000a2');
do $$
declare
  booking uuid:=current_setting('test.booking')::uuid;
begin
  assert exists(select from public.customer_quotes where order_id=booking);
  assert (select count(*)=2 from public.customer_payments where order_id=booking);
  if to_regclass('storage.objects') is not null then
    assert not exists(select from storage.objects where bucket_id='customer-quotes');
  end if;
  begin
    perform public.record_customer_payment(booking,'refund',20,120,gen_random_uuid());
    raise exception 'Rimborso da accesso in lettura';
  exception when sqlstate 'P0050' then null; end;
  begin
    perform public.complete_customer_prices(booking,'[]',gen_random_uuid());
    raise exception 'Prezzi da accesso in lettura';
  exception when sqlstate 'P0050' then null; end;
end $$;
reset role;

select pg_temp.act_as('12300000-0000-4000-8000-0000000000b1');
do $$
declare
  booking uuid:=current_setting('test.booking')::uuid;
begin
  assert not exists(select from public.customer_quotes);
  assert not exists(select from public.customer_payments);
  if to_regclass('storage.objects') is not null then
    assert not exists(select from storage.objects where bucket_id='customer-quotes');
  end if;
  begin
    perform public.decide_customer_quote(current_setting('test.quote')::uuid,1,true,gen_random_uuid());
    raise exception 'Accesso a preventivo altrui';
  exception when sqlstate 'P0002' then null; end;
  begin
    perform public.record_customer_payment(booking,'refund',20,120,gen_random_uuid());
    raise exception 'Rimborso su ordine altrui';
  exception when sqlstate 'P0002' then null; end;
  begin
    perform public.plan_customer_order(booking,gen_random_uuid());
    raise exception 'Pianificazione di ordine altrui';
  exception when sqlstate 'P0002' then null; end;
  begin
    perform public.complete_customer_prices(booking,'[]',gen_random_uuid());
    raise exception 'Prezzi di ordine altrui';
  exception when sqlstate 'P0002' then null; end;
end $$;
reset role;

select pg_temp.act_as('12300000-0000-4000-8000-0000000000c1');
do $$ begin
  begin
    perform public.save_customer_quote(null,null,'{}',gen_random_uuid());
    raise exception 'Preventivo aperto da fornitore';
  exception when sqlstate 'P0050' then null; end;
end $$;
reset role;

do $$
declare relation regclass; f regprocedure;
begin
  foreach relation in array array['public.customer_quotes'::regclass,'public.customer_payments'::regclass] loop
    assert (select relrowsecurity from pg_class where oid=relation);
    assert not has_table_privilege('authenticated',relation,'insert,update,delete,truncate');
    assert not has_table_privilege('anon',relation,'select,insert,update,delete,truncate');
  end loop;
  foreach f in array array[
    'public.save_customer_quote(uuid,integer,jsonb,uuid)'::regprocedure,
    'public.decide_customer_quote(uuid,integer,boolean,uuid)'::regprocedure,
    'public.plan_customer_order(uuid,uuid)'::regprocedure,
    'public.complete_customer_prices(uuid,jsonb,uuid)'::regprocedure,
    'public.record_customer_payment(uuid,text,numeric,numeric,uuid)'::regprocedure
  ] loop
    assert not has_function_privilege('anon',f,'execute') and has_function_privilege('authenticated',f,'execute');
  end loop;
  assert not has_function_privilege('authenticated','public.cover_customer_order(uuid,uuid)','execute');
  assert not has_function_privilege('authenticated','public.customer_items_total(uuid,jsonb,boolean)','execute');
end $$;

rollback;
