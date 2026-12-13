-- F13. Un confronto per consegne senza ordine. Le quantità dei lotti si
-- sommano per prodotto nell'unità di magazzino. Con un ordine vale il residuo.
begin;
create index if not exists receipt_repeat_supplier on public.purchase_receipts
  (organization_id, supplier_id, ddt_date) where purchase_order_id is null and status <> 'cancelled';

-- p_lines è la proposta della chat. Al momento del carico si leggono invece
-- i movimenti effettivi della transazione, compresi quelli del primo carico parziale.
create function public.receipt_repeat_preview(p_supplier uuid, p_day date, p_receipt uuid default null,
  p_number text default null, p_lines jsonb default null) returns jsonb
language sql stable security invoker set search_path = pg_catalog, public as $$
  with context as (
    select public.current_organization_id() as org, coalesce(p_day, (now() at time zone 'Europe/Rome')::date) as day
  ), candidates as (
    select r.id, r.ddt_number, coalesce(r.ddt_date, (r.created_at at time zone 'Europe/Rome')::date) as day
    from public.purchase_receipts r, context c
    where r.organization_id = c.org and r.supplier_id = p_supplier and r.purchase_order_id is null
      and r.status <> 'cancelled' and r.id is distinct from p_receipt
      -- Due progressivi numerici distinti indicano consegne diverse. Un
      -- suffisso incerto (123-A), una data diversa o un numero assente no.
      and not (coalesce(p_number,'') ~ '^[0-9]+$' and coalesce(r.ddt_number,'') ~ '^[0-9]+$'
               and ltrim(p_number,'0') <> ltrim(r.ddt_number,'0'))
      -- Almeno uno dei due carichi deve avere un documento. Due arrivi
      -- manuali senza DDT possono ripetersi nello stesso turno.
      and (r.ddt_number is not null or r.source_document_id is not null or p_number is not null
           or exists (select from public.purchase_receipts h where h.id = p_receipt and h.source_document_id is not null)
           or exists (select from public.purchase_receipt_lines l where l.receipt_id in (r.id,p_receipt) and l.document_key is not null)
           or (p_lines is not null and p_lines->0->>'source' = 'document'))
      and coalesce(r.ddt_date, (r.created_at at time zone 'Europe/Rome')::date) between c.day - 3 and c.day + 3
  ), posted as (
    select m.reference_id as id, m.ingredient_product_id as product, sum(m.quantity_delta) as quantity
    from public.inventory_movements m, context c
    where m.organization_id = c.org and m.reference_type = 'purchase_receipt' and m.movement_type = 'purchase_receipt'
      and (m.reference_id = p_receipt or m.reference_id in (select id from candidates))
    group by m.reference_id, m.ingredient_product_id
  ), proposed as (
    select product, quantity from posted where id = p_receipt
    union all
    select p.id, round(l.quantity * public.unit_conversion_factor(l.unit, p.unit), 4)
    from jsonb_to_recordset(p_lines) l(product_id uuid, unit public.unit_of_measure, quantity numeric)
    join public.ingredient_products p on p.id = l.product_id
    where p.organization_id = (select org from context) and l.quantity > 0
  ), basket as (
    select jsonb_object_agg(product, round(total,4)) as items from
      (select product, sum(quantity) total from proposed group by product) t
  ), matches as (
    select r.* from candidates r join posted m on m.id = r.id
    group by r.id, r.ddt_number, r.day
    having jsonb_object_agg(m.product, round(m.quantity,4)) = (select items from basket)
  )
  select jsonb_build_object(
    'review', md5(jsonb_build_array(c.org,p_supplier,
      case when current_setting('bakery.review_new', true) = '1' then null else p_receipt end,
      nullif(btrim(p_number),''),c.day,b.items,
      (select jsonb_agg(jsonb_build_array(id,ddt_number,day) order by id) from matches))::text),
    'message', format('Possibile doppione. Il %s hai già registrato gli stessi prodotti e le stesse quantità per questo fornitore%s. Conferma solo se è un’altra consegna.',
        to_char(m.day, 'DD/MM/YYYY'), case when m.ddt_number is null then '' else ' (DDT ' || m.ddt_number || ')' end))
  from matches m, context c, basket b order by m.day desc, m.id limit 1
$$;
revoke all on function public.receipt_repeat_preview(uuid,date,uuid,text,jsonb) from public, anon;
grant execute on function public.receipt_repeat_preview(uuid,date,uuid,text,jsonb) to authenticated;

-- L'aggiornamento dello stato in post_receipt_lines è ancora nella transazione
-- dei movimenti. Un conflitto annulla anche la proiezione, i lotti e la chiave.
create function public.check_receipt_repeat() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare warning jsonb;
begin
  if new.organization_id is distinct from public.current_organization_id() then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('receipt-repeat:' || new.supplier_id::text,0));
  select public.receipt_repeat_preview(new.supplier_id, new.ddt_date, new.id, new.ddt_number, null) into warning;
  if warning is not null and (warning->>'review') is distinct from current_setting('bakery.receipt_review', true) then
    raise exception '%', warning->>'message' using errcode = 'P0295', detail = warning->>'review';
  end if;
  return new;
end $$;
revoke all on function public.check_receipt_repeat() from public, anon, authenticated;
create trigger check_receipt_repeat after update of status on public.purchase_receipts
  for each row when (new.purchase_order_id is null and new.supplier_id is not null
    and new.status in ('partial','completed','discrepancy'))
  execute function public.check_receipt_repeat();

-- La conferma vale solo per la chiamata e la fotografia dei carichi già visti.
-- Le due RPC originarie continuano a controllare ruolo, organizzazione e replay.
create function public.complete_distinct_receipt(p_receipt_id uuid, p_review text, p_new boolean default false) returns public.receipt_status
language plpgsql security invoker set search_path = pg_catalog, public as $$
declare result public.receipt_status;
begin
  perform set_config('bakery.receipt_review',p_review,true);
  perform set_config('bakery.review_new',case when p_new then '1' else '0' end,true);
  result := public.complete_purchase_receipt(p_receipt_id);
  perform set_config('bakery.review_new','0',true);
  perform set_config('bakery.receipt_review','',true);
  return result;
end $$;
create function public.receive_distinct_delivery_note(p_command jsonb, p_review text, p_request_key uuid default null)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare result jsonb;
begin
  perform set_config('bakery.receipt_review',p_review,true);
  perform set_config('bakery.review_new',case when p_command->>'receipt_id' is null then '1' else '0' end,true);
  result := public.receive_delivery_note(p_command,p_request_key);
  perform set_config('bakery.review_new','0',true);
  perform set_config('bakery.receipt_review','',true);
  return result;
end $$;
revoke all on function public.complete_distinct_receipt(uuid,text,boolean), public.receive_distinct_delivery_note(jsonb,text,uuid) from public, anon;
grant execute on function public.complete_distinct_receipt(uuid,text,boolean), public.receive_distinct_delivery_note(jsonb,text,uuid) to authenticated;
commit;
