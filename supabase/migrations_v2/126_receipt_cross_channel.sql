-- Un carico coincide con una conferma, anche se più consegne usano lo stesso
-- ricevimento d'ordine. Il registro conserva l'identità della conferma senza
-- copiare quantità o saldi. I dati precedenti si raggruppano per istante.
begin;
alter table public.inventory_movements add column receipt_posting_id uuid;
create index receipt_movements_source on public.inventory_movements
  (organization_id, reference_type, reference_id, receipt_posting_id)
  where movement_type='purchase_receipt';

create function public.tag_receipt_posting() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
  new.receipt_posting_id := coalesce(nullif(current_setting('bakery.receipt_posting',true),'')::uuid,gen_random_uuid());
  perform set_config('bakery.receipt_posting',new.receipt_posting_id::text,true);
  return new;
end $$;
revoke all on function public.tag_receipt_posting() from public,anon,authenticated;
create trigger tag_receipt_posting before insert on public.inventory_movements
  for each row when (new.movement_type='purchase_receipt' and new.reference_type in ('purchase_receipt','purchase_order'))
  execute function public.tag_receipt_posting();

-- Anteprima da app/chat e ricontrollo sui movimenti della transazione.
-- Due ordini indipendenti possono ricevere gli stessi articoli nello stesso
-- giorno. In quel caso serve anche un'identità documentale comune. Tra un
-- ordine e un carico libero o marketplace si verificano anche le quantità.
create or replace function public.receipt_repeat_preview(p_supplier uuid,p_day date,p_receipt uuid default null,
  p_number text default null,p_lines jsonb default null) returns jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
  with context as (
    select public.current_organization_id() as org,
      coalesce(r.ddt_date,p_day,(now() at time zone 'Europe/Rome')::date) as day,
      nullif(btrim(coalesce(r.ddt_number,p_number)),'') as number,
      coalesce(r.purchase_order_id,(p_lines->0->>'order_id')::uuid) as order_id,
      (p_lines->0->>'marketplace_id')::uuid as marketplace_id,
      nullif(current_setting('bakery.receipt_posting',true),'')::uuid as posting
    from (select 1) dummy left join public.purchase_receipts r
      on r.id=p_receipt and r.organization_id=public.current_organization_id()
  ), candidates as (
    select 'purchase_receipt' as source, r.id,r.supplier_id,r.purchase_order_id as order_id,
      nullif(btrim(r.ddt_number),'') as number,r.ddt_date as day
    from public.purchase_receipts r,context c
    where r.organization_id=c.org and r.id is distinct from p_receipt and r.status<>'cancelled'
      and (c.order_id is null or r.purchase_order_id is null or
        (r.purchase_order_id<>c.order_id and lower(btrim(r.ddt_number))=lower(c.number) and r.ddt_date=c.day))
      and (r.supplier_id=p_supplier or r.supplier_id is null or p_supplier is null
           or (c.marketplace_id is not null and exists (
             select from public.suppliers a join public.suppliers b on b.organization_id=a.organization_id
             where a.organization_id=c.org and a.id=p_supplier and b.id=r.supplier_id and lower(trim(a.name))=lower(trim(b.name)))))
      and (r.ddt_date is null or r.ddt_date between c.day-3 and c.day+3)
      and not (coalesce(c.number,'') ~ '^[0-9]+$' and coalesce(btrim(r.ddt_number),'') ~ '^[0-9]+$'
        and ltrim(c.number,'0') <> ltrim(btrim(r.ddt_number),'0'))
    union all
    select 'purchase_order',o.id,o.supplier_id,o.id,null,null
    from public.purchase_orders o,context c
    where o.organization_id=c.org and o.marketplace_order_id is not null and o.status='received'
      and c.marketplace_id is null
      and (o.supplier_id=p_supplier or p_supplier is null or exists (
        select from public.suppliers a join public.suppliers b on b.organization_id=a.organization_id
        where a.organization_id=c.org and a.id=p_supplier and b.id=o.supplier_id and lower(trim(a.name))=lower(trim(b.name))))
  ), posted as (
    select h.*, coalesce(h.day,(m.performed_at at time zone 'Europe/Rome')::date) as business_day,
      coalesce(m.receipt_posting_id::text,extract(epoch from m.performed_at)::text) as posting,
      m.ingredient_product_id as product, m.quantity_delta as qty
    from context c cross join candidates h join public.inventory_movements m
      on m.reference_id=h.id and m.reference_type=h.source and m.movement_type='purchase_receipt'
    where m.organization_id=c.org
      and coalesce(h.day,(m.performed_at at time zone 'Europe/Rome')::date) between c.day-3 and c.day+3
      and (h.supplier_id is not null and p_supplier is not null and (h.number is not null or c.number is not null
        or h.day is not null or h.source='purchase_order' or c.marketplace_id is not null)
        or coalesce(h.day,(m.performed_at at time zone 'Europe/Rome')::date)=c.day)
  ), totals as (
    select source,id,order_id,number,max(business_day) as day,posting,product,sum(qty) as qty
    from posted group by source,id,order_id,number,product,grouping sets ((posting),())
  ), history as (
    select source,id,order_id,number,max(day) as day,posting,jsonb_object_agg(product,round(qty,4)) as items
    from totals group by source,id,order_id,number,posting
  ), proposed as (
    select p.id as product,round(l.quantity*public.unit_conversion_factor(l.unit,p.unit),4) as qty
    from jsonb_to_recordset(p_lines) l(product_id uuid,unit public.unit_of_measure,quantity numeric)
    join public.ingredient_products p on p.id=l.product_id
    where p.organization_id=(select org from context) and l.quantity>0
  ), combined as (
    select * from proposed
    union all
    select m.ingredient_product_id,m.quantity_delta from public.inventory_movements m,context c
    where m.organization_id=c.org and m.reference_type='purchase_receipt' and m.reference_id=p_receipt
      and m.movement_type='purchase_receipt' and (c.posting is null or m.receipt_posting_id is distinct from c.posting)
  ), basket as (
    select (select jsonb_object_agg(product,round(qty,4)) from (select product,sum(qty) qty from proposed group by product) t) as incoming,
           (select jsonb_object_agg(product,round(qty,4)) from (select product,sum(qty) qty from combined group by product) t) as total
  ), matches as (
    select distinct h.source,h.id,h.number,h.day,h.items,h.order_id
    from history h,context c,basket b
    where h.items in (b.incoming,b.total)
      or (h.day=c.day and h.items @> b.incoming)
      or (h.day=c.day and lower(h.number)=lower(c.number) and b.incoming is not null
          and h.items ?& array(select jsonb_object_keys(b.incoming)))
  )
  select jsonb_build_object(
    'review',md5(jsonb_build_array(c.org,coalesce(c.marketplace_id,p_supplier),c.order_id,
      case when current_setting('bakery.review_new',true)='1' then null else p_receipt end,
      c.number,c.day,b.incoming,b.total,
      (select jsonb_agg(to_jsonb(x) order by x.id,x.day,x.items) from matches x))::text),
    'message',format('Possibile doppione. Il %s risulta già un carico%s%s. Verifica le quantità e conferma solo se è un’altra consegna.',
      to_char(m.day,'DD/MM/YYYY'),case when m.source='purchase_order' then ' dal marketplace'
        when m.order_id is not null then ' su ordine' else ' senza ordine' end,
      case when m.number is null then '' else ' (DDT '||m.number||')' end))
  from matches m,context c,basket b order by m.day desc,m.id limit 1
