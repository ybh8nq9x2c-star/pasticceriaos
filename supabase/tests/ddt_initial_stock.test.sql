-- 147. DDT storici sintetici. Nessuna comunicazione con il fornitore.
begin;
insert into auth.users(instance_id,id,aud,role,email)
select '00000000-0000-0000-0000-000000000000',('14700000-0000-4000-8000-00000000000'||n)::uuid,
  'authenticated','authenticated','ddt-initial-'||n||'@example.test' from generate_series(1,3) n;
insert into organizations(id,name,slug,account_type) values
 ('14700000-1111-4000-8000-000000000001','Test DDT','ddt-initial-a','customer'),
 ('14700000-1111-4000-8000-000000000002','Altro laboratorio','ddt-initial-b','customer');
insert into org_members(organization_id,user_id,role) values
 ('14700000-1111-4000-8000-000000000001','14700000-0000-4000-8000-000000000001','baker'),
 ('14700000-1111-4000-8000-000000000001','14700000-0000-4000-8000-000000000002','viewer'),
 ('14700000-1111-4000-8000-000000000002','14700000-0000-4000-8000-000000000003','owner');
insert into suppliers(id,organization_id,name,email) values
 ('14700000-5555-4000-8000-000000000001','14700000-1111-4000-8000-000000000001','Fornitore test','ddt147@example.test');
insert into ingredient_products(id,organization_id,supplier_id,name,unit) values
 ('14700000-2222-4000-8000-000000000001','14700000-1111-4000-8000-000000000001','14700000-5555-4000-8000-000000000001','Farina','g'),
 ('14700000-2222-4000-8000-000000000002','14700000-1111-4000-8000-000000000001','14700000-5555-4000-8000-000000000001','Sale','g'),
 ('14700000-2222-4000-8000-000000000003','14700000-1111-4000-8000-000000000001','14700000-5555-4000-8000-000000000001','Zucchero','g'),
 ('14700000-2222-4000-8000-000000000004','14700000-1111-4000-8000-000000000002',null,'Altro ingrediente','g');
insert into commercial_documents(id,organization_id,supplier_id,document_type,document_number,document_date,reading_coverage)
select ('14700000-dddd-4000-8000-00000000000'||n)::uuid,'14700000-1111-4000-8000-000000000001',
 '14700000-5555-4000-8000-000000000001','delivery_note','147-'||n,current_date-10,'complete' from generate_series(1,5) n;
insert into document_line_items(document_id,position,description,doc_quantity,doc_unit,quantity,unit,line_total,normalized_price,normalized_unit,source,price_status) values
 ('14700000-dddd-4000-8000-000000000001',1,'Farina',2,'KG',2000,'g',0.90,0.00045,'g','document_read','document_only'),
 ('14700000-dddd-4000-8000-000000000001',2,'Sale',500,'g',500,'g',1.50,0.003,'g','document_read','document_only'),
 ('14700000-dddd-4000-8000-000000000001',3,'Pirottini pz.2000',1,'PZ',2000,'pz',10,0.005,'pz','document_read','document_only');
insert into document_line_items(document_id,position,description,doc_quantity,doc_unit,quantity,unit,source)
select id,1,'Zucchero',1000,'G',1000,'g','document_read' from commercial_documents
 where organization_id='14700000-1111-4000-8000-000000000001' and document_number<>'147-1';

create function pg_temp.command_for(n int) returns jsonb language sql as $$
  select jsonb_build_object('mode','receive','initial_stock',true,'supplier_id','14700000-5555-4000-8000-000000000001',
    'ddt_date',current_date-10,'document_id','14700000-dddd-4000-8000-00000000000'||n,'ddt_number','147-'||n,
    'lines',jsonb_build_array(jsonb_build_object('key','riga1','description','Zucchero','link','existing',
      'product_id','14700000-2222-4000-8000-000000000003','unit','kg','quantity',0,'position',1,'doc_unit','G','doc_quantity',1000)));
