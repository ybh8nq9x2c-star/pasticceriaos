-- =============================================================================
-- 107_sales_vat.sql — IVA sulle vendite: aliquota e importo sulla riga di scontrino.
--
--   • vat_rate    aliquota della riga. La comunica la cassa (vat_source 'pos') o,
--                 se non la comunica, la mette il trigger dalla ricetta collegata
--                 ('recipe'). null = non nota: la riga resta FUORI dall'IVA e viene
--                 dichiarata, mai un'aliquota presunta.
--   • line_amount importo della riga IVA inclusa, com'è allo scontrino (quantità
--                 della cassa × prezzo unitario). Serve perché `quantity` è in
--                 PORZIONI (unità della cassa × portions_per_unit) mentre
--                 `unit_price` è per unità della cassa: il loro prodotto non è
--                 l'importo quando una unità vale più porzioni.
-- Lo stesso prodotto può avere aliquote diverse (asporto / consumo sul posto): per
-- questo l'aliquota della cassa vince su quella della ricetta, e il riepilogo dice
-- quanta parte delle vendite usa l'aliquota della ricetta.
-- =============================================================================

alter table public.sale_lines
  add column if not exists vat_rate numeric(5,2)
    constraint sale_lines_vat_rate_check check (vat_rate is null or (vat_rate >= 0 and vat_rate <= 100)),
  add column if not exists vat_source text
    constraint sale_lines_vat_source_check check (vat_source is null or vat_source in ('pos', 'recipe', 'manual')),
  add column if not exists line_amount numeric(12,2)
    constraint sale_lines_line_amount_check check (line_amount is null or line_amount >= 0);
comment on column public.sale_lines.vat_rate is 'Aliquota IVA della riga; null = non nota (riga fuori dal riepilogo IVA, dichiarata).';
comment on column public.sale_lines.vat_source is 'Da dove viene l''aliquota: pos (cassa), recipe (ricetta collegata), manual.';
comment on column public.sale_lines.line_amount is 'Importo della riga IVA inclusa com''è allo scontrino; null = non noto.';

-- Aliquota dalla ricetta quando la sorgente non la comunica (nuova riga o riga collegata dopo).
create or replace function public.sale_line_vat_from_recipe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rate numeric;
begin
  if new.vat_rate is null and new.recipe_id is not null then
    select r.vat_rate into v_rate from recipes r where r.id = new.recipe_id;
    if v_rate is not null then
      new.vat_rate := v_rate;
      new.vat_source := 'recipe';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sale_lines_vat_from_recipe on public.sale_lines;
create trigger trg_sale_lines_vat_from_recipe
  before insert or update of recipe_id on public.sale_lines
  for each row execute function public.sale_line_vat_from_recipe();

-- Quando una ricetta riceve la sua PRIMA aliquota, le righe già vendute che non ne
-- avevano una la prendono. Un cambio successivo (10 → 22) NON riscrive lo storico.
create or replace function public.recipe_vat_backfill_sale_lines()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.vat_rate is null and new.vat_rate is not null then
    update sale_lines set vat_rate = new.vat_rate, vat_source = 'recipe'
    where recipe_id = new.id and vat_rate is null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_recipes_vat_backfill_sale_lines on public.recipes;
create trigger trg_recipes_vat_backfill_sale_lines
  after update of vat_rate on public.recipes
  for each row execute function public.recipe_vat_backfill_sale_lines();

-- Importo delle righe già registrate: quantità in unità della cassa × prezzo.
-- Si accetta SOLO se le righe dello scontrino ricostruiscono il totale (± 1 cent
-- a riga) o se lo scontrino non ha totale; altrimenti resta null e si dichiara.
with computed as (
  select sl.id, sl.sale_id,
    round(sl.quantity / greatest(coalesce(pm.portions_per_unit, 1), 1) * sl.unit_price, 2) as amount
  from sale_lines sl
  join sales sa on sa.id = sl.sale_id
  left join product_mappings pm
    on pm.organization_id = sl.organization_id and pm.source = sa.source
   and pm.external_product_ref = lower(trim(sl.external_product_ref))
  where sl.line_amount is null and sl.unit_price is not null
), per_sale as (
  select c.sale_id, sum(c.amount) as lines_total, count(*) as priced,
    (select count(*) from sale_lines x where x.sale_id = c.sale_id) as all_lines
  from computed c group by c.sale_id
)
update sale_lines sl
set line_amount = c.amount
from computed c
join per_sale p on p.sale_id = c.sale_id
join sales sa on sa.id = c.sale_id
where sl.id = c.id
  and p.priced = p.all_lines
  and (sa.total_amount is null or abs(p.lines_total - sa.total_amount) <= 0.01 * p.all_lines);

-- Aliquota delle righe già collegate a una ricetta che ha un'aliquota (nessuna, al primo rilascio).
update sale_lines sl set vat_rate = r.vat_rate, vat_source = 'recipe'
from recipes r where r.id = sl.recipe_id and sl.vat_rate is null and r.vat_rate is not null;

-- ── Ingestione: stesse funzioni della 090, con aliquota e importo di riga ─────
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
      product_name_snapshot, recipe_id, quantity, unit_price, status, exception, sort_order,
      vat_rate, vat_source, line_amount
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
      coalesce((v_line->>'sort_order')::int, 0),
      -- 107: aliquota comunicata dalla sorgente (cassa); se manca la mette il trigger dalla ricetta.
      nullif(v_line->>'vat_rate', '')::numeric,
      case when nullif(v_line->>'vat_rate', '') is not null then coalesce(nullif(v_line->>'vat_source', ''), 'pos') end,
      nullif(v_line->>'line_amount', '')::numeric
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
$function$;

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
      product_name_snapshot, recipe_id, quantity, unit_price, status, exception, sort_order,
      vat_rate, vat_source, line_amount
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
      coalesce((v_line->>'sort_order')::int, 0),
      -- 107: aliquota comunicata dalla sorgente (cassa); se manca la mette il trigger dalla ricetta.
      nullif(v_line->>'vat_rate', '')::numeric,
      case when nullif(v_line->>'vat_rate', '') is not null then coalesce(nullif(v_line->>'vat_source', ''), 'pos') end,
      nullif(v_line->>'line_amount', '')::numeric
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
$function$;
