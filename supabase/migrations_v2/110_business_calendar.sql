-- Calendario civile della pasticceria. Il fuso della RPC vale solo durante la chiamata.
begin;
alter table public.purchase_orders alter column order_date set default (now() at time zone 'Europe/Rome')::date;
alter table public.supplier_price_list alter column valid_from set default (now() at time zone 'Europe/Rome')::date;
alter function public.receive_marketplace_order(uuid) set timezone to 'Europe/Rome';

create or replace view v_monthly_purchase_spend
with (security_invoker = on) as
select
  organization_id,
  date_trunc('month', received_at at time zone 'Europe/Rome')::date as month,
  count(distinct purchase_order_id)      as orders_received,
  sum(line_total)                        as total_spend
from v_received_order_lines
group by organization_id, date_trunc('month', received_at at time zone 'Europe/Rome')::date;

create or replace view v_supplier_monthly_sales
with (security_invoker = on) as
select
  supplier_org_id,
  date_trunc('month', submitted_at at time zone 'Europe/Rome')::date as month,
  count(*)                                as orders_count,
  sum(total_value)                        as total_value,
  count(distinct customer_org_id)         as customers_count
from v_marketplace_order_facts
where submitted_at is not null
  and status <> 'cancelled'
group by supplier_org_id, date_trunc('month', submitted_at at time zone 'Europe/Rome')::date;

create or replace view v_expiring_batches
with (security_invoker = on) as
select
  b.id as batch_id,
  b.organization_id,
  b.ingredient_product_id,
  ip.name as ingredient_name,
  b.lot_number,
  b.expiry_date,
  b.quantity_remaining,
  b.unit,
  (b.expiry_date - (now() at time zone 'Europe/Rome')::date) as days_to_expiry,
  s.name as supplier_name,
  (select array_agg(distinct r.name)
     from recipe_ingredients ri
     join recipes r on r.id = ri.recipe_id and r.is_active
    where ri.ingredient_product_id = b.ingredient_product_id
      and r.organization_id = b.organization_id) as suggested_recipes
from ingredient_batches b
join ingredient_products ip on ip.id = b.ingredient_product_id
left join suppliers s on s.id = b.supplier_id
where b.is_active and b.quantity_remaining > 0;
commit;
