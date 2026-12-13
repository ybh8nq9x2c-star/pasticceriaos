-- La pianificazione del ritiro usa gli stessi pezzi di Banco e Ritiri.
-- La 130 consente dosi frazionarie. Se bastano, il piano resta invariato.
-- Se ne mancano, si completa prima la frazione ancora da sfornare.
begin;

create or replace function public.cover_customer_order(p_org uuid,p_order_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  booking public.customer_orders%rowtype;
  plan public.production_plans%rowtype;
  line record;
  missing boolean:=false; changed boolean:=false; known boolean:=false;
  pos integer;
  today date:=(now() at time zone 'Europe/Rome')::date;
  start_today timestamptz:=today::timestamp at time zone 'Europe/Rome';
begin
  select * into booking from public.customer_orders where id=p_order_id and organization_id=p_org for update;
  if not found then raise exception 'Prenotazione non trovata.' using errcode='P0002'; end if;
  if booking.status in ('cancelled','delivered') or booking.pickup_date<today then
    raise exception 'Non puoi pianificare una prenotazione chiusa o passata.' using errcode='P0290';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_day:'||p_org::text||':'||booking.pickup_date::text,0));
  perform 1 from public.customer_order_items where customer_order_id=p_order_id order by id for update;
  select * into plan from public.production_plans
    where organization_id=p_org and plan_date=booking.pickup_date for update;
  if plan.id is not null then
    perform 1 from public.production_plan_items where production_plan_id=plan.id order by recipe_id for update;
  end if;
  if plan.id is null or plan.status='draft' then
    select coalesce(max(sort_order),-1) into pos from public.production_plan_items where production_plan_id=plan.id;
    for line in
      with requested as (
        select distinct i.recipe_id from public.customer_order_items i where i.customer_order_id=p_order_id
      ), demand as (
        select i.recipe_id, sum(i.quantity) as booked,
          coalesce(sum(i.quantity) filter(where o.status='delivered'),0) as delivered
        from public.customer_orders o
        join public.customer_order_items i on i.customer_order_id=o.id
        join requested q on q.recipe_id=i.recipe_id
        where o.organization_id=p_org and o.pickup_date=booking.pickup_date and o.status<>'cancelled'
        group by i.recipe_id
      ), movements as (
        -- Stesse somme della vista 063, solo per le ricette interessate.
        select m.recipe_id, sum(m.quantity_delta) as balance,
          -sum(m.quantity_delta) filter(where m.created_at>=start_today
             and m.movement_type in ('sale_deduction','sale_reversal')) as sold,
          sum(m.quantity_delta) filter(where m.movement_type='production_output'
             and m.reference_type='production_plan' and m.reference_id=plan.id) as produced
        from public.finished_goods_movements m
        join requested q on q.recipe_id=m.recipe_id
        where m.organization_id=p_org and (booking.pickup_date=today or m.reference_id=plan.id)
        group by m.recipe_id
      ), manual as (
        -- Una vendita manuale è del ritiro solo con il legame della 124.
        select l.recipe_id,
          sum(l.quantity) filter(where o.id is null) as passage,
          sum(l.quantity) filter(where o.id is not null) as linked
        from public.sales s
        join public.sale_lines l on l.sale_id=s.id and l.organization_id=p_org and l.status='deducted'
        join requested q on q.recipe_id=l.recipe_id
        left join public.customer_order_sales k on k.sale_id=s.id and k.organization_id=p_org
        left join public.customer_orders o on o.id=k.order_id and o.organization_id=p_org
          and o.pickup_date=today and o.status='delivered'
        where booking.pickup_date=today and s.organization_id=p_org and s.source='manual'
          and s.created_at>=start_today and s.status not in ('reversed','void')
        group by l.recipe_id
      ), balances as (
        select d.*, coalesce(m.balance,0) as balance, coalesce(m.produced,0) as produced,
          coalesce(a.linked,0) as linked,
          greatest(0,coalesce(m.sold,0)-coalesce(a.passage,0)) as possible
        from demand d
        left join movements m on m.recipe_id=d.recipe_id
        left join manual a on a.recipe_id=d.recipe_id
      ), need as (
        -- Oggi i consegnati sono già serviti. Se i totali lasciano un dubbio,
        -- si considerano usciti solo i pezzi che la vendita non ha già scaricato.
        select b.recipe_id, case when booking.pickup_date=today then
            b.booked-b.delivered-greatest(0,b.balance-
              case when b.delivered>b.possible then b.delivered-least(b.possible,b.linked) else 0 end)
          else b.booked-b.produced end as pieces
        from balances b
      )
      select q.recipe_id,
        case when r.is_active and r.yield_unit='pz' and r.yield_quantity>0 then
          case when n.pieces<=coalesce(i.batch_count-i.posted_batch_count,0)*r.yield_quantity then 0
            else ceil(n.pieces/r.yield_quantity)-coalesce(i.batch_count-i.posted_batch_count,0)
          end
        end as extra
      from requested q
      left join public.recipes r on r.id=q.recipe_id and r.organization_id=p_org
      left join need n on n.recipe_id=q.recipe_id
      left join public.production_plan_items i on i.recipe_id=q.recipe_id and i.production_plan_id=plan.id
      order by q.recipe_id
    loop
      if line.extra is null or line.extra>100000 then
        missing:=true;
        continue;
      end if;
      known:=true;
      if line.extra<=0 then continue; end if;
      if plan.id is null then
        -- Se nel frattempo è nato un piano da un'altra schermata, si riparte
        -- dalla nuova bozza e dai dati correnti senza sovrascriverne le righe.
        begin
          plan.id:=public.save_production_plan(null,booking.pickup_date,null,null);
        exception when unique_violation then
          raise exception 'Il piano è appena cambiato. Controlla la giornata e riprova.' using errcode='P0290';
        end;
      end if;
      pos:=pos+1;
      insert into public.production_plan_items as i(production_plan_id,recipe_id,batch_count,sort_order)
        values(plan.id,line.recipe_id,line.extra,pos)
      on conflict(production_plan_id,recipe_id) do update set batch_count=i.batch_count+excluded.batch_count;
      changed:=true;
    end loop;
    if changed then
      update public.production_plans set updated_at=now() where id=plan.id and organization_id=p_org;
    end if;
  end if;
  return jsonb_build_object('order_id',p_order_id,'plan_id',plan.id,'replayed',false,
    'plan_status',case when not known then 'manual' when missing then 'partial'
                       when changed then 'updated' else 'covered' end);
end $$;
revoke all on function public.cover_customer_order(uuid,uuid) from public,anon,authenticated;

commit;
