-- Pratica già ricevuta, DDT archiviato. Solo PostgreSQL locale, dati sintetici.
begin;
insert into auth.users(instance_id,id,aud,role,email)
select '00000000-0000-0000-0000-000000000000',('14800000-0000-4000-8000-00000000000'||n)::uuid,
  'authenticated','authenticated','ddt-price-'||n||'@example.test' from generate_series(1,3) n;
insert into organizations(id,name,slug,account_type) values
 ('14800000-1111-4000-8000-000000000001','Test DDT','ddt-prices-a','customer'),
 ('14800000-1111-4000-8000-000000000002','Altro laboratorio','ddt-prices-b','customer');
insert into org_members(organization_id,user_id,role) values
 ('14800000-1111-4000-8000-000000000001','14800000-0000-4000-8000-000000000001','baker'),
 ('14800000-1111-4000-8000-000000000001','14800000-0000-4000-8000-000000000002','viewer'),
 ('14800000-1111-4000-8000-000000000002','14800000-0000-4000-8000-000000000003','owner');
insert into suppliers(id,organization_id,name,email) values
 ('14800000-5555-4000-8000-000000000001','14800000-1111-4000-8000-000000000001','Fornitore test','ddt@example.test');
insert into ingredient_products(id,organization_id,supplier_id,name,unit) values
 ('14800000-2222-4000-8000-000000000001','14800000-1111-4000-8000-000000000001','14800000-5555-4000-8000-000000000001','Farina','g'),
 ('14800000-2222-4000-8000-000000000002','14800000-1111-4000-8000-000000000001','14800000-5555-4000-8000-000000000001','Sale','g'),
 ('14800000-2222-4000-8000-000000000003','14800000-1111-4000-8000-000000000001','14800000-5555-4000-8000-000000000001','Buste','pz');
insert into recipes(id,organization_id,name,base_portions,yield_quantity)
values ('14800000-3333-4000-8000-000000000001','14800000-1111-4000-8000-000000000001','Ricetta test',2,2);
insert into recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
values ('14800000-3333-4000-8000-000000000001','14800000-2222-4000-8000-000000000001',1,'kg');
insert into commercial_documents(id,organization_id,supplier_id,document_type,document_number,document_date,document_status) values
 ('14800000-dddd-4000-8000-000000000001','14800000-1111-4000-8000-000000000001','14800000-5555-4000-8000-000000000001','delivery_note','148',current_date-10,'received'),
 ('14800000-dddd-4000-8000-000000000002','14800000-1111-4000-8000-000000000001','14800000-5555-4000-8000-000000000001','invoice','F148',current_date-5,'matched');
insert into document_line_items(document_id,position,description,quantity,unit,line_total,normalized_price,normalized_unit,source,price_status) values
 ('14800000-dddd-4000-8000-000000000001',1,'FARINA',2000,'g',0.90,0.00045,'g','document_read','document_only'),
 ('14800000-dddd-4000-8000-000000000001',2,'SALE',1000,'g',1.50,0.0015,'g','document_read','document_only'),
 ('14800000-dddd-4000-8000-000000000001',3,'BUSTE PZ.2000',1,'pz',20,20,'pz','document_read','document_only');
insert into document_line_items(id,document_id,ingredient_product_id,description,quantity,unit,unit_price)
values ('14800000-aaaa-4000-8000-000000000001','14800000-dddd-4000-8000-000000000002','14800000-2222-4000-8000-000000000001','FARINA',2,'kg',0.45);

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"14800000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare
  doc uuid := '14800000-dddd-4000-8000-000000000001';
  flour uuid := '14800000-2222-4000-8000-000000000001';
  salt uuid := '14800000-2222-4000-8000-000000000002';
  req uuid := gen_random_uuid();
  label text;
  p jsonb;
  fp text;
  moves bigint;
