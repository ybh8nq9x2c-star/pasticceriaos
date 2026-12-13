-- 128. Produzione con versione scelta, quantità effettive e sostituzione.
begin;
do $$
declare
  usr uuid:=gen_random_uuid(); org uuid:=gen_random_uuid(); other_org uuid:=gen_random_uuid();
  ing uuid:=gen_random_uuid(); alt uuid:=gen_random_uuid(); wrong uuid:=gen_random_uuid();
  outsider uuid:=gen_random_uuid(); ric uuid:=gen_random_uuid(); token uuid:=gen_random_uuid();
  day date:=(now() at time zone 'Europe/Rome')::date; pid uuid; original text; fp text;
  early uuid:=gen_random_uuid(); late uuid:=gen_random_uuid(); expired uuid:=gen_random_uuid();
  versions jsonb; u jsonb; row_data jsonb; result jsonb; bad jsonb; stats jsonb;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    values('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','usage@test.local');
  insert into organizations(id,name,slug,account_type) values
    (org,'Consumi','uso-126','customer'),(other_org,'Altro','altro-126','customer');
  insert into org_members(organization_id,user_id,role) values(org,usr,'owner');
  insert into ingredient_products(id,organization_id,name,unit) values
    (ing,org,'Farina','kg'),(alt,org,'Semola','g'),(wrong,org,'Olio','l'),(outsider,other_org,'Riso','g');
  insert into ingredient_batches(organization_id,ingredient_product_id,lot_number,expiry_date,quantity_received,quantity_remaining,unit)
    values(org,alt,'SEM-1',day+5,400,400,'g');
  insert into ingredient_batches(id,organization_id,ingredient_product_id,lot_number,expiry_date,quantity_received,quantity_remaining,unit)
    values(early,org,ing,'F-A',day+1,2,2,'kg'),(late,org,ing,'F-B',day+10,2,2,'kg'),(expired,org,ing,'F-X',day-1,0.2,0.2,'kg');
  insert into recipes(id,organization_id,name,base_portions) values(ric,org,'Pane',20);
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  perform record_inventory_movement(ing,'initial_stock',5,'kg','iniziale');
  perform record_inventory_movement(alt,'initial_stock',400,'g','iniziale');
  begin
    perform quick_produce(ric,1);
    raise exception 'Produzione senza ingredienti';
  exception when sqlstate 'P0042' then null;
  end;
  assert not exists(select from production_plans);
  insert into recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit) values(ric,ing,500,'g');
  pid:=save_production_plan(null,day-1,'Pane',jsonb_build_array(jsonb_build_object('recipe_id',ric,'batch_count',2)));
  original:=recipe_production_fingerprint(ric);
  update recipe_ingredients set quantity=600 where recipe_id=ric;
  fp:=recipe_production_fingerprint(ric);
  perform save_production_plan(pid,day-1,'Nota',jsonb_build_array(jsonb_build_object('recipe_id',ric,'batch_count',2)));
  begin
    perform quick_produce(ric,1,day-1,gen_random_uuid(),null,fp);
    raise exception 'La rapida ha ignorato la versione del piano';
  exception when sqlstate 'P0274' then null;
  end;
  versions:=production_versions(pid);
  assert versions#>>'{0,planned,fingerprint}'=original and versions#>>'{0,current,fingerprint}'=fp and fp<>original;
  begin
    perform complete_production_plan(pid);
    raise exception 'Conferma implicita di una ricetta cambiata';
  exception when sqlstate 'P0274' then null;
  end;
  u:=jsonb_build_object('recipeId',ric,'seen',fp,'selected',original,'batches',2,'lines','[]'::jsonb);
  result:=complete_production_plan_measured(jsonb_build_array(u),pid,gen_random_uuid());
  assert (result#>>'{consumed,0,quantity}')::numeric=1;
  assert (select current_quantity=4 from inventory_levels where ingredient_product_id=ing);
  assert (select version_used->>'fingerprint'=original from production_usage_history where plan_id=pid);

  row_data:=jsonb_build_object('originalId',ing,'productId',ing,'quantity',300,'unit','g');
  u:=u||jsonb_build_object('selected',fp,'batches',1,'lines',jsonb_build_array(row_data));
  result:=quick_produce_measured(u,ric,1,null,token,10,fp);
  assert (quick_produce_measured(u,ric,1,null,token,10,fp)->>'replayed')::boolean;
  assert (result#>>'{consumed,0,quantity}')::numeric=0.3 and (result#>>'{output,0,quantity}')::numeric=10;
  assert (select current_quantity=3.7 from inventory_levels where ingredient_product_id=ing);
  begin
    perform quick_produce_measured(u||'{"lines":[]}',ric,1,null,token,10,fp);
    raise exception 'Riutilizzo di una chiave con un consumo diverso';
  exception when sqlstate 'P0270' then null;
  end;
  for bad in select * from jsonb_array_elements(jsonb_build_array(
    jsonb_build_array(row_data,row_data),jsonb_build_array(row_data||jsonb_build_object('originalId',alt)),
    jsonb_build_array(row_data||jsonb_build_object('productId',outsider)),
    jsonb_build_array(row_data||jsonb_build_object('productId',wrong)),
    jsonb_build_array(row_data||'{"unit":"kg"}'),jsonb_build_array(row_data||'{"quantity":0}'),
    jsonb_build_array(row_data||'{"quantity":0.001}'))) loop
    begin
      perform quick_produce_measured(u||jsonb_build_object('lines',bad),ric,1,null,gen_random_uuid(),10,fp);
      raise exception 'Dichiarazione non valida accettata %',bad;
    exception when sqlstate 'P0042' then null;
    end;
  end loop;
  begin
    perform quick_produce_measured(u,ric,1,null,gen_random_uuid(),1.2345,fp);
    raise exception 'Arrotondamento implicito sul finito';
  exception when sqlstate 'P0042' then null;
  end;
  assert (select count(*)=2 from production_usage_history);
  assert (select current_quantity=50 from finished_goods_levels where recipe_id=ric);

  result:=quick_produce_measured(u||jsonb_build_object('lines',jsonb_build_array(
    row_data||jsonb_build_object('productId',alt,'quantity',350))),ric,1,null,gen_random_uuid(),12,fp);
  assert result#>>'{consumed,0,ingredient_product_id}'=alt::text;
  assert (select current_quantity=3.7 from inventory_levels where ingredient_product_id=ing);
  assert (select current_quantity=50 from inventory_levels where ingredient_product_id=alt);
  assert (select quantity_remaining=50 from ingredient_batches where ingredient_product_id=alt);
  assert exists(select from allergen_lots where evidence#>>'{0,issue}'='variante di produzione da verificare'
    and evidence#>>'{1,id}'=alt::text and expires_on is null);
  stats:=production_usage_period(day,day);
  assert stats @> jsonb_build_array(jsonb_build_object('id',ing,'expected',2.2,'posted',1.3,'actual',0.3,
    'compared',1.2,'entries',3,'declared',2,'absolute_difference',0.9)),stats;
  assert stats @> jsonb_build_array(jsonb_build_object('id',alt,'expected',0,'posted',350,'actual',350)),stats;
  assert production_usage_period(day+1,day+1)='[]'::jsonb;

  perform configure_preparation(ric,'kg',1,2);
  result:=make_preparation_measured(u,ric,1,0.6,gen_random_uuid(),fp||'|1|2|'||day);
  assert (result#>>'{consumed,0,quantity}')::numeric=0.3;
  assert (select current_quantity=3.4 from inventory_levels where ingredient_product_id=ing);
  assert exists(select from production_usage_history where run_id=(result->>'run_id')::uuid and plan_id is null
    and version_used->>'outputUnit'='kg' and (version_used->>'output')::numeric=1);
  assert (select quantity_remaining=0.4 from ingredient_batches where id=early);
  -- Un lotto scelto esplicitamente prevale sul FEFO e la riga resta collegata allo storico.
  result:=quick_produce_measured(u||jsonb_build_object('lines',jsonb_build_array(
    row_data||jsonb_build_object('lotId',late))),ric,1,null,gen_random_uuid(),10,fp);
  assert result#>>'{consumed,0,lots,0,batch_id}'=late::text and (result#>>'{consumed,0,lots,0,selected}')::boolean;
  assert (select quantity_remaining=0.4 from ingredient_batches where id=early);
  assert (select quantity_remaining=1.7 from ingredient_batches where id=late);
  assert exists(select from production_usage_history where usage_lines#>>'{0,lot_number}'='F-B');
  for bad in select * from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('lotId',gen_random_uuid()),jsonb_build_object('lotId',expired),
      jsonb_build_object('lotId',late,'productId',alt),jsonb_build_object('lotId',early,'quantity',500))) loop
    begin
      perform quick_produce_measured(u||jsonb_build_object('lines',jsonb_build_array(row_data||bad)),ric,1,null,gen_random_uuid(),10,fp);
      raise exception 'Lotto non utilizzabile accettato %',bad;
    exception when sqlstate 'P0054' then null;
    end;
  end loop;
  assert (select current_quantity=3.1 from inventory_levels where ingredient_product_id=ing);
  assert (select current_quantity=50 from inventory_levels where ingredient_product_id=alt);
  update recipe_ingredients set quantity=800 where recipe_id=ric;
  assert (select (version_used#>>'{lines,0,quantity}')::numeric=500 from production_usage_history where plan_id=pid);
  -- La dose è indipendente dai pezzi ottenuti. Una ripresa con scala diversa
  -- ma identico valore deve leggere la ricevuta, senza ripetere lo scarico.
  token:=gen_random_uuid();
  result:=quick_produce(ric,3.5,day,token,70,recipe_production_fingerprint(ric));
  assert (result#>>'{consumed,0,quantity}')::numeric=2.8;
  assert (result#>>'{output,0,batches}')::numeric=3.5;
  assert (result#>>'{output,0,quantity}')::numeric=70;
  assert (quick_produce(ric,3.50,day,token,70,null)->>'replayed')::boolean;
  assert (select current_quantity=0.3 from inventory_levels where ingredient_product_id=ing);
  begin
    perform quick_produce(ric,0.00001,day,gen_random_uuid());
    raise exception 'Dose eccessivamente precisa arrotondata';
  exception when sqlstate 'P0042' then null;
  end;
  pid:=save_production_plan(null,day+1,'Domani',jsonb_build_array(jsonb_build_object('recipe_id',ric,'batch_count',0.5)));
  begin
    perform complete_production_plan(pid);
    raise exception 'Completamento anticipato di un piano futuro';
  exception when sqlstate 'P0042' then null;
  end;
  begin
    perform quick_produce(ric,0.5,day+1,gen_random_uuid());
    raise exception 'Scarico anticipato di una dose futura';
  exception when sqlstate 'P0042' then null;
  end;
  assert (select current_quantity=0.3 from inventory_levels where ingredient_product_id=ing);
  begin
    delete from production_usage_history;
    raise exception 'Cancellazione storico permessa';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
