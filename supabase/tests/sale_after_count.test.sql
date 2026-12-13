-- F03, F04, F12. Il registro del banco e le vendite hanno orologi diversi.
begin;
do $$
declare
  org uuid := gen_random_uuid();
  other_org uuid := gen_random_uuid();
  usr uuid := gen_random_uuid();
  recipe uuid := gen_random_uuid();
  other_recipe uuid := gen_random_uuid();
  day date := (now() at time zone 'Europe/Rome')::date;
  line jsonb;
  payload jsonb;
  unlinked uuid;
  result jsonb;
  sale uuid;
  n int;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    values ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','late@test.local');
  insert into organizations(id,name,slug,account_type) values(org,'Prova','test-late','customer'),(other_org,'Altra','test-late-other','customer');
  insert into org_members(organization_id,user_id,role) values(org,usr,'owner');
  insert into recipes(id,organization_id,name,base_portions,yield_quantity)
    values(recipe,org,'Cornetto',10,10),(other_recipe,other_org,'Altra',10,10);
  insert into finished_goods_movements(organization_id,recipe_id,movement_type,quantity_delta)
    values(org,recipe,'production_output',58);
  insert into pos_events(organization_id,provider,external_receipt_id,external_store_id,event_type,status,raw_payload)
    values(org,'mipos','malformato','s1','sale','failed','{"sold_at":"13/12/2026 08:30"}'),
          (org,'mipos','inesistente','s1','sale','failed','{"sold_at":"2026-02-31T12:00:00Z"}');

  line := jsonb_build_object('quantity',30,'product_name_snapshot','Cornetto','external_product_ref','PLU1','status','unlinked');
  payload := jsonb_build_object('external_sale_id','R200','source','pos:mipos','sold_at',now()-interval '3 hours',
      'status','unlinked','lines',jsonb_build_array(line));
  unlinked := public.ingest_sale_system(org,payload);
  line := line || jsonb_build_object('status','deducted','recipe_id',recipe,'quantity',5);
  payload := payload || jsonb_build_object('external_sale_id','R201','status','processed','lines',jsonb_build_array(line));
  begin
    perform public.ingest_sale_system(org,jsonb_set(payload,'{lines,0,recipe_id}',to_jsonb(other_recipe)));
    raise exception 'Accettata ricetta di altra pasticceria';
  exception when sqlstate 'P0045' then null;
  end;

  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  begin
    perform public.ingest_sale(payload);
    raise exception 'Origine di cassa accettata da sessione';
  exception when sqlstate 'P0272' then null;
  end;
  begin
    perform public.ingest_sale_with_effect(payload,org);
    raise exception 'Un utente non può importare come servizio';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into product_mappings(organization_id,source,external_product_ref,recipe_id) values(org,'pos:mipos','PLU1',other_recipe);
    raise exception 'Accettato collegamento a ricetta altrui';
  exception when sqlstate 'P0045' then null;
  end;
  assert (select pending_events=2 from public.sales_daily(day,day)), 'eventi illeggibili visibili sul giorno di ricezione';
  result := public.close_counter_batch(jsonb_build_array(jsonb_build_object(
    'key',gen_random_uuid(),'recipe_id',recipe,'expected_balance',58,'counted',28,'waste',0)));
  assert result->0->>'status'='recorded',result::text;
  n := public.relink_sale_lines(unlinked,jsonb_build_array(jsonb_build_object(
    'sale_line_id',(select id from sale_lines where sale_id=unlinked),'recipe_id',recipe,'quantity',30)));
  assert n=1;
  assert (select current_quantity=28 from finished_goods_levels where recipe_id=recipe);
  assert (select absorbed_by_count_id is not null from sale_lines where sale_id=unlinked);

  result := public.ingest_sale_with_effect(payload || '{"source":"manual"}'::jsonb);
  assert (result->>'linked')::int=1 and (result->>'absorbed')::int=1,result::text;
  sale := (result->>'id')::uuid;
  assert (select current_quantity=28 from finished_goods_levels where recipe_id=recipe);
  perform public.reverse_sale(sale);
  assert (select current_quantity=28 from finished_goods_levels where recipe_id=recipe), 'storno senza rientro fittizio';

  reset role;
  set local role service_role;
  result := public.ingest_sale_with_effect(payload,org);
  assert (result->>'absorbed')::int=1,result::text;
  assert (select current_quantity=28 from finished_goods_levels where recipe_id=recipe);
  result := public.ingest_sale_with_effect(payload || jsonb_build_object('sold_at',now()+interval '1 minute','external_sale_id','R202'),org);
  assert (result->>'absorbed')::int=0;
  assert (select current_quantity=23 from finished_goods_levels where recipe_id=recipe);
  assert (select count(*)=1 from finished_goods_movements where recipe_id=recipe and movement_type='sale_deduction');
end $$;
rollback;
