-- Le quantità delle righe POS sono già convertite in porzioni (107).
-- Il fattore corrente non permette di ricostruire quello di una vendita passata.
begin;

alter table public.sale_lines
  add column analytics_unit text check (analytics_unit in ('pz','porzioni','unità di cassa')),
  add column analytics_factor integer check (analytics_factor > 0),
  add column analytics_linked_at timestamptz;

create function public.capture_sale_unit() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
declare src text; factor integer; recipe_unit text;
begin
  if tg_op='UPDATE' and new.recipe_id is not distinct from old.recipe_id then return new; end if;
  new.analytics_linked_at := now();
  new.analytics_factor := null;
  new.analytics_unit := null;
  if new.recipe_id is null then
    if tg_op='INSERT' then new.analytics_unit := 'unità di cassa'; end if;
    return new;
  end if;
  select s.source,r.yield_unit::text into src,recipe_unit
    from public.sales s join public.recipes r on r.id=new.recipe_id and r.organization_id=s.organization_id
    where s.id=new.sale_id and s.organization_id=new.organization_id;
  if src='manual' then
    factor := 1;
  elsif src like 'pos:%' then
    select m.portions_per_unit into factor from public.product_mappings m
      where m.organization_id=new.organization_id and m.source=src and m.recipe_id=new.recipe_id
        and m.external_product_ref=lower(trim(new.external_product_ref));
    -- Il mapping può essere cambiato fra la lettura del webhook e l'inserimento.
    if new.unit_price>0 and new.line_amount is not null
      and round(new.quantity / factor * new.unit_price,2) <> new.line_amount then factor := null; end if;
  end if;
  new.analytics_factor := factor;
  new.analytics_unit := case when factor>1 then 'porzioni'
    when factor=1 and recipe_unit='pz' and new.quantity=trunc(new.quantity) then 'pz' end;
  return new;
end $$;
revoke all on function public.capture_sale_unit() from public,anon,authenticated;
create trigger sale_line_unit_snapshot before insert or update of recipe_id on public.sale_lines
  for each row execute function public.capture_sale_unit();

-- Aggregazione prima del limite di lettura. Per una ricerca puntuale si selezionano gli ID
-- prima di aggregare. Le quantità espresse in unità diverse restano su righe distinte.
create function public.analytics_products(p_from date,p_to date,p_ids uuid[],p_limit integer)
returns table(product_name text,recipe_id uuid,linked boolean,quantity numeric,receipts integer,unit text)
language sql stable security invoker set search_path = pg_catalog as $$
  with products as (
    select coalesce(r.name,l.product_name_snapshot) as label,l.recipe_id as recipe,
      coalesce(l.analytics_unit,'unità da verificare') as measure,
      sum(l.quantity) as qty,count(distinct s.id)::integer as tickets
    from public.sales s
    join public.sale_lines l on l.sale_id=s.id and l.organization_id=s.organization_id
    left join public.recipes r on r.id=l.recipe_id and r.organization_id=s.organization_id
    where s.organization_id=public.current_organization_id() and public.current_account_type()='customer'
      and p_to-p_from between 0 and 365
      and s.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
      and s.sold_at < ((p_to+1)::timestamp at time zone 'Europe/Rome')
      and s.status not in ('reversed','void')
      and (p_ids is null or (cardinality(p_ids) between 1 and 50 and l.recipe_id=any(p_ids)))
    group by 1,2,3
  )
  select label,recipe,recipe is not null,qty,tickets,measure
  from products
  order by qty desc,label,recipe,measure
  limit case when p_ids is null and p_limit is not null then greatest(1,least(p_limit,50)) end
$$;
revoke all on function public.analytics_products(date,date,uuid[],integer) from public,anon;
grant execute on function public.analytics_products(date,date,uuid[],integer) to authenticated;

