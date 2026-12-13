-- F03. L'ora della vendita decide se il banco è già stato contato. La vendita
-- resta nel venduto. Senza scarico non c'è nemmeno un carico al successivo storno.
begin;
alter table public.sale_lines add column absorbed_by_count_id uuid references public.counter_counts(id);
create index counter_counts_by_recipe_time on public.counter_counts(organization_id,recipe_id,created_at desc);
create function public.check_sale_against_count() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  sale_time timestamptz;
  counted public.counter_counts%rowtype;
begin
  -- Stesso lock di close_counter_batch, anche quando il prodotto non ha un saldo.
  perform pg_advisory_xact_lock(hashtextextended('fg_count:' || new.organization_id::text || ':' || new.recipe_id::text,0));
  select s.sold_at into strict sale_time
  from public.sale_lines l join public.sales s on s.id=l.sale_id and s.organization_id=l.organization_id
  where l.id=new.reference_id and l.organization_id=new.organization_id and l.recipe_id=new.recipe_id;
  select * into counted from public.counter_counts c
  where c.organization_id=new.organization_id and c.recipe_id=new.recipe_id and c.created_at > sale_time
  order by c.created_at, c.id limit 1;
  if not found then return new; end if;
  update public.sale_lines set absorbed_by_count_id=counted.id,
    exception=format('Quantità già inclusa nella conta del %s. Il saldo del banco resta invariato.',
      to_char(counted.created_at at time zone 'Europe/Rome','DD/MM/YYYY HH24:MI'))
    where id=new.reference_id and organization_id=new.organization_id;
  return null;
end $$;
revoke all on function public.check_sale_against_count() from public, anon, authenticated;
create trigger sale_after_count before insert on public.finished_goods_movements
  for each row when (new.movement_type='sale_deduction' and new.reference_type='sale_line' and new.reference_id is not null)
  execute function public.check_sale_against_count();

-- F12. Anche la cassa e i collegamenti manuali usano ricette della stessa pasticceria.
create function public.check_sale_recipe_org() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if not exists(select from public.recipes where id=new.recipe_id and organization_id=new.organization_id) then
    raise exception 'Ricetta non trovata in questa organizzazione.' using errcode='P0045';
  end if;
  return new;
end $$;
revoke all on function public.check_sale_recipe_org() from public, anon, authenticated;
create trigger mapping_recipe_org before insert or update of organization_id,recipe_id on public.product_mappings
  for each row execute function public.check_sale_recipe_org();
create trigger sale_recipe_org before insert or update of organization_id,recipe_id on public.sale_lines
  for each row when (new.recipe_id is not null) execute function public.check_sale_recipe_org();

-- Esito letto nella stessa transazione. INVOKER mantiene i privilegi delle RPC:
-- per indicare p_org serve il permesso di invocare ingest_sale_system.
create function public.ingest_sale_with_effect(p_payload jsonb,p_org uuid default null)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  sale uuid;
  result jsonb;
begin
  if p_org is null then
    sale := public.ingest_sale(p_payload);
  else
    sale := public.ingest_sale_system(p_org,p_payload);
  end if;
  select jsonb_build_object('id',sale,
    'linked',count(*) filter (where l.status='deducted'),
    'absorbed',count(l.absorbed_by_count_id),
    'total',count(*))
    into result from public.sale_lines l where l.sale_id=sale
      and l.organization_id=coalesce(p_org,public.current_organization_id());
  return result;
end $$;
revoke all on function public.ingest_sale_with_effect(jsonb,uuid) from public, anon;
grant execute on function public.ingest_sale_with_effect(jsonb,uuid) to authenticated, service_role;
commit;
