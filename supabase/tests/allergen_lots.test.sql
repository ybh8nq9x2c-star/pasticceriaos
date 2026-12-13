-- 122. Le dichiarazioni correnti servono per l'anteprima. Per il banco conta il lotto usato.
begin;

insert into auth.users(instance_id,id,aud,role,email)
select '00000000-0000-0000-0000-000000000000',u.id::uuid,'authenticated','authenticated',u.email from (values
  ('12200000-0000-4000-8000-0000000000a1','allergeni-owner@test.local'),
  ('12200000-0000-4000-8000-0000000000a2','allergeni-viewer@test.local'),
  ('12200000-0000-4000-8000-0000000000a3','allergeni-baker@test.local'),
  ('12200000-0000-4000-8000-0000000000b1','allergeni-other@test.local')
) u(id,email);
insert into public.organizations(id,name,slug,account_type) values
  ('12200000-1111-4000-8000-00000000000a','Laboratorio A','test-allergeni-a','customer'),
  ('12200000-1111-4000-8000-00000000000b','Laboratorio B','test-allergeni-b','customer');
insert into public.org_members(organization_id,user_id,role) values
  ('12200000-1111-4000-8000-00000000000a','12200000-0000-4000-8000-0000000000a1','owner'),
  ('12200000-1111-4000-8000-00000000000a','12200000-0000-4000-8000-0000000000a2','viewer'),
  ('12200000-1111-4000-8000-00000000000a','12200000-0000-4000-8000-0000000000a3','baker'),
  ('12200000-1111-4000-8000-00000000000b','12200000-0000-4000-8000-0000000000b1','owner');
insert into public.ingredient_products(id,organization_id,name,unit) values
  ('12200000-2222-4000-8000-0000000000f1','12200000-1111-4000-8000-00000000000a','Latte','l');
insert into public.recipes(id,organization_id,name,base_portions,yield_quantity) values
  ('12200000-3333-4000-8000-0000000000e1','12200000-1111-4000-8000-00000000000a','Crema',10,10),
  ('12200000-3333-4000-8000-0000000000e2','12200000-1111-4000-8000-00000000000a','Cornetto',100,100);
insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit) values
  ('12200000-3333-4000-8000-0000000000e1','12200000-2222-4000-8000-0000000000f1',8,'l');

create function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',json_build_object('sub',uid,'role','authenticated')::text,true);
end $$;

select pg_temp.act_as('12200000-0000-4000-8000-0000000000a1');
select public.record_inventory_movement('12200000-2222-4000-8000-0000000000f1','initial_stock',30,'l','Carico iniziale');

do $$
declare
  milk uuid:='12200000-2222-4000-8000-0000000000f1';
  cream uuid:='12200000-3333-4000-8000-0000000000e1';
  roll uuid:='12200000-3333-4000-8000-0000000000e2';
  product uuid; bad record; today date:=(now() at time zone 'Europe/Rome')::date;
  prior public.allergen_lots; first_run jsonb; first_review text; preview jsonb;
