-- Rollback della 107: le funzioni di ingestione tornano alla forma 090, poi cadono colonne e trigger.
CREATE OR REPLACE FUNCTION public.ingest_sale(p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org     uuid := current_organization_id();
  v_user    uuid := auth.uid();
  v_sale    uuid;
  v_line    jsonb;
  v_line_id uuid;
begin
  perform public.assert_org_writer('ingest_sale');  -- 085 (D1): viewer = sola lettura
  if v_user is null then
    raise exception 'ingest_sale: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'ingest_sale: organizzazione non risolta' using errcode = 'P0001';
  end if;
  -- 085 (D1): ogni ricetta delle righe deve essere di QUESTA organizzazione (prima di ogni scrittura).
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_payload->'lines', '[]'::jsonb)) l
    where nullif(l->>'recipe_id', '') is not null
      and not exists (select 1 from recipes r where r.id = (l->>'recipe_id')::uuid and r.organization_id = v_org)
  ) then
    raise exception 'Ricetta non trovata in questa organizzazione.' using errcode = 'P0045';
  end if;

  insert into sales (
    organization_id, external_sale_id, external_store_id, source, sold_at, status,
    total_amount, customer_id, notes, created_by
  )
  values (
    v_org,
    p_payload->>'external_sale_id',
    coalesce(p_payload->>'external_store_id', ''),
    p_payload->>'source',
    (p_payload->>'sold_at')::timestamptz,
    coalesce((p_payload->>'status')::sale_status, 'processed'),
    nullif(p_payload->>'total_amount', '')::numeric,
    nullif(p_payload->>'customer_id', '')::uuid,
    nullif(p_payload->>'notes', ''),
    v_user
  )
  on conflict (organization_id, source, external_store_id, external_sale_id) do nothing
  returning id into v_sale;

  if v_sale is null then
    select id into v_sale from sales
    where organization_id = v_org
      and source = p_payload->>'source'
      and external_store_id = coalesce(p_payload->>'external_store_id', '')
      and external_sale_id = p_payload->>'external_sale_id';
    return v_sale;
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p_payload->'lines', '[]'::jsonb))
  loop
    insert into sale_lines (
      sale_id, organization_id, external_line_id, external_product_ref,
      product_name_snapshot, recipe_id, quantity, unit_price, status, exception, sort_order
    )
    values (
      v_sale, v_org,
      nullif(v_line->>'external_line_id', ''),
      v_line->>'external_product_ref',
      v_line->>'product_name_snapshot',
      nullif(v_line->>'recipe_id', '')::uuid,
      (v_line->>'quantity')::numeric,
      nullif(v_line->>'unit_price', '')::numeric,
      coalesce((v_line->>'status')::sale_line_status, 'unlinked'),
      nullif(v_line->>'exception', ''),
      coalesce((v_line->>'sort_order')::int, 0)
    )
    returning id into v_line_id;

    -- Riga risolta su ricetta → scala i PRODOTTI FINITI (quantity = porzioni).
    -- Nessun movimento ingredienti: quelli li fa la produzione.
    if nullif(v_line->>'recipe_id', '') is not null
       and coalesce((v_line->>'status')::sale_line_status, 'unlinked') = 'deducted' then
      insert into finished_goods_movements (
        organization_id, recipe_id, movement_type, quantity_delta,
        reference_type, reference_id, performed_by
      )
      values (
        v_org, (v_line->>'recipe_id')::uuid, 'sale_deduction',
        -((v_line->>'quantity')::numeric), 'sale_line', v_line_id, v_user
      );
    end if;
  end loop;

  return v_sale;
end;
$function$

;
CREATE OR REPLACE FUNCTION public.ingest_sale_system(p_org uuid, p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale    uuid;
  v_line    jsonb;
  v_line_id uuid;
begin
  if p_org is null then
    raise exception 'ingest_sale_system: organizzazione mancante' using errcode = 'P0001';
  end if;

  insert into sales (
    organization_id, external_sale_id, external_store_id, source, sold_at, status,
    total_amount, customer_id, notes, created_by
  )
  values (
    p_org,
    p_payload->>'external_sale_id',
    coalesce(p_payload->>'external_store_id', ''),
    p_payload->>'source',
    (p_payload->>'sold_at')::timestamptz,
    coalesce((p_payload->>'status')::sale_status, 'processed'),
    nullif(p_payload->>'total_amount', '')::numeric,
    nullif(p_payload->>'customer_id', '')::uuid,
    nullif(p_payload->>'notes', ''),
    null
  )
  on conflict (organization_id, source, external_store_id, external_sale_id) do nothing
  returning id into v_sale;

  if v_sale is null then
    select id into v_sale from sales
    where organization_id = p_org
      and source = p_payload->>'source'
      and external_store_id = coalesce(p_payload->>'external_store_id', '')
      and external_sale_id = p_payload->>'external_sale_id';
    return v_sale;
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p_payload->'lines', '[]'::jsonb))
  loop
    insert into sale_lines (
      sale_id, organization_id, external_line_id, external_product_ref,
      product_name_snapshot, recipe_id, quantity, unit_price, status, exception, sort_order
    )
    values (
      v_sale, p_org,
      nullif(v_line->>'external_line_id', ''),
      v_line->>'external_product_ref',
      v_line->>'product_name_snapshot',
      nullif(v_line->>'recipe_id', '')::uuid,
      (v_line->>'quantity')::numeric,
      nullif(v_line->>'unit_price', '')::numeric,
      coalesce((v_line->>'status')::sale_line_status, 'unlinked'),
      nullif(v_line->>'exception', ''),
      coalesce((v_line->>'sort_order')::int, 0)
    )
    returning id into v_line_id;

    if nullif(v_line->>'recipe_id', '') is not null
       and coalesce((v_line->>'status')::sale_line_status, 'unlinked') = 'deducted' then
      insert into finished_goods_movements (
        organization_id, recipe_id, movement_type, quantity_delta,
        reference_type, reference_id, performed_by
      )
      values (
        p_org, (v_line->>'recipe_id')::uuid, 'sale_deduction',
        -((v_line->>'quantity')::numeric), 'sale_line', v_line_id, null
      );
    end if;
  end loop;

  return v_sale;
end;
$function$

;
drop trigger if exists trg_recipes_vat_backfill_sale_lines on public.recipes;
drop function if exists public.recipe_vat_backfill_sale_lines();
drop trigger if exists trg_sale_lines_vat_from_recipe on public.sale_lines;
drop function if exists public.sale_line_vat_from_recipe();
alter table public.sale_lines drop column if exists line_amount, drop column if exists vat_source, drop column if exists vat_rate;
