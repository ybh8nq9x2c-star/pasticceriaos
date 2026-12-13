-- Correzione del dettaglio a saldo fermo e verifica separata dei prelievi.
begin;
do $$
declare
  org uuid:=gen_random_uuid(); other_org uuid:=gen_random_uuid();
  usr uuid:=gen_random_uuid(); viewer uuid:=gen_random_uuid(); other_usr uuid:=gen_random_uuid();
  ing uuid:=gen_random_uuid(); ric uuid:=gen_random_uuid(); base uuid;
  today date:=(now() at time zone 'Europe/Rome')::date;
  expired uuid; valid_lot uuid; key1 uuid:=gen_random_uuid();
  outcome jsonb; lines jsonb; addition jsonb; report record;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    select '00000000-0000-0000-0000-000000000000',x,'authenticated','authenticated',x||'@test.local'
    from unnest(array[usr,viewer,other_usr]) x;
  insert into organizations(id,name,slug,account_type)
    values(org,'Prova','lot-count-a','customer'),(other_org,'Altra','lot-count-b','customer');
  insert into org_members(organization_id,user_id,role)
    values(org,usr,'owner'),(org,viewer,'viewer'),(other_org,other_usr,'baker');
  insert into ingredient_products(id,organization_id,name,unit) values(ing,org,'Latte','l');
  insert into recipes(id,organization_id,name,base_portions) values(ric,org,'Crema',12);
  insert into recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit) values(ric,ing,4000,'ml');

  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  perform public.record_inventory_movement(ing,'initial_stock',10,'l','Apertura');
  expired:=public.assign_ingredient_batch(ing,null,'R1',today-1,2,'l',null);
  valid_lot:=public.assign_ingredient_batch(ing,null,'R2',today,3,'l',null);
  perform public.quick_produce(ric,1,null,gen_random_uuid());
  select * into strict report from public.v_inventory_lot_review where ingredient_product_id=ing;
  assert report.ledger_quantity=6 and report.lots_quantity=2 and report.expired_quantity=2;
  assert report.missing_count=1 and report.missing_quantity=1 and report.unattributed_quantity=4;
  assert (select quantity_remaining=0 from public.ingredient_batches where id=valid_lot);

  -- Riallineare il saldo non cambia i lotti. Si riconta il lotto rimasto.
  perform public.record_inventory_count(ing,1,'l',6,gen_random_uuid());
  assert (select lots_excess_quantity=1 from public.v_inventory_lot_review where ingredient_product_id=ing);
  lines:=jsonb_build_array(jsonb_build_object('id',expired,'expected',2,'counted',0.6));
  addition:=jsonb_build_object('lot','R3','expiry',today+3,'quantity',0.3);
  begin
    perform public.reconcile_inventory_lots(ing,6,lines,'saldo superato',gen_random_uuid());
    raise exception 'saldo superato accettato';
  exception when sqlstate 'P0271' then null; end;
  begin
    perform public.reconcile_inventory_lots(ing,1,'[]','nessun lotto',gen_random_uuid());
    raise exception 'lotto omesso';
  exception when sqlstate 'P0271' then null; end;
  begin
    perform public.reconcile_inventory_lots(ing,1,jsonb_set(lines,'{0,counted}','1.5'),'troppo',gen_random_uuid());
    raise exception 'oltre saldo';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.reconcile_inventory_lots(ing,1,jsonb_set(lines,'{0,counted}','0.00001'),'arrotondato',gen_random_uuid());
    raise exception 'troppi decimali';
  exception when sqlstate 'P0042' then null; end;
  begin
    perform public.reconcile_inventory_lots(ing,1,lines,'troppo',gen_random_uuid(),jsonb_set(addition,'{quantity}','1'));
    raise exception 'lotto aggiunto oltre saldo';
  exception when sqlstate 'P0042' then null; end;
  assert (select quantity_remaining=2 from public.ingredient_batches where id=expired);
  assert not exists(select from public.inventory_lot_counts);
  outcome:=public.reconcile_inventory_lots(ing,1,lines,'Verifica etichette',key1,addition);
  assert (outcome->>'untracked')::numeric=0.1 and (outcome->>'tracked')::numeric=0.9;
  assert (public.reconcile_inventory_lots(ing,1,lines,'Verifica etichette',key1,addition)->>'replayed')::boolean;
  assert (select count(*)=1 from public.inventory_lot_counts where created_by=usr
    and (counts#>>'{0,before}')::numeric=2 and (counts#>>'{0,after}')::numeric=0.6);
  assert (select count(*)=3 from public.inventory_movements where ingredient_product_id=ing);
  select * into strict report from public.v_inventory_lot_review where ingredient_product_id=ing;
  assert report.ledger_quantity=1 and report.expired_quantity=0.6 and report.unattributed_quantity=0.1;
  assert report.lots_excess_quantity=0 and report.missing_quantity=1 and report.open_lots=2;
  begin
    perform public.reconcile_inventory_lots(ing,1,lines,'Altro',key1,addition);
    raise exception 'riuso chiave';
  exception when sqlstate 'P0270' then null; end;
  begin
    perform public.reconcile_inventory_lots(ing,1,lines,'Lotti cambiati',gen_random_uuid());
    raise exception 'lotti cambiati';
  exception when sqlstate 'P0271' then null; end;
  -- Due volte lo stesso lotto, numero di righe formalmente corretto.
  lines:=jsonb_set(lines,'{0,expected}','0.6');
  begin
    perform public.reconcile_inventory_lots(ing,1,lines||lines,'Duplicato',gen_random_uuid());
    raise exception 'id ripetuto';
  exception when sqlstate 'P0271' then null; end;
  perform public.record_inventory_movement(ing,'purchase_receipt',10,'l','Test base');
  base:=public.configure_preparation(ric,'kg',3,2);
  perform public.make_preparation(ric,1,3,gen_random_uuid(),public.recipe_production_fingerprint(ric)||'|3|2|'||today);
  begin
    perform public.reconcile_inventory_lots(base,3,'[]','Base',gen_random_uuid());
    raise exception 'Rettifica base';
  exception when sqlstate 'P0045' then null; end;
  perform set_config('request.jwt.claims',json_build_object('sub',viewer,'role','authenticated')::text,true);
  assert exists(select from public.v_inventory_lot_review where ingredient_product_id=ing);
  begin
    perform public.reconcile_inventory_lots(ing,7,lines,'Viewer',gen_random_uuid());
    raise exception 'Scrittura del viewer';
  exception when sqlstate 'P0050' then null; end;
  perform set_config('request.jwt.claims',json_build_object('sub',other_usr,'role','authenticated')::text,true);
  assert not exists(select from public.v_inventory_lot_review where ingredient_product_id=ing);
  assert not exists(select from public.inventory_lot_counts where ingredient_product_id=ing);
  begin
    perform public.reconcile_inventory_lots(ing,7,lines,'Altra organizzazione',gen_random_uuid());
    raise exception 'Scrittura altra organizzazione';
  exception when sqlstate 'P0045' then null; end;
end $$;
rollback;