$$;
create function pg_temp.refuse(cmd jsonb, expected text, why text, request_key uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    perform public.receive_delivery_note(cmd,request_key);
  exception when others then
    if sqlstate=expected then return; end if;
    raise exception '% (atteso %, ottenuto % con messaggio %)',why,expected,sqlstate,sqlerrm;
  end;
  raise exception 'Il database ha accettato il caso «%»',why;
end $$;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"14700000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select pg_temp.refuse(pg_temp.command_for(2),'P0050','sola lettura');
select set_config('request.jwt.claims','{"sub":"14700000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select pg_temp.refuse(pg_temp.command_for(2),'P0044','DDT di altra organizzazione');
select set_config('request.jwt.claims','{"sub":"14700000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare
  cmd jsonb := pg_temp.command_for(1) || jsonb_build_object('lines',jsonb_build_array(
    jsonb_build_object('key','riga1','description','Farina','link','existing','product_id','14700000-2222-4000-8000-000000000001',
      'unit','kg','quantity',0.7501,'position',1,'doc_quantity',2,'doc_unit','KG','expiry',current_date+10,'lot','L147'),
    jsonb_build_object('key','riga2','description','Sale','link','existing','product_id','14700000-2222-4000-8000-000000000002',
      'unit','g','quantity',0,'position',2,'doc_quantity',500,'doc_unit','g','expiry',current_date+10,'lot','ZERO'),
    jsonb_build_object('key','riga3','description','Pirottini pz.2000','link','new','new_name','Pirottini','new_unit','pz',
      'unit','pz','quantity',345,'position',3,'doc_quantity',1,'doc_unit','PZ','pack',jsonb_build_object('size',2000,'basis','stated'))));
  req uuid := gen_random_uuid();
  rid uuid;
  answer jsonb;
  draft jsonb;
begin
  if has_function_privilege('authenticated','public.prepare_initial_stock_ddt(uuid,jsonb)','execute')
     or has_function_privilege('anon','public.receive_delivery_note(jsonb,uuid)','execute') then
    raise exception 'Permessi di esecuzione inattesi';
  end if;
  perform pg_temp.refuse(cmd,'P0042','chiave assente',null);
  perform pg_temp.refuse(cmd||'{"initial_stock":"true"}','P0042','modalità ambigua');
  perform pg_temp.refuse(cmd||'{"incomplete":true}','P0042','lettura parziale');
  perform pg_temp.refuse(cmd||'{"order_id":"14700000-2222-4000-8000-000000000001"}','P0042','ordine');
  update commercial_documents set delivery_date=(now() at time zone 'Europe/Rome')::date
    where id=(cmd->>'document_id')::uuid;
  perform pg_temp.refuse(cmd,'P0290','la data di consegna prevale sulla data del DDT');
  update commercial_documents set delivery_date=null where id=(cmd->>'document_id')::uuid;
  perform pg_temp.refuse(cmd#-'{lines,1}','P0290','riga tralasciata');
  perform pg_temp.refuse(cmd#-'{lines,1,quantity}','P0042','zero implicito');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,0,quantity}','-1'),'P0042','residuo negativo');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,0,lots}','[{"quantity":0.5},{"quantity":0.2501}]'),'P0042','più lotti');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,0,pack}','{"size":2000,"basis":"stated"}'),'P0042','confezione al posto dei kg');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,0,doc_quantity}','4'),'P0290','quantità stampata alterata');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,2,quantity}','2001'),'P0042','oltre la confezione');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,2,quantity}','3.2'),'P0042','pezzi frazionari');
  perform pg_temp.refuse(jsonb_set(pg_temp.command_for(2),'{lines,0,quantity}','1.0001'),'P0042','oltre i 1000 g convertiti in kg');
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,0,product_id}','"14700000-2222-4000-8000-000000000004"'),'P0290','ingrediente di altra organizzazione');
  if exists(select from purchase_receipts) or exists(select from inventory_movements)
     or exists(select from ingredient_products where name='Pirottini') then raise exception 'Effetti dopo il rifiuto'; end if;

  -- Bozza esistente. Una seconda lettura dello stesso DDT passa per gli hash della pratica.
  draft := public.receive_delivery_note((cmd-'initial_stock')||'{"draft":true}',gen_random_uuid());
  rid := (draft->>'receipt_id')::uuid;
  begin
    update purchase_receipts set initial_stock=true where id=rid;
    raise exception 'Scrittura diretta del tipo di ricevimento';
  exception when sqlstate 'P0051' then null;
  end;
  select cmd || jsonb_build_object('receipt_id',rid,'lines',jsonb_agg(x||
      jsonb_build_object('line_id',l.id,'seen_state',public.receipt_line_state(l.id)) order by l.document_position))
    into cmd from jsonb_array_elements(cmd->'lines') x join purchase_receipt_lines l
      on l.receipt_id=rid and l.document_key=x->>'key';
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,1,seen_state}','"vecchio"'),'P0290','bozza cambiata');
  update document_line_items set receipt_line_id=(select id from purchase_receipt_lines where receipt_id=rid and document_position=1)
    where document_id='14700000-dddd-4000-8000-000000000005';
  perform pg_temp.refuse(cmd,'P0290','altra pratica sullo stesso ricevimento');
  update document_line_items set receipt_line_id=null where document_id='14700000-dddd-4000-8000-000000000005';

  answer := public.receive_delivery_note(cmd,req);
  if answer->>'status' is distinct from 'completed' or answer->>'initial_stock' is distinct from 'true'
     or jsonb_array_length(answer->'posted')<>2 or jsonb_array_length(answer->'open')<>0
     or not exists(select from purchase_receipts where id=rid and initial_stock and status='completed' and completed_at is not null)
     or (select count(*) from purchase_receipt_lines where receipt_id=rid and line_status='received'
         and qty_received=qty_posted and received_basis='stated' and open_reason is null)<>3
     or not exists(select from purchase_receipt_lines where receipt_id=rid and qty_posted=0 and qty_documented=500) then
    raise exception 'Esito del conteggio errato (%)',answer;
  end if;
  if public.receive_delivery_note(cmd,req)->>'replayed' is distinct from 'true' then raise exception 'Reinvio senza ricevuta'; end if;
  perform pg_temp.refuse(jsonb_set(cmd,'{lines,0,quantity}','1'),'P0270','stessa chiave con residuo cambiato',req);
  perform pg_temp.refuse(cmd,'P0040','seconda conferma');
  perform pg_temp.refuse(cmd-'initial_stock','P0040','arrivo ordinario sulla pratica chiusa');
  begin
    update purchase_receipt_lines set qty_received=1 where receipt_id=rid and qty_posted=0;
    raise exception 'Riapertura della riga a zero';
  exception when sqlstate 'P0051' then null;
  end;
  if (select count(*) from inventory_movements)<>2 or
     (select count(*) from inventory_movements where movement_type='initial_stock' and reference_type='purchase_receipt'
       and reference_id=rid and receipt_line_id is not null and qty_before=0 and qty_after=quantity_delta)<>2
     or not exists(select from inventory_levels where current_quantity=750.1 and unit='g')
     or not exists(select from inventory_levels where current_quantity=345 and unit='pz')
     or (select count(*) from ingredient_batches)<>1
     or not exists(select from ingredient_batches where lot_number='L147' and quantity_remaining=750.1)
     or not exists(select from document_line_items where document_id=(cmd->>'document_id')::uuid and position=3
         and doc_quantity=1 and quantity=2000 and normalized_price=0.005 and receipt_line_id is not null)
     or exists(select from ingredient_price_events) then raise exception 'Movimenti, prezzi o lotti errati'; end if;

  -- Nessun movimento, neppure un lotto fittizio. Anche il secondo DDT per lo
  -- stesso prodotto trova il conteggio a zero. Il prossimo arrivo resta ammesso.
  cmd := pg_temp.command_for(2);
  req := gen_random_uuid();
  answer := public.receive_delivery_note(cmd,req);
  if answer->>'status' is distinct from 'completed' or answer->'posted' is distinct from '[]'::jsonb
      or (select count(*) from inventory_movements)<>2
      or public.receive_delivery_note(cmd,req)->>'replayed' is distinct from 'true' then
    raise exception 'Righe tutte a zero (%)',answer;
  end if;
  perform pg_temp.refuse(pg_temp.command_for(3),'P0290','prodotto già contato a zero');
  perform pg_temp.refuse(jsonb_set(pg_temp.command_for(4),'{lines,0,product_id}','"14700000-2222-4000-8000-000000000001"'),
    'P0290','movimento preesistente anche per residuo zero');
  cmd := jsonb_set(pg_temp.command_for(3)-'initial_stock','{lines,0,quantity}','0.4');
  answer := public.receive_delivery_note(cmd,gen_random_uuid());
  if not exists(select from inventory_movements where movement_type='purchase_receipt' and quantity_delta=400)
     or (select count(*) from purchase_receipts)<>3 then raise exception 'Arrivo successivo'; end if;
end $$;
rollback;