$$;

-- Le due funzioni di carico scrivono lo stato dopo i movimenti. Il controllo
-- annulla l'intera transazione se manca la conferma o ne sono cambiati i dati.
create or replace function public.check_receipt_repeat() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  posting uuid:=nullif(current_setting('bakery.receipt_posting',true),'')::uuid;
  marketplace uuid;
  receipt uuid;
  lines jsonb;
  warning jsonb;
begin
  if posting is null or new.organization_id is distinct from public.current_organization_id() then return new; end if;
  if tg_table_name='purchase_orders' then marketplace:=new.marketplace_order_id;
  else receipt:=new.id; end if;
  select jsonb_agg(jsonb_build_object('product_id',m.ingredient_product_id,'unit',m.unit,
    'quantity',m.quantity_delta,'marketplace_id',marketplace)) into lines
  from public.inventory_movements m
  where m.organization_id=new.organization_id and m.receipt_posting_id=posting
    and m.reference_id=new.id and m.movement_type='purchase_receipt'
    and m.reference_type=case when marketplace is null then 'purchase_receipt' else 'purchase_order' end;
  if lines is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('receipt-repeat:'||new.organization_id::text,0));
  warning:=public.receipt_repeat_preview(new.supplier_id,null,receipt,null,lines);
  perform set_config('bakery.receipt_posting','',true);
  if warning is not null and (warning->>'review') is distinct from current_setting('bakery.receipt_review',true) then
    raise exception '%',warning->>'message' using errcode='P0295',detail=warning->>'review';
  end if;
  return new;
end $$;
drop trigger check_receipt_repeat on public.purchase_receipts;
create trigger check_receipt_repeat after update of status on public.purchase_receipts
  for each row when (new.status in ('partial','completed','discrepancy'))
  execute function public.check_receipt_repeat();