-- L'aggregato giornaliero 115 copre gli eventi di vendita. Controlliamo anche gli annulli
-- rimasti in sospeso e le chiusure per singola cassa, per evitare compensazioni fra negozi.
create function public.analytics_sales_days(p_from date,p_to date)
returns table(day date,summary jsonb,pending_returns integer,missing_closures integer,known_at timestamptz)
language sql stable security invoker set search_path = pg_catalog as $$
  with org as (select public.current_organization_id() as id),
  days as materialized (select * from public.sales_daily(p_from,p_to)),
  issues as (
    select (coalesce(s.sold_at,public.pos_event_time(e.raw_payload->>'sold_at'),e.received_at)
      at time zone 'Europe/Rome')::date as d,count(*)::integer as n
    from public.pos_events e
    left join public.sales s on s.organization_id=e.organization_id and s.source='pos:'||e.provider
      and s.external_store_id=e.external_store_id and s.external_sale_id=e.external_receipt_id
    where e.organization_id=(select id from org)
      and ((e.event_type='reversal' and e.status in ('received','failed')) or e.conflict_at is not null)
    group by 1
  ),
  stores as (
    select (s.sold_at at time zone 'Europe/Rome')::date as d,substring(s.source from 5) as provider,
      s.external_store_id as store,count(*) as n,
      coalesce(sum(s.total_amount) filter(where s.status not in ('reversed','void')),0) as amount
    from public.sales s where s.organization_id=(select id from org) and s.source like 'pos:%'
      and s.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
      and s.sold_at < ((p_to+1)::timestamp at time zone 'Europe/Rome')
    group by 1,2,3
  ),
  expected as (
    select d.day as d,c.provider,c.store_id as store
    from days d join public.pos_configs c on c.organization_id=(select id from org)
    where d.coverage not in ('manual','open','no_data') and c.is_active and c.store_id is not null
      and (c.verified_at at time zone 'Europe/Rome')::date<=d.day
    union
    select s.d,s.provider,s.store from stores s join days d on d.day=s.d where d.coverage='complete'
    union
    select c.business_day,c.provider,c.external_store_id from public.pos_day_closures c
    where c.organization_id=(select id from org) and c.business_day between p_from and p_to
  ),
  invalid as (
    select e.d,max(c.received_at) as last_closure,
      count(*) filter(where c.id is null or c.receipts_count<>coalesce(s.n,0)
        or c.total_cents<>100*coalesce(s.amount,0))::int as n
    from expected e
    left join public.pos_day_closures c on c.organization_id=(select id from org)
      and c.business_day=e.d and c.provider=e.provider and c.external_store_id=e.store
    left join stores s on s.d=e.d and s.provider=e.provider and s.store=e.store
    group by 1
  )
  select ds.day,to_jsonb(ds),coalesce(i.n,0),coalesce(v.n,0),v.last_closure
    from days ds left join issues i on i.d=ds.day left join invalid v on v.d=ds.day order by ds.day
$$;
revoke all on function public.analytics_sales_days(date,date) from public,anon;
grant execute on function public.analytics_sales_days(date,date) to authenticated;

-- Conferma esplicita di fine turno. Le correzioni aggiungono una versione: ripetere una
-- richiesta precedente non può annullare una correzione successiva. Nessun movimento.
create table public.demand_observations (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  recipe_id uuid not null references public.recipes(id) on delete cascade,
  business_day date not null,
  state text not null check (state in ('available','closed','not_offered','special','stockout','planned')),
  gaps jsonb not null,
  request_key uuid not null,
  recorded_at timestamptz not null default now(),
  recorded_by uuid references auth.users(id) on delete set null,
  unique (organization_id,request_key,recipe_id)
);
create index demand_observations_day on public.demand_observations(organization_id,business_day,recipe_id,id desc);
alter table public.demand_observations enable row level security;
revoke all on public.demand_observations from public,anon,authenticated;
grant select (id,organization_id,recipe_id,business_day,state,gaps,recorded_at) on public.demand_observations to authenticated;
create policy read_observations on public.demand_observations for select to authenticated using (
  organization_id=public.current_organization_id() and public.current_account_type()='customer'
  and (public.request_channel() is null or auth.jwt()->>'bakeryos_surface' in ('web','telegram'))
);

create function public.record_demand_observation(p_day date,p_recipes uuid[],p_state text,p_gaps jsonb,p_key uuid)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid := public.current_organization_id();
  today date := (now() at time zone 'Europe/Rome')::date;
  g jsonb; last_end text := ''; n integer;
