-- Costi mensili per competenza. Ogni correzione crea una nuova versione.
begin;
create table public.expense_months (
  organization_id uuid not null references public.organizations on delete cascade,
  month date not null check (extract(day from month)=1),
  revision integer not null check (revision>0),
  amounts jsonb not null,
  estimated boolean not null,
  regime text check (regime in ('ordinario','forfettario')),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  primary key (organization_id,month,revision)
);
alter table public.expense_months enable row level security;
revoke all on public.expense_months from public,anon,authenticated;

create function public.expense_owner(p_aggregate boolean) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  org uuid := public.current_organization_id();
  channel text := public.request_channel();
begin
  if org is null or public.current_account_type() is distinct from 'customer'
    or not exists(select from public.org_members m where m.user_id=auth.uid()
        and m.organization_id=org and m.role='owner')
    or (channel is not null and (not p_aggregate or channel<>'whatsapp'
      or coalesce(auth.jwt()->>'bakeryos_surface','') not in ('web','telegram'))) then
    raise exception 'Accesso ai costi riservato al titolare.' using errcode='42501';
  end if;
  return org;
end $$;
revoke all on function public.expense_owner(boolean) from public,anon,authenticated;

create function public.save_expense_month(p_month date,p_revision integer,p_amounts jsonb,p_estimated boolean,p_regime text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  org uuid := public.expense_owner(false);
  current_row public.expense_months%rowtype;
  keys constant text[] := array['staff','energy','utilities','rent','packaging','fees','maintenance','other','food','waste'];
begin
  perform public.team_assert_owner(true);
  if p_month is null or extract(day from p_month)<>1 or p_revision is null or p_revision<0
    or p_estimated is null or p_regime not in ('ordinario','forfettario','')
    or jsonb_typeof(p_amounts) is distinct from 'object' or not (p_amounts ?& keys)
    or p_amounts - keys <> '{}'::jsonb or exists (
      select from jsonb_each(p_amounts) e where e.value <> 'null'::jsonb and
        (jsonb_typeof(e.value)<>'number' or e.value::text !~ '^[0-9]{1,11}$')
    ) then raise exception 'Controlla il mese e gli importi.' using errcode='22023'; end if;
  select * into current_row from public.expense_months
    where organization_id=org and month=p_month order by revision desc limit 1;
  if current_row.amounts=p_amounts and current_row.estimated=p_estimated
    and current_row.regime is not distinct from nullif(p_regime,'') then return current_row.revision; end if;
  if p_revision<>coalesce(current_row.revision,0) then
    raise exception 'Il mese è stato modificato. Ricarica la pagina.' using errcode='P0409';
  end if;
  insert into public.expense_months(organization_id,month,revision,amounts,estimated,regime,created_by)
    values(org,p_month,p_revision+1,p_amounts,p_estimated,nullif(p_regime,''),auth.uid());
  return p_revision+1;
end $$;
revoke all on function public.save_expense_month(date,integer,jsonb,boolean,text) from public,anon;
grant execute on function public.save_expense_month(date,integer,jsonb,boolean,text) to authenticated;

create function public.expense_history(p_month date)
returns table(revision int, amounts jsonb, estimated boolean, regime text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare org uuid := public.expense_owner(false);
begin
  return query select e.revision,e.amounts,e.estimated,e.regime,e.created_at
    from public.expense_months e where e.organization_id=org and e.month=p_month
    order by e.revision desc limit 12;
end $$;
revoke all on function public.expense_history(date) from public,anon;
grant execute on function public.expense_history(date) to authenticated;

-- Base di costo al momento della registrazione. Nessuna riscrittura dello storico
-- con il listino odierno. Le unità incerte e le rese mancanti restano senza costo.
create table public.analytics_cost_basis (
  organization_id uuid not null references public.organizations on delete cascade,
  origin text not null,
  origin_id uuid not null,
  recipe_id uuid,
  regime text,
  cost numeric,
  primary key(organization_id,origin,origin_id)
);
alter table public.analytics_cost_basis enable row level security;
revoke all on public.analytics_cost_basis from public,anon,authenticated;

create function public.capture_analytics_cost() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  reg text;
  recipe uuid;
  qty numeric;
  amount numeric;
  product uuid;
begin
  select public.effective_vat_regime(o.vat_regime,o.legal_form)
    into reg from public.organizations o where o.id=new.organization_id;
  if tg_table_name='inventory_movements' then
    product := new.ingredient_product_id;
    select abs(new.quantity_delta)*public.unit_conversion_factor(new.unit,i.unit)*i.unit_price*
      case reg when 'forfettario' then 1+i.vat_rate/100 when 'ordinario' then 1 end
      into amount from public.ingredient_products i
      where i.organization_id=new.organization_id and i.id=product;
  else
    recipe := new.recipe_id;
    if tg_table_name='sale_lines' then
      if new.analytics_unit='pz' then qty := new.quantity; end if;
    else
      qty := abs(new.quantity_delta);
    end if;
    if recipe is not null and qty>0 then
      select case when count(*)=count(b.line_cost) and count(*)>0
        then qty / nullif(coalesce(r.yield_quantity,r.base_portions),0) *
          case when reg='forfettario' and count(b.vat_rate)=count(*) then sum(b.line_cost*(1+b.vat_rate/100))
               when reg='ordinario' then sum(b.line_cost) end end
        into amount
        from public.recipes r join public.v_recipe_cost_breakdown b
          on b.organization_id=r.organization_id and b.recipe_id=r.id
        where r.organization_id=new.organization_id and r.id=recipe and r.yield_unit='pz'
        group by r.yield_quantity,r.base_portions;
    end if;
  end if;
  insert into public.analytics_cost_basis(organization_id,origin,origin_id,recipe_id,regime,cost)
    values(new.organization_id,tg_table_name,new.id,recipe,reg,amount);
  return new;
end $$;
revoke all on function public.capture_analytics_cost() from public,anon,authenticated;
create trigger record_line_cost after insert on public.sale_lines
  for each row execute function public.capture_analytics_cost();
create trigger record_raw_waste_cost after insert on public.inventory_movements
  for each row when (new.movement_type='waste') execute function public.capture_analytics_cost();
create trigger record_counter_waste_cost after insert on public.finished_goods_movements
  for each row when (new.movement_type='waste') execute function public.capture_analytics_cost();

-- Solo aggregati per mese civile o sua frazione.
create function public.analytics_period(p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare org uuid := public.expense_owner(true);
begin
  if p_from is null or p_to is null or p_to-p_from not between 0 and 365 then
    raise exception 'Periodo non valido.' using errcode='22023';
  end if;
  return (
    with months as (
      select m::date as first from generate_series(date_trunc('month',p_from::timestamp),
        date_trunc('month',p_to::timestamp),interval '1 month') m
    ), costs as (
      select m.first,e.amounts,e.estimated,e.regime
      from months m left join lateral (
        select * from public.expense_months e where e.organization_id=org
          and e.month=m.first order by e.revision desc limit 1
      ) e on true
    ), tickets as (
      select s.id,date_trunc('month',s.sold_at at time zone 'Europe/Rome')::date as first,
        s.total_amount
      from public.sales s where s.organization_id=org and s.status not in ('reversed','void')
        and s.sold_at >= p_from::timestamp at time zone 'Europe/Rome'
        and s.sold_at < (p_to+1)::timestamp at time zone 'Europe/Rome'
    ), lines as (
      select t.first,t.id,t.total_amount,l.line_amount,l.vat_rate,l.vat_source,l.id as line_id,
        coalesce(b.regime,c.regime) as regime,
        case when b.recipe_id=l.recipe_id then b.cost end as cost
      from tickets t join costs c using(first)
        left join public.sale_lines l on l.sale_id=t.id and l.organization_id=org
        left join public.analytics_cost_basis b on b.origin='sale_lines' and b.origin_id=l.id
          and b.organization_id=org
    ), checks as (
      select first,id,total_amount, count(line_id) as n,count(cost) as priced,sum(cost) as food,
        bool_and(regime is not null and (regime='forfettario' or vat_rate is not null)
          and line_amount is not null) and sum(line_amount)=total_amount as ok,
        bool_or(vat_source='recipe' and regime='ordinario') as vat_inferred
      from lines group by first,id,total_amount
    ), tally as (
      select first,count(*) as tickets,count(*) filter (where ok is not true) as problems,
        sum(n) as lines,sum(priced) as priced,round(sum(food)*100) as food,
        round(sum(total_amount)*100) as gross,bool_or(vat_inferred) as inferred
      from checks group by first
    ), net as (
      select first,sum(subtotal) as revenue from (
        select first,round(sum(line_amount)*100/(1+(case when regime='ordinario' then vat_rate else 0 end)/100)) as subtotal
        from lines group by first,regime,vat_rate
      ) g group by first
    ), discards as (
      select m.id,'inventory_movements' as origin,m.performed_at as at_time from public.inventory_movements m
        where m.organization_id=org and m.movement_type='waste'
      union all
      select m.id,'finished_goods_movements',m.created_at from public.finished_goods_movements m
        where m.organization_id=org and m.movement_type='waste'
    ), waste as (
      select date_trunc('month',d.at_time at time zone 'Europe/Rome')::date as first,
        count(*) as n,count(b.cost) as priced,round(sum(b.cost)*100) as value
      from discards d left join public.analytics_cost_basis b on b.organization_id=org
        and b.origin=d.origin and b.origin_id=d.id
      where d.at_time >= p_from::timestamp at time zone 'Europe/Rome'
        and d.at_time < (p_to+1)::timestamp at time zone 'Europe/Rome' group by 1
    )
    select jsonb_agg(jsonb_build_object(
      'month',c.first,'amounts',c.amounts,'estimated',coalesce(c.estimated,false),
      'tickets',coalesce(t.tickets,0),'gross',coalesce(t.gross,0),
      'problems',coalesce(t.problems,0),'inferred',coalesce(t.inferred,false),
      'revenue',case when coalesce(t.problems,0)=0 then coalesce(n.revenue,0) end,
      'lines',coalesce(t.lines,0),'priced',coalesce(t.priced,0),
      'food',case when t.tickets is null then 0 when t.lines>=t.tickets and t.lines=t.priced then t.food end,
      'waste',case when w.n is null then 0 when w.priced=w.n then w.value end,
      'discards',coalesce(w.n,0)) order by c.first)
    from costs c left join tally t using(first) left join net n using(first) left join waste w using(first)
  );
end $$;
revoke all on function public.analytics_period(date,date) from public,anon;
grant execute on function public.analytics_period(date,date) to authenticated;
notify pgrst,'reload schema';
commit;