begin
  product:=public.configure_preparation(cream,'kg',10,2);
  perform public.replace_recipe_lines(roll,jsonb_build_array(jsonb_build_object('ingredientProductId',product,'quantity',10,'unit','kg')));
  begin
    perform public.save_allergen_review(product,false,'',true,'{milk}','{}','Crema','Scheda');
    raise exception 'Una scheda del fornitore ha sostituito la composizione della base';
  exception when sqlstate 'P0045' then null; end;

  for bad in select * from (values
    (false,'{milk}'::text[],'{}'::text[],'Latte','Scheda'),
    (null,'{milk}','{}','Latte','Scheda'),
    (true,'{sconosciuto}','{}','Latte','Scheda'),
    (true,'{milk,milk}','{}','Latte','Scheda'),
    (true,'{{milk},{egg}}','{soy}','Latte','Scheda'),
    (true,'{milk}','{milk}','Latte','Scheda'),
    (true,'{}','{egg,egg}','Latte','Scheda'),
    (true,'{NULL}','{}','Latte','Scheda'),
    (true,'{milk}',null,'Latte','Scheda'),
    (true,'{milk}','{}',E'\n','Scheda'),
    (true,'{milk}','{}','Latte','  ')
  ) t(confirmed,codes,traces,composition,source) loop
    begin
      perform public.save_allergen_review(milk,false,'',bad.confirmed,bad.codes,bad.traces,bad.composition,bad.source);
      raise exception 'Dichiarazione non valida accettata %',bad;
    exception when sqlstate 'P0042' then null; end;
  end loop;
  for bad in select * from (values
    ('{}'::text[],-1),('{}',null),('{}',3651),('{milk}',2)
  ) t(codes,days) loop
    begin
      perform public.save_allergen_review(cream,true,'',true,bad.codes,'{}',null,null,bad.days);
      raise exception 'Verifica della ricetta non valida accettata %',bad;
    exception when sqlstate 'P0042' then null; end;
  end loop;
  if exists(select from public.allergen_reviews) then raise exception 'Schede non confermate salvate'; end if;

  -- Un lotto da 20 kg prima delle verifiche. Dieci chili oggi, gli altri dieci dopo la verifica.
  first_run:=public.make_preparation(cream,2,20,gen_random_uuid(),public.recipe_production_fingerprint(cream)||'|10|2|'||today);
  perform public.quick_produce(roll,1,null,gen_random_uuid());
  select * into strict prior from public.allergen_lots where kind='finished';
  if prior.expires_on is not null or prior.evidence#>>'{0,issue}' is null
    or not exists(select from jsonb_array_elements(prior.evidence) e where e->>'kind'='ingredient' and e ? 'issue')
    then raise exception 'Lotto senza verifiche presentato come completo %',prior; end if;

  first_review:=public.read_allergen_review(milk,false)->>'revision';
  update public.ingredient_products set sku='LATTE-01' where id=milk;
  begin
    perform public.save_allergen_review(milk,false,first_review,true,'{milk}','{}','Latte','Scheda non più valida');
    raise exception 'Prima verifica accettata dopo il cambio articolo';
  exception when sqlstate 'P0274' then null; end;
  perform public.save_allergen_review(milk,false,public.read_allergen_review(milk,false)->>'revision',true,'{milk}','{}','Latte','Scheda iniziale');
  perform public.save_allergen_review(cream,true,public.read_allergen_review(cream,true)->>'revision',true,'{}','{}',null,null,2);
  perform public.save_allergen_review(roll,true,public.read_allergen_review(roll,true)->>'revision',true,'{}','{egg}',null,null,1);
  first_review:=public.read_allergen_review(milk,false)->>'revision';
  update public.ingredient_products set sku='LATTE-02' where id=milk;
  if public.read_allergen_review(milk,false)->>'stale' is distinct from 'true'
    or not exists(select from jsonb_array_elements(public.recipe_allergen_preview(roll)) e
      where e->>'id'=milk::text and e ? 'issue')
    then raise exception 'Cambio codice articolo ignorato'; end if;
  begin
    perform public.save_allergen_review(milk,false,first_review,true,'{milk}','{}','Latte','Scheda vecchia');
    raise exception 'Il modulo aperto prima del cambio articolo è stato accettato';
  exception when sqlstate 'P0274' then null; end;
  perform public.save_allergen_review(milk,false,public.read_allergen_review(milk,false)->>'revision',
    true,'{milk}','{hazelnut}','Latte intero','Scheda A');

  first_review:=public.read_allergen_review(cream,true)->>'revision';
  perform public.replace_recipe_lines(cream,jsonb_build_array(jsonb_build_object('ingredientProductId',milk,'quantity',7,'unit','l')));
  if public.read_allergen_review(cream,true)->>'stale' is distinct from 'true'
    or not exists(select from jsonb_array_elements(public.recipe_allergen_preview(roll)) e
      where e->>'id'=cream::text and e ? 'issue')
    then raise exception 'Modifica della dose di latte ignorata'; end if;
  begin
    perform public.save_allergen_review(cream,true,first_review,true,'{}','{}',null,null,2);
    raise exception 'Conferma accettata con le vecchie dosi';
  exception when sqlstate 'P0274' then null; end;
  perform public.save_allergen_review(cream,true,public.read_allergen_review(cream,true)->>'revision',
    true,'{}','{sesame}',null,null,2);

  preview:=public.recipe_allergen_preview(roll);
  if exists(select from jsonb_array_elements(preview) e where e ? 'issue')
    or not (preview @> '[{"kind":"ingredient","contains":["milk"],"traces":["hazelnut"]},{"kind":"recipe","traces":["sesame"]}]')
    then raise exception 'Anteprima incompleta dopo la verifica %',preview; end if;
  perform public.quick_produce(roll,1,null,gen_random_uuid());
  if not exists(select from public.allergen_lots where id=prior.id and evidence=prior.evidence and expires_on is null)
    or not exists(select from public.allergen_lots l where l.kind='finished' and l.id<>prior.id
      and l.expires_on=today+1 and l.evidence @> jsonb_build_array(jsonb_build_object('lot',first_run->>'lot_number'))
      and exists(select from jsonb_array_elements(l.evidence) e where e->>'kind'='ingredient' and e ? 'issue'))
    then raise exception 'La scheda di oggi ha completato retroattivamente un lotto senza dati'; end if;