begin
  perform public.assert_org_writer('record_demand_observation');
  if org is null or public.current_account_type() is distinct from 'customer' or public.request_channel() is not null then
    raise exception 'Registra la disponibilità dalla pagina di chiusura del banco.' using errcode='P0261';
  end if;
  if p_day is null or p_day not between today-7 and today+31 or p_state is null
    or p_state not in ('available','closed','not_offered','special','stockout','planned')
    or (p_day>today and p_state in ('available','stockout')) or (p_day<=today and p_state='planned')
    or p_key is null or p_recipes is null or cardinality(p_recipes) not between 1 and 500
    or jsonb_typeof(p_gaps) is distinct from 'array' or jsonb_array_length(p_gaps)>12
    or (p_state='stockout')<>(jsonb_array_length(p_gaps)>0) then
    raise exception 'Controlla la data, i prodotti e gli orari.' using errcode='P0001';
  end if;
  for g in select value from jsonb_array_elements(p_gaps) loop
    if jsonb_typeof(g)<>'object' or g->>'from' is null or g->>'from' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or g->>'from'<last_end or (g->>'to' is not null and
        (g->>'to' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or g->>'to'<=g->>'from'))
      or (g-'from'-'to')<>'{}'::jsonb then
      raise exception 'Gli intervalli devono essere in ordine e senza sovrapposizioni.' using errcode='P0001';
    end if;
    last_end := coalesce(g->>'to','24:00');
  end loop;
  if (select count(*) from public.recipes r where r.organization_id=org and r.is_active and r.id=any(p_recipes))<>cardinality(p_recipes) then
    raise exception 'Ricette non disponibili o ripetute.' using errcode='P0045';
  end if;
  insert into public.demand_observations(organization_id,recipe_id,business_day,state,gaps,request_key,recorded_by)
    select org,recipe,p_day,p_state,p_gaps,p_key,auth.uid() from unnest(p_recipes) as recipe
    on conflict (organization_id,request_key,recipe_id) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.record_demand_observation(date,uuid[],text,jsonb,uuid) from public,anon;
grant execute on function public.record_demand_observation(date,uuid[],text,jsonb,uuid) to authenticated;

-- Un unico risultato JSON evita il taglio a 1.000 righe. Il periodo della classifica è
-- indipendente dalle ultime 52 settimane confrontabili e dal giorno del piano.
create function public.analytics_demand(p_from date,p_to date,p_target date)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  org uuid := public.current_organization_id();
  today date := (now() at time zone 'Europe/Rome')::date;
  start_day date := today-364;
