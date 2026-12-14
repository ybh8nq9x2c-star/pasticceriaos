-- I controlli sull'organizzazione restano sugli input delle due letture.
-- Prima il piano cercava la ricetta e ripeteva i controlli per ogni riga venduta.
-- Isoliamo le righe del periodo e i nomi visibili prima di raggruppare.
begin;

create or replace function public.analytics_products(p_from date,p_to date,p_ids uuid[],p_limit integer)
returns table(product_name text,recipe_id uuid,linked boolean,quantity numeric,receipts integer,unit text)
language sql stable security invoker set search_path = pg_catalog as $$
  with org as (select public.current_organization_id() as id),
  names as materialized (select id, name from public.recipes where organization_id = (select id from org)),
  lines as materialized (
    select l.recipe_id,l.product_name_snapshot,l.analytics_unit,l.quantity,s.id as sale_id
    from public.sales s
    join public.sale_lines l on l.sale_id=s.id and l.organization_id=(select id from org)
    where s.organization_id=(select id from org) and (select public.current_account_type())='customer'
      and p_to-p_from between 0 and 365
      and s.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
      and s.sold_at < ((p_to+1)::timestamp at time zone 'Europe/Rome')
      and s.status not in ('reversed','void')
      and (p_ids is null or (cardinality(p_ids) between 1 and 50 and l.recipe_id=any(p_ids)))
  ), products as (
    select coalesce(r.name,l.product_name_snapshot) as label,l.recipe_id as recipe,
      coalesce(l.analytics_unit,'unità da verificare') as measure,
      sum(l.quantity) as qty,count(distinct l.sale_id)::integer as tickets
    from lines l left join names r on r.id=l.recipe_id
    group by 1,2,3
  )
  select label,recipe,recipe is not null,qty,tickets,measure
  from products
  order by qty desc,label,recipe,measure
  limit case when p_ids is null and p_limit is not null then greatest(1,least(p_limit,50)) end
$$;

revoke all on function public.analytics_products(date,date,uuid[],integer) from public,anon;
grant execute on function public.analytics_products(date,date,uuid[],integer) to authenticated;
commit;
