-- F04. Anche un evento illeggibile resta visibile come sospeso nel giorno
-- della ricezione. Non dipendere dal DateStyle o dal fuso della sessione.
begin;
create function public.pos_event_time(stamp text) returns timestamptz
language plpgsql stable strict security invoker set search_path=pg_catalog as $$
begin
  if stamp !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?([Zz]|[+-][0-9]{2}:?[0-9]{2})?$' then return null; end if;
  if stamp ~ '([Zz]|[+-][0-9]{2}:?[0-9]{2})$' then return stamp::timestamptz; end if;
  return stamp::timestamp at time zone 'Europe/Rome';
exception when data_exception then return null;
end $$;
revoke all on function public.pos_event_time(text) from public, anon;
grant execute on function public.pos_event_time(text) to authenticated, service_role;

create or replace function public.sales_daily(p_from date, p_to date)
returns table (
  day date, receipts integer, pos_receipts integer, manual_receipts integer, reversed_receipts integer,
  gross_amount numeric, reversed_amount numeric, net_amount numeric, amount_missing integer,
  units_linked numeric, units_unlinked numeric, pending_events integer,
  closure_receipts integer, closure_amount numeric, missing_receipts integer, coverage text
)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_org   uuid := public.current_organization_id();
  v_today date := (now() at time zone 'Europe/Rome')::date;
  v_regime text;
  v_since  date;
begin
  if v_org is null then
    raise exception 'sales_daily: organizzazione non risolta' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Periodo non valido (al più 400 giorni).' using errcode = 'P0001';
  end if;
  select o.sales_regime, (o.sales_regime_since at time zone 'Europe/Rome')::date into v_regime, v_since
    from organizations o where o.id = v_org;

  return query
  with days as (select d::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d),
  s as (
    select (sa.sold_at at time zone 'Europe/Rome')::date as day,
           count(*)::int as receipts,
           (count(*) filter (where sa.source like 'pos:%'))::int as pos_receipts,
           (count(*) filter (where sa.source not like 'pos:%'))::int as manual_receipts,
           (count(*) filter (where sa.status in ('reversed', 'void')))::int as reversed_receipts,
           coalesce(sum(sa.total_amount), 0) as gross_amount,
           coalesce(sum(sa.total_amount) filter (where sa.status in ('reversed', 'void')), 0) as reversed_amount,
           coalesce(sum(sa.total_amount) filter (where sa.source like 'pos:%' and sa.status not in ('reversed', 'void')), 0) as pos_net_amount,
           (count(*) filter (where sa.total_amount is null and sa.status not in ('reversed', 'void')))::int as amount_missing
      from sales sa
     where sa.organization_id = v_org
       and sa.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
       and sa.sold_at <  ((p_to + 1)::timestamp at time zone 'Europe/Rome')
     group by 1
  ),
  u as (
    select (sa.sold_at at time zone 'Europe/Rome')::date as day,
           coalesce(sum(sl.quantity) filter (where sl.recipe_id is not null), 0) as units_linked,
           coalesce(sum(sl.quantity) filter (where sl.recipe_id is null), 0) as units_unlinked
      from sale_lines sl join sales sa on sa.id = sl.sale_id
     where sa.organization_id = v_org and sa.status not in ('reversed', 'void')
       and sa.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
       and sa.sold_at <  ((p_to + 1)::timestamp at time zone 'Europe/Rome')
     group by 1
  ),
  ev as (
    -- Scontrini arrivati ma non diventati una vendita: il giorno è quello dichiarato dalla cassa
    -- quando c'è, altrimenti quello di ricezione.
    select (coalesce(public.pos_event_time(e.raw_payload->>'sold_at'), e.received_at) at time zone 'Europe/Rome')::date as day,
           count(*)::int as pending
      from pos_events e
     where e.organization_id = v_org and e.event_type = 'sale' and e.status in ('received', 'failed')
     group by 1
  ),
  cl as (
    select c.business_day as day, sum(c.receipts_count)::int as receipts,
           case when bool_and(c.total_cents is not null) then sum(c.total_cents) / 100.0 end as amount
      from pos_day_closures c
     where c.organization_id = v_org and c.business_day between p_from and p_to
     group by 1
  )
  select d.day,
         coalesce(s.receipts, 0), coalesce(s.pos_receipts, 0), coalesce(s.manual_receipts, 0), coalesce(s.reversed_receipts, 0),
         coalesce(s.gross_amount, 0), coalesce(s.reversed_amount, 0), coalesce(s.gross_amount, 0) - coalesce(s.reversed_amount, 0),
         coalesce(s.amount_missing, 0),
         coalesce(u.units_linked, 0), coalesce(u.units_unlinked, 0), coalesce(ev.pending, 0),
         cl.receipts, cl.amount,
         case when cl.day is not null then greatest(cl.receipts - coalesce(s.pos_receipts, 0), 0) end,
         case
           when coalesce(ev.pending, 0) > 0 then 'incomplete'
           when cl.day is not null then
             case when cl.receipts = coalesce(s.pos_receipts, 0)
                   and (cl.amount is null or abs(cl.amount - coalesce(s.pos_net_amount, 0)) < 0.005)
                  then 'complete' else 'incomplete' end
           when not ((v_regime = 'pos' and v_since is not null and d.day >= v_since) or coalesce(s.pos_receipts, 0) > 0) then 'manual'
           when d.day >= v_today then 'open'
           when coalesce(s.pos_receipts, 0) > 0 then 'unverified'
           else 'no_data'
         end
    from days d
    left join s  on s.day  = d.day
    left join u  on u.day  = d.day
    left join ev on ev.day = d.day
    left join cl on cl.day = d.day
   order by d.day;
end;
$$;
revoke all on function public.sales_daily(date, date) from public, anon;
grant execute on function public.sales_daily(date,date) to authenticated;
commit;