create trigger check_marketplace_repeat after update of status on public.purchase_orders
  for each row when (new.marketplace_order_id is not null and new.status='received')
  execute function public.check_receipt_repeat();

create function public.receive_distinct_marketplace_order(p_order_id uuid,p_review text) returns uuid
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result uuid;
begin
  perform set_config('bakery.receipt_review',p_review,true);
  result:=public.receive_marketplace_order(p_order_id);
  perform set_config('bakery.receipt_review','',true);
  return result;
end $$;
revoke all on function public.receive_distinct_marketplace_order(uuid,text) from public,anon;
grant execute on function public.receive_distinct_marketplace_order(uuid,text) to authenticated;

-- «Ricevuto tutto» prepara e contabilizza il residuo in una sola transazione.
-- Una bozza compilata da una persona si controlla riga per riga. Anche un
-- rifiuto per possibile doppione deve lasciare la bozza esattamente com'era.
create function public.receive_in_full(p_order_id uuid default null, p_receipt_id uuid default null,
  p_review text default null) returns public.receipt_status
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org uuid := public.current_organization_id();
  rid uuid := p_receipt_id;
  po uuid;
  created boolean := false;
  needs_review constant text := 'Questo ricevimento ha righe da verificare. Controlla le quantità riga per riga prima di registrare il carico.';
begin
  perform public.assert_org_writer('receive_in_full');
  if org is null or auth.uid() is null or num_nonnulls(p_order_id,p_receipt_id)<>1 then
    raise exception 'Indica un ordine o un ricevimento.' using errcode='P0042';
  end if;
  if p_order_id is not null then
    -- Stesso lock di open_receipt_for_order. Su una sessione esistente
    -- si blocca il ricevimento prima dell'ordine, come in post_receipt_lines.
    perform pg_advisory_xact_lock(hashtextextended('open_receipt:'||p_order_id::text,0));
    select id into rid from public.purchase_receipts
      where organization_id=org and purchase_order_id=p_order_id and status in ('draft','expected','partial')
      for update;
    if not found then
      rid := public.open_receipt_for_order(p_order_id);
      created := true;
    end if;
  end if;
  select purchase_order_id into po from public.purchase_receipts
    where id=rid and organization_id=org and status in ('draft','expected','partial') for update;
  if not found then raise exception 'Ricevimento non disponibile.' using errcode='P0044'; end if;
  if po is not null then
    perform 1 from public.purchase_orders where id=po and organization_id=org for update;
    if not found then raise exception 'Ordine non disponibile.' using errcode='P0044'; end if;
    perform 1 from public.order_line_items where purchase_order_id=po for update;
  end if;
  perform 1 from public.purchase_receipt_lines where receipt_id=rid for update;

  if exists (
    select from public.purchase_receipt_lines l
    left join public.order_line_items o on o.id=l.order_line_item_id and o.purchase_order_id=po
    where l.receipt_id=rid and (
      l.qty_received<>l.qty_posted or l.product_id is null or l.discrepancy_reason is not null
      or l.line_status='discrepancy' or l.qty_expected is null or l.qty_expected<l.qty_posted
      or (po is not null and (
        o.id is null or l.off_order or l.product_id<>o.ingredient_product_id or l.unit<>o.unit
        or l.qty_expected-l.qty_posted<>o.quantity_ordered-coalesce(o.quantity_received,0)
        or (l.qty_expected>l.qty_posted and (l.document_key is not null or l.open_reason is not null
            or l.lot_number is not null or l.expiry_date is not null))
      ))
    )
  ) or exists (
    -- Una sola riga semplice per ogni residuo. Mai ripartire lotti o DDT
    -- in automatico, né completare un ordine con una riga cancellata.
    select from public.order_line_items o
    left join public.purchase_receipt_lines l on l.order_line_item_id=o.id and l.receipt_id=rid
    where o.purchase_order_id=po and o.quantity_ordered>coalesce(o.quantity_received,0)
    group by o.id having count(l.id)<>1
  ) then
    raise exception '%',needs_review using errcode='P0296';
  end if;
  update public.purchase_receipt_lines set qty_received=qty_expected, line_status='received'
    where receipt_id=rid and qty_expected>qty_posted;
  if not found then raise exception 'Nessuna quantità ancora da ricevere.' using errcode='P0041'; end if;
  -- Se l'apertura viene annullata da P0295 l'id cambierà al secondo tap.
  -- La conferma è vincolata all'ordine e alle quantità, come nell'anteprima.
  return public.complete_distinct_receipt(rid,coalesce(p_review,''),created);
end $$;
revoke all on function public.receive_in_full(uuid,uuid,text) from public,anon;
grant execute on function public.receive_in_full(uuid,uuid,text) to authenticated;
commit;
