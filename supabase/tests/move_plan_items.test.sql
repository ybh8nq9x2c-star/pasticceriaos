-- Il guasto è provocato dopo la scrittura della destinazione.
begin;
create function pg_temp.block_source_delete() returns trigger language plpgsql as $$
begin
  if current_setting('test.block_move',true)='yes' then raise exception 'guasto' using errcode='P9991'; end if;
  return old;
end $$;
create trigger test_block_move before delete on public.production_plan_items for each row execute function pg_temp.block_source_delete();
do $$
declare
  org uuid := gen_random_uuid();
  usr uuid := gen_random_uuid();
  recipe uuid := gen_random_uuid();
  k uuid := gen_random_uuid();
  src uuid;
  dst uuid;
  dest uuid;
  day date := (now() at time zone 'Europe/Rome')::date;
  rows jsonb;
  command jsonb;
begin
  insert into auth.users(instance_id,id,aud,role,email)
    values ('00000000-0000-0000-0000-000000000000',usr,'authenticated','authenticated','move@test.local');
  insert into organizations(id,name,slug,account_type) values(org,'Prova','test-move','customer');
  insert into org_members(organization_id,user_id,role) values(org,usr,'owner');
  insert into recipes(id,organization_id,name,base_portions,yield_quantity) values(recipe,org,'Torta',10,10);
  perform set_config('request.jwt.claims',json_build_object('sub',usr,'role','authenticated')::text,true);
  set local role authenticated;
  rows := jsonb_build_array(jsonb_build_object('recipe_id',recipe,'batch_count',1));
  src := public.save_production_plan(null,day,'origine',rows);
  dst := public.save_production_plan(null,day+1,'destinazione',rows);
  command := jsonb_build_object('from',day,'to',day+1,'recipes',jsonb_build_array(recipe),
    'source',jsonb_build_object('id',src,'items',jsonb_build_object(recipe::text,jsonb_build_array(1,0))),
    'target',jsonb_build_object('id',dst,'items',jsonb_build_object(recipe::text,jsonb_build_array(1,0))));
  perform set_config('test.block_move','yes',true);
  begin
    perform public.move_plan_items(command,k);
    raise exception 'guasto ignorato';
  exception when sqlstate 'P9991' then null;
  end;
  assert (select batch_count=1 from production_plan_items where production_plan_id=dst);
  assert (select batch_count=1 from production_plan_items where production_plan_id=src);
  perform set_config('test.block_move','no',true);
  begin
    perform public.move_plan_items(jsonb_set(command,'{target,items}','{}'),k);
    raise exception 'accettato riepilogo superato';
  exception when sqlstate 'P0053' then null;
  end;
  dest := public.move_plan_items(command,k);
  assert dest=dst;
  assert public.move_plan_items(command,k)=dst;
  assert (select status='cancelled' from production_plans where id=src);
  assert (select batch_count=2 from production_plan_items where production_plan_id=dst);
  assert not exists(select from production_plan_items where production_plan_id=src);
  assert not exists(select from finished_goods_movements where organization_id=org);
  begin
    perform public.move_plan_items(jsonb_set(command,'{to}',to_jsonb(day+2)),k);
    raise exception 'chiave riciclata';
  exception when sqlstate 'P0270' then null;
  end;
end $$;
rollback;
