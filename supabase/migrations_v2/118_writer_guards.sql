-- Ruoli e scritture che devono attraversare il registro.
begin;
create trigger aa_viewer_guard before insert or update or delete on public.ingredient_batches
  for each row execute function public.fn_viewer_direct_write_guard();
create trigger aa_viewer_guard before insert or update or delete on public.ingredient_products
  for each row execute function public.fn_viewer_direct_write_guard();
create trigger aa_viewer_guard before insert or update or delete on public.recipes
  for each row execute function public.fn_viewer_direct_write_guard();
create trigger aa_viewer_guard before insert or update or delete on public.recipe_ingredients
  for each row execute function public.fn_viewer_direct_write_guard();
create trigger aa_viewer_guard before insert or update or delete on public.product_mappings
  for each row execute function public.fn_viewer_direct_write_guard();
create trigger aa_viewer_guard before insert or update or delete on public.pos_events
  for each row execute function public.fn_viewer_direct_write_guard();
create trigger aa_viewer_guard before insert or update or delete on public.suppliers
  for each row execute function public.fn_viewer_direct_write_guard();

create function public.guard_registered_write() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if public.is_direct_client_write() then
    raise exception 'Operazione consentita solo attraverso la procedura di registrazione.' using errcode = 'P0051';
  end if;
  return coalesce(new,old);
end $$;
revoke all on function public.guard_registered_write() from public, anon, authenticated;
create trigger zz_registered_write before insert or update or delete on public.sales
  for each row execute function public.guard_registered_write();
create trigger zz_registered_write before insert or update or delete on public.sale_lines
  for each row execute function public.guard_registered_write();
create trigger zz_registered_write before insert or update or delete on public.ingredient_batches
  for each row execute function public.guard_registered_write();
create trigger zz_registered_write before insert or update or delete on public.pos_events
  for each row execute function public.guard_registered_write();

create function public.guard_purchase_status() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if public.is_direct_client_write() and
     ((tg_op = 'INSERT' and new.status <> 'draft') or
      (tg_op = 'UPDATE' and old.status is distinct from new.status)) then
    raise exception 'Per modificare lo stato usa la procedura dell’ordine.' using errcode = 'P0051';
  end if;
  if tg_op = 'UPDATE' and old.status = 'partial' and new.status in ('confirmed','cancelled') then
    raise exception 'Ordine già ricevuto in parte. Completa il ricevimento.' using errcode = 'P0040';
  end if;
  return new;
end $$;
revoke all on function public.guard_purchase_status() from public, anon, authenticated;
create trigger zz_purchase_status before insert or update of status on public.purchase_orders
  for each row execute function public.guard_purchase_status();

-- Anche dentro ingest_sale (definer) il ruolo di ingresso resta quello di PostgREST.
create function public.guard_pos_origin() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if current_setting('role', true) in ('authenticated','anon') and not public.is_direct_client_write() then
    raise exception 'Gli scontrini si registrano solo dalla cassa.' using errcode = 'P0272';
  end if;
  return new;
end $$;
revoke all on function public.guard_pos_origin() from public, anon, authenticated;
create trigger zz_sale_origin before insert on public.sales
  for each row when (new.source like 'pos:%') execute function public.guard_pos_origin();

-- Tracciabilità successiva al carico. Non genera una seconda entrata.
create function public.assign_ingredient_batch(
  p_product uuid, p_order uuid, p_lot text, p_expiry date, p_quantity numeric,
  p_unit public.unit_of_measure, p_notes text
) returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid := public.current_organization_id();
  supplier uuid;
  stock numeric;
  assigned numeric;
  batch uuid;
begin
  perform public.assert_org_writer('assign_ingredient_batch');
  if p_quantity is null or p_quantity <= 0 or p_quantity <> round(p_quantity,4) then
    raise exception 'Quantità del lotto non valida.' using errcode = 'P0042';
  end if;
  select l.current_quantity into stock from public.inventory_levels l
    join public.ingredient_products i on i.id=l.ingredient_product_id and i.organization_id=l.organization_id
    where l.organization_id=org and i.id=p_product and i.unit=p_unit for update of l;
  if stock is null then
    raise exception 'Controlla la giacenza e l’unità dell’ingrediente.' using errcode = 'P0042';
  end if;
  if p_order is not null then
    select o.supplier_id into supplier from public.purchase_orders o
      join public.order_line_items li on li.purchase_order_id=o.id
      where o.id=p_order and o.organization_id=org and o.status in ('received','partial')
        and li.ingredient_product_id=p_product and li.unit=p_unit and li.quantity_received > 0;
    if supplier is null then
      raise exception 'L’ordine non ha un carico per questo ingrediente.' using errcode = 'P0042';
    end if;
    if p_quantity + coalesce((select sum(quantity_received) from public.ingredient_batches
        where organization_id=org and purchase_order_id=p_order and ingredient_product_id=p_product),0)
       > (select sum(quantity_received) from public.order_line_items
          where purchase_order_id=p_order and ingredient_product_id=p_product and unit=p_unit) then
      raise exception 'Il lotto supera la quantità ricevuta sull’ordine.' using errcode = 'P0042';
    end if;
  end if;
  select coalesce(sum(quantity_remaining),0) into assigned from public.ingredient_batches
    where organization_id=org and ingredient_product_id=p_product and is_active;
  if assigned + p_quantity > stock then
    raise exception 'Il lotto supera la giacenza ancora da assegnare.' using errcode = 'P0042';
  end if;
  insert into public.ingredient_batches(organization_id,ingredient_product_id,purchase_order_id,
    supplier_id,lot_number,expiry_date,quantity_received,quantity_remaining,unit,notes)
  values(org,p_product,p_order,supplier,p_lot,p_expiry,p_quantity,p_quantity,p_unit,p_notes)
  returning id into batch;
  return batch;
end $$;
revoke all on function public.assign_ingredient_batch(uuid,uuid,text,date,numeric,public.unit_of_measure,text) from public,anon;
grant execute on function public.assign_ingredient_batch(uuid,uuid,text,date,numeric,public.unit_of_measure,text) to authenticated;
commit;