end $$;

-- In laboratorio cambiano le tracce dichiarate per il latte. La prima crema scade prima.
select pg_temp.act_as('12200000-0000-4000-8000-0000000000a3');
do $$
declare
  milk uuid:='12200000-2222-4000-8000-0000000000f1';
  cream uuid:='12200000-3333-4000-8000-0000000000e1';
  roll uuid:='12200000-3333-4000-8000-0000000000e2';
  today date:=(now() at time zone 'Europe/Rome')::date;
  fp text:=public.recipe_production_fingerprint(cream)||'|10|2|'||today;
  key_a uuid:=gen_random_uuid(); revision_a text; a jsonb; b jsonb; replay jsonb; preview jsonb;
  sample record; token uuid; result jsonb; saved public.allergen_lots; finished public.allergen_lots;
begin
  a:=public.make_preparation(cream,1,10,key_a,fp);
  revision_a:=public.read_allergen_review(milk,false)->>'revision';
  perform public.save_allergen_review(milk,false,revision_a,true,'{milk}','{almond}','Latte intero','Scheda B');
  begin
    perform public.save_allergen_review(milk,false,revision_a,true,'{milk}','{soy}','Latte intero','Modifica concorrente');
    raise exception 'Revisione già sostituita accettata';
  exception when sqlstate 'P0274' then null; end;
  preview:=public.recipe_allergen_preview(roll);
  if not (preview @> '[{"kind":"ingredient","source":"Scheda B","traces":["almond"]}]')
    or preview @> '[{"traces":["hazelnut"]}]' then raise exception 'Anteprima non aggiornata %',preview; end if;
  replay:=public.make_preparation(cream,1,10,key_a,fp);
  if replay is distinct from (a||'{"replayed":true}'::jsonb) then raise exception 'Carico ripetuto diverso dal primo'; end if;
  perform public.configure_preparation(cream,'kg',10,3);
  b:=public.make_preparation(cream,1,10,gen_random_uuid(),public.recipe_production_fingerprint(cream)||'|10|3|'||today);

  for sample in select * from (values (a,'Scheda A','hazelnut',2),(b,'Scheda B','almond',3)) t(run,source,trace,days) loop
    select * into strict saved from public.allergen_lots where kind='base' and run_id=(sample.run->>'run_id')::uuid;
    if saved.lot_code<>sample.run->>'lot_number' or saved.expires_on is distinct from today+sample.days
      or not exists(select from jsonb_array_elements(saved.evidence) e where e->>'kind'='ingredient'
        and e->>'source'=sample.source and e->'contains'='["milk"]'::jsonb and e->'traces'=jsonb_build_array(sample.trace))
      then raise exception 'Scheda della crema errata %',saved; end if;
    token:=gen_random_uuid();
    result:=public.quick_produce(roll,1,null,token);
    replay:=public.quick_produce(roll,1,null,token);
    if replay is distinct from (result||'{"replayed":true}'::jsonb)
      or result#>>'{consumed,0,lots,0,lot_number}' is distinct from saved.lot_code
      then raise exception 'Ripetizione della produzione o consumo del lotto errato %',result; end if;
    select l.* into strict finished from public.allergen_lots l
      join public.finished_goods_movements m on m.id=l.finished_movement_id
      where l.kind='finished' and l.recipe_id=roll and m.recipe_id=roll and m.quantity_delta=100
        and l.evidence @> jsonb_build_array(jsonb_build_object('kind','lot','lot',saved.lot_code));
    if finished.expires_on is distinct from today+1 or not (finished.evidence @> saved.evidence)
      or not (finished.evidence @> '[{"kind":"recipe","traces":["egg"]},{"kind":"recipe","traces":["sesame"]}]')
      or exists(select from jsonb_array_elements(finished.evidence) e where e ? 'issue')
      or (select count(*) from jsonb_array_elements(finished.evidence) e where e->>'kind'='ingredient')<>1
      then raise exception 'Il cornetto non riporta la scheda del lotto di crema usato %',finished; end if;
  end loop;
  if (select count(*) from public.allergen_lots)<>7
    or (select count(*) from public.preparation_runs)<>3
    or (select current_quantity from public.finished_goods_levels where recipe_id=roll) is distinct from 400
    then raise exception 'Il reinvio ha duplicato la produzione o i lotti'; end if;