begin
  if org is null or public.current_account_type() is distinct from 'customer'
    or (public.request_channel() is not null and coalesce(auth.jwt()->>'bakeryos_surface','') not in ('web','telegram')) then
    raise exception 'Lettura non consentita.' using errcode='P0050';
  end if;
  if p_from is null or p_to is null or p_target is null or p_to>today or p_to-p_from not between 0 and 365
    or p_target not between today and today+31 then
    raise exception 'Giorno o periodo non valido.' using errcode='P0001';
  end if;
  return (
    with observed as materialized (
      select distinct on (o.business_day,o.recipe_id) o.recipe_id,o.business_day as d,o.state,o.gaps,o.recorded_at
      from public.demand_observations o where o.organization_id=org
        and ((o.business_day>=start_day and o.business_day<today and (p_target-o.business_day)%7=0) or o.business_day=p_target)
      order by o.business_day,o.recipe_id,o.id desc
    ),
    dates as materialized (select distinct d from observed where d<today),
    quality as (
      select j.day,j.summary,j.pending_returns,j.missing_closures,j.known_at
      from public.analytics_sales_days(start_day,today-1) j join dates on dates.d=j.day
    ),
    history as (
      select d.d,l.recipe_id,
        sum(l.quantity) filter(where k.sale_id is null and s.status not in ('reversed','void')) as passage,
        coalesce(sum(l.quantity) filter(where k.sale_id is not null and s.status not in ('reversed','void')),0) as linked,
        bool_or(l.analytics_unit is distinct from 'pz' and s.status not in ('reversed','void')) as uncertain,
        max(greatest(s.updated_at,l.analytics_linked_at,k.created_at)) as known_at
      from dates d
      join public.sales s on s.organization_id=org and s.sold_at >= (d.d::timestamp at time zone 'Europe/Rome')
        and s.sold_at < ((d.d+1)::timestamp at time zone 'Europe/Rome')
      join public.sale_lines l on l.sale_id=s.id and l.organization_id=org
      left join public.customer_order_sales k on k.sale_id=s.id and k.organization_id=org
      group by d.d,l.recipe_id
    ),
    bookings as materialized (
      select o.pickup_date as d,i.recipe_id,
        coalesce(sum(i.quantity) filter(where o.status not in ('delivered','cancelled')),0) as booked,
        coalesce(sum(i.quantity) filter(where o.status='delivered'),0) as delivered,
        min(o.pickup_time) filter(where o.status not in ('delivered','cancelled')) as first_pickup,
        max(o.updated_at) as known_at
      from public.customer_orders o join public.customer_order_items i on i.customer_order_id=o.id
      where o.organization_id=org and (o.pickup_date=p_target or o.pickup_date in (select d from dates))
      group by o.pickup_date,i.recipe_id
    ),
    samples as (
      select o.recipe_id,jsonb_agg(jsonb_build_object(
        'day',o.d,'state',o.state,'gaps',o.gaps,'quantity',coalesce(h.passage,0),
        'knownOn',(greatest(o.recorded_at,h.known_at,b.known_at,q.known_at) at time zone 'Europe/Rome')::date,
        'coverage',q.summary->>'coverage','returns',q.pending_returns,'closures',q.missing_closures,
        'unlinked',(q.summary->>'units_unlinked')::numeric>0,
        'uncertain',coalesce(h.uncertain,false),
        'ambiguous',coalesce(b.delivered,0)<>coalesce(h.linked,0) or coalesce(b.booked,0)>0
          or exists(select 1 from bookings x where x.d=o.d and x.recipe_id is null and (x.delivered>0 or x.booked>0))
      ) order by o.d) as history
      from observed o join quality q on q.day=o.d
      left join history h on h.d=o.d and h.recipe_id=o.recipe_id
      left join bookings b on b.d=o.d and b.recipe_id=o.recipe_id
      group by o.recipe_id
    ),
    totals as materialized (select * from public.analytics_products(p_from,p_to,null,null)),
    sold as (
      select t.recipe_id,case when count(*)=1 then sum(t.quantity) end as quantity,
        case when count(*)=1 then max(t.unit) else 'unità miste' end as unit
      from totals t where t.recipe_id is not null group by t.recipe_id
    ),
    tickets as (
      select l.recipe_id,count(distinct s.id) as receipts from public.sales s
      join public.sale_lines l on l.sale_id=s.id and l.organization_id=org
      where s.organization_id=org and s.status not in ('reversed','void')
        and s.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
        and s.sold_at < ((p_to+1)::timestamp at time zone 'Europe/Rome') group by l.recipe_id
    ),
    plan as (
      select i.recipe_id,i.batch_count-i.posted_batch_count as remaining,i.posted_batch_count as posted
      from public.production_plans p join public.production_plan_items i on i.production_plan_id=p.id
      where p.organization_id=org and p.plan_date=p_target
    ),
    products as (
      select r.id,r.name,jsonb_build_object(
        'recipeId',r.id,'name',r.name,'active',r.is_active,'since',(r.created_at at time zone 'Europe/Rome')::date,
        'sold',case when s.recipe_id is null then 0 else s.quantity end,'unit',coalesce(s.unit,'pz'),
        'receipts',coalesce(t.receipts,0),'targetState',o.state,
        'piecesPerBatch',case when r.yield_unit='pz' and r.yield_quantity>0 then r.yield_quantity end,
        'remaining',coalesce(p.remaining,0),'posted',coalesce(p.posted,0),
        'booked',coalesce(b.booked,0),'firstPickup',to_char(b.first_pickup,'HH24:MI'),
        'history',coalesce(a.history,'[]'::jsonb)) as product
      from public.recipes r left join sold s on s.recipe_id=r.id left join tickets t on t.recipe_id=r.id
      left join plan p on p.recipe_id=r.id
      left join bookings b on b.recipe_id=r.id and b.d=p_target
      left join observed o on o.recipe_id=r.id and o.d=p_target
      left join samples a on a.recipe_id=r.id
      where r.organization_id=org and (r.is_active or s.recipe_id is not null or b.booked>0 or p.recipe_id is not null)
    )
    select jsonb_build_object('today',today,'products',coalesce((select jsonb_agg(product order by name,id) from products),'[]'::jsonb),
      'unlinkedProducts',(select count(*) from totals where not linked),
      'unlinkedBookings',exists(select 1 from bookings where recipe_id is null and d=p_target and booked>0))
  );
end $$;
revoke all on function public.analytics_demand(date,date,date) from public,anon;
grant execute on function public.analytics_demand(date,date,date) to authenticated;
commit;
