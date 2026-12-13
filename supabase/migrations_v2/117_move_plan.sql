-- F20. Lo spostamento fra due bozze è un comando solo. Lo stato confrontato
-- include le righe perché una rapida può modificare i conteggi senza toccare la testata.
begin;
create function public.move_plan_items(p_command jsonb,p_request_key uuid)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  src date := (p_command->>'from')::date;
  dst date := (p_command->>'to')::date;
  source_plan public.production_plans%rowtype;
  target_plan public.production_plans%rowtype;
  moving uuid[];
  fingerprint text := md5(jsonb_build_array(auth.uid(),p_command)::text);
  previous jsonb;
  checked public.production_plans%rowtype;
  expected jsonb;
  actual jsonb;
  pos integer;
begin
  perform public.assert_org_writer('move_plan_items');
  if p_request_key is null or src is null or dst is null or src=dst then
    raise exception 'Controlla i giorni dello spostamento.' using errcode='P0042';
  end if;
  previous := public.command_replay(org,p_request_key,'production.move',fingerprint);
  if previous is not null then return (previous->>'id')::uuid; end if;
  if dst < (now() at time zone 'Europe/Rome')::date then
    raise exception 'Non puoi spostare il piano nel passato.' using errcode='P0042';
  end if;
  select array_agg(distinct value::uuid) into moving from jsonb_array_elements_text(p_command->'recipes');
  if coalesce(cardinality(moving),0) not between 1 and 40 then
    raise exception 'Scegli le ricette da spostare.' using errcode='P0042';
  end if;
  -- Anche due spostamenti opposti e le rapide prendono i lock nello stesso ordine.
  perform pg_advisory_xact_lock(hashtextextended('plan_day:'||org::text||':'||least(src,dst)::text,0));
  perform pg_advisory_xact_lock(hashtextextended('plan_day:'||org::text||':'||greatest(src,dst)::text,0));
  for checked in select * from public.production_plans
    where organization_id=org and plan_date in (src,dst) order by plan_date for update
  loop
    expected := case when checked.plan_date=src then p_command->'source' else p_command->'target' end;
    perform 1 from public.production_plan_items where production_plan_id=checked.id order by recipe_id for update;
    select coalesce(jsonb_object_agg(recipe_id,jsonb_build_array(batch_count,posted_batch_count)),'{}')
      into actual from public.production_plan_items where production_plan_id=checked.id;
    if checked.status<>'draft' or checked.id is distinct from (expected->>'id')::uuid
       or actual is distinct from expected->'items' then
      raise exception 'Il piano è cambiato. Controlla le dosi prima di spostarle.' using errcode='P0053';
    end if;
    if checked.plan_date=src then source_plan:=checked; else target_plan:=checked; end if;
  end loop;
  if source_plan.id is null or target_plan.id is distinct from (p_command->'target'->>'id')::uuid then
    raise exception 'Il piano è cambiato. Rileggi le due giornate.' using errcode='P0053';
  end if;
  if (select count(*) from public.production_plan_items i join public.recipes r on r.id=i.recipe_id
        where i.production_plan_id=source_plan.id and i.recipe_id=any(moving)
          and i.posted_batch_count=0 and r.organization_id=org) <> cardinality(moving) then
    raise exception 'Puoi spostare solo ricette del piano senza dosi già registrate.' using errcode='P0047';
  end if;

  if target_plan.id is null then
    insert into public.production_plans(organization_id,plan_date,status,created_by)
      values(org,dst,'draft',auth.uid()) returning * into target_plan;
  end if;
  select coalesce(max(sort_order),-1) into pos from public.production_plan_items where production_plan_id=target_plan.id;
  insert into public.production_plan_items as t(production_plan_id,recipe_id,batch_count,notes,sort_order)
    select target_plan.id,i.recipe_id,i.batch_count,i.notes,pos+row_number() over(order by i.sort_order,i.id)
    from public.production_plan_items i where i.production_plan_id=source_plan.id and i.recipe_id=any(moving)
  on conflict(production_plan_id,recipe_id) do update
    set batch_count=t.batch_count+excluded.batch_count, notes=coalesce(t.notes,excluded.notes);
  delete from public.production_plan_items where production_plan_id=source_plan.id and recipe_id=any(moving);
  update public.production_plans set updated_at=now(),
    status=case when id=source_plan.id and not exists(
      select from public.production_plan_items where production_plan_id=source_plan.id
    ) then 'cancelled'::public.plan_status else status end
  where id in (source_plan.id,target_plan.id);
  perform public.command_store(org,p_request_key,'production.move',fingerprint,jsonb_build_object('id',target_plan.id));
  return target_plan.id;
end $$;
revoke all on function public.move_plan_items(jsonb,uuid) from public,anon;
grant execute on function public.move_plan_items(jsonb,uuid) to authenticated;
commit;