end $$;

select pg_temp.act_as('12200000-0000-4000-8000-0000000000a2');
do $$
declare milk uuid:='12200000-2222-4000-8000-0000000000f1';
begin
  if (select count(*) from public.allergen_reviews)<>3 or (select count(*) from public.allergen_lots)<>7
    or public.read_allergen_review(milk,false)->>'source' is distinct from 'Scheda B'
    then raise exception 'Schede non leggibili dal personale in sola lettura'; end if;
  begin
    perform public.save_allergen_review(milk,false,public.read_allergen_review(milk,false)->>'revision',
      true,'{milk}','{}','Latte','Scheda modificata');
    raise exception 'Modifica consentita al personale in sola lettura';
  exception when sqlstate 'P0050' then null; end;
  if has_table_privilege('authenticated','public.allergen_reviews','INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','public.allergen_lots','INSERT,UPDATE,DELETE')
    or has_function_privilege('authenticated','public.allergen_evidence(uuid,uuid,jsonb,uuid[],uuid[])','EXECUTE')
    then raise exception 'Scrittura diretta o funzione interna esposta'; end if;
end $$;

select pg_temp.act_as('12200000-0000-4000-8000-0000000000b1');
do $$
declare
  milk uuid:='12200000-2222-4000-8000-0000000000f1';
  roll uuid:='12200000-3333-4000-8000-0000000000e2';
begin
  if exists(select from public.allergen_reviews) or exists(select from public.allergen_lots)
    or public.read_allergen_review(milk,false) is not null or public.read_allergen_review(roll,true) is not null
    then raise exception 'Dati visibili da un’altra pasticceria'; end if;
  begin
    perform public.recipe_allergen_preview(roll);
    raise exception 'Anteprima di un’altra pasticceria accessibile';
  exception when sqlstate 'P0045' then null; end;
  begin
    perform public.save_allergen_review(milk,false,'',true,'{milk}','{}','Latte','Altra pasticceria');
    raise exception 'Modifica su materia prima di un’altra pasticceria';
  exception when sqlstate 'P0045' then null; end;
end $$;

rollback;