begin
  if public.ddt_prices(doc)#>>'{rows,0,status}' is distinct from 'unlinked' then raise exception 'Riga non ricevuta'; end if;
  perform public.receive_delivery_note(jsonb_build_object('mode','receive','supplier_id','14800000-5555-4000-8000-000000000001',
    'ddt_number','148','ddt_date',current_date-10,'document_id',doc,'lines',jsonb_build_array(
      jsonb_build_object('key','148·code:far','description','FARINA','link','existing','product_id',flour,'unit','g','seen_posted',0,'quantity',1500,'position',1),
      jsonb_build_object('key','148·code:sal','description','SALE','link','existing','product_id',salt,'unit','g','seen_posted',0,'quantity',1000,'position',2),
      jsonb_build_object('key','148·code:bus','description','BUSTE PZ.2000','link','existing','product_id','14800000-2222-4000-8000-000000000003','unit','pz','seen_posted',0,'quantity',1,'position',3)
    )),null);
  update commercial_documents set document_status='archived' where id=doc;
  select count(*) into moves from inventory_movements;
  if moves<>3 or exists(select from ingredient_price_events) then raise exception 'Carico o prezzi inattesi'; end if;
  -- Vecchio ricevimento di una confezione trattata come un singolo pezzo.
  foreach label in array array['BUSTE PZ.2000','BUSTE 2.000 PZ'] loop
    update document_line_items set description=label where document_id=doc and position=3;
    p := public.ddt_prices(doc);
    if p#>>'{rows,2,status}' is distinct from 'check' or p#>>'{rows,2,checkPack}' is distinct from 'true'
      then raise exception 'Formato non confermato %',p; end if;
  end loop;
  p := public.ddt_prices(doc);
  if p#>>'{rows,0,status}' is distinct from 'apply' then raise exception 'Anteprima %',p; end if;
  perform public.record_ingredient_price(salt,0.004,'g','manual');
  begin
    perform public.ddt_prices(doc,p->>'fingerprint',req);
    raise exception 'Prezzo concorrente ignorato';
  exception when sqlstate 'P0290' then null;
  end;
  if (select unit_price from ingredient_products where id=flour) is not null then raise exception 'Scrittura parziale'; end if;
  update document_line_items set price_status='to_verify' where document_id=doc and position=1;
  if public.ddt_prices(doc)#>>'{rows,0,status}' is distinct from 'check' then raise exception 'Prezzo da controllare'; end if;
  update document_line_items set price_status='document_only' where document_id=doc and position=1;
  p := public.ddt_prices(doc);
  if p#>>'{rows,1,status}' is distinct from 'existing' then raise exception 'Prezzo esistente %',p; end if;
  fp := p->>'fingerprint';
  if public.ddt_prices(doc,fp,req)->>'applied' is distinct from '1' then raise exception 'Esito non valido'; end if;
  if public.ddt_prices(doc,fp,req)->>'replayed' is distinct from 'true' then raise exception 'Ripetizione errata'; end if;
  begin
    perform public.ddt_prices(doc,fp,gen_random_uuid());
    raise exception 'Doppia conferma da altro canale';
  exception when sqlstate 'P0290' then null;
  end;
  if (select count(*) from ingredient_price_events where source='ddt_provisional' and recorded_by=auth.uid())<>1
    or (select unit_price from ingredient_products where id=salt)<>0.004
    or not exists(select from v_recipe_costs_with_source where has_provisional_prices and cost_per_portion=0.225)
    or public.ingredient_price_head_date(flour)<>current_date-10 then raise exception 'Prezzi o costo errati'; end if;
  perform public.record_ingredient_price(flour,0.45,'kg','invoice','14800000-aaaa-4000-8000-000000000001');
  if not exists(select from v_price_heads where id=flour and source='invoice')
    or exists(select from v_recipe_costs_with_source where has_provisional_prices)
    or (select count(*) from inventory_movements)<>moves
    or (select current_quantity from inventory_levels where ingredient_product_id=flour)<>1500
    then raise exception 'Fattura o giacenza errata'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"14800000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$ begin
  perform public.ddt_prices('14800000-dddd-4000-8000-000000000001','a',gen_random_uuid());
  raise exception 'Scrittura da viewer';
exception when sqlstate 'P0050' then null; end $$;
select set_config('request.jwt.claims','{"sub":"14800000-0000-4000-8000-000000000003","role":"authenticated"}',true);
do $$ begin
  perform public.ddt_prices('14800000-dddd-4000-8000-000000000001');
  raise exception 'DDT di altra organizzazione';
exception when sqlstate 'P0002' then null; end $$;
rollback;
