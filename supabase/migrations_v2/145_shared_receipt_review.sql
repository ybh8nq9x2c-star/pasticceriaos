-- Un carico libero può precedere la conferma del fornitore. Il confronto
-- comprende i singoli DDT anche se sommandoli si raggiunge l'ordinato.
begin;

create table public.shared_receipt_decisions (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  marketplace_order_id uuid not null references public.marketplace_orders(id) on delete cascade,
  receipt_id uuid not null references public.purchase_receipts(id) on delete cascade,
  receipt_version text not null,
  checked_by uuid not null,
  checked_at timestamptz not null default now(),
  primary key (marketplace_order_id, receipt_id)
);
alter table public.shared_receipt_decisions enable row level security;
revoke all on public.shared_receipt_decisions from public, anon, authenticated;
grant select on public.shared_receipt_decisions to authenticated;
create policy shared_receipt_read on public.shared_receipt_decisions for select to authenticated
  using (organization_id = public.current_organization_id());

-- La versione comprende anche le singole righe. Non riutilizzare una scelta
-- "altro acquisto" se nel frattempo è cambiato il carico visto nella scheda.
create function public.shared_receipt_candidates(p_order_id uuid)
returns table (receipt_id uuid, receipt_day date, doc_number text, receipt_version text, posted_items jsonb)
language sql stable security invoker set search_path = pg_catalog, public as $$
  with possible as (
    select r.id, coalesce(r.ddt_date,(r.created_at at time zone 'Europe/Rome')::date) as day,
      coalesce(r.ddt_number,d.document_number) as num,
      md5(jsonb_build_array(r.id,r.supplier_id,r.updated_at,r.status,r.source_document_id,
        r.ddt_number,r.ddt_date,
        jsonb_agg(jsonb_build_array(l.id,l.product_id,l.qty_posted,l.qty_received,l.unit,l.lot_number,l.expiry_date,
          l.discrepancy_reason,l.open_reason,l.off_order,l.order_line_item_id,docs.state) order by l.id))::text) as version,
      jsonb_agg(jsonb_build_object('product_id',l.product_id,'name',coalesce(ip.name,l.raw_product_name,'Ingrediente'),
        'qty_posted',l.qty_posted,'unit',l.unit,'finished', r.status='completed'
          and l.qty_received=l.qty_posted and l.order_line_item_id is null and l.discrepancy_reason is null
          and l.open_reason is null and not l.off_order and coalesce(docs.compatible,true),
        'document_type',d.document_type) order by l.sort_order,l.id) as items
    from public.marketplace_orders mo
      join public.suppliers s on s.supplier_org_id=mo.supplier_org_id and s.organization_id=mo.customer_org_id
      join public.purchase_receipts r on r.supplier_id=s.id and r.organization_id=mo.customer_org_id
      join public.purchase_receipt_lines l on l.receipt_id=r.id and l.qty_posted>0
      left join public.ingredient_products ip on ip.id=l.product_id and ip.organization_id=mo.customer_org_id
      left join public.commercial_documents d on d.id=r.source_document_id and d.organization_id=mo.customer_org_id
      -- La 144 rifiuta i documenti collegati ad altri ordini. La stessa
      -- verifica in anteprima evita di offrire un collegamento impossibile.
      left join lateral (
        select bool_and((cd.supplier_id is null or cd.supplier_id=s.id)
          and (cd.marketplace_order_id is null or cd.marketplace_order_id=mo.id)
          and (cd.purchase_order_id is null or exists (select from public.purchase_orders po
            where po.id=cd.purchase_order_id and po.organization_id=mo.customer_org_id and po.marketplace_order_id=mo.id))) as compatible,
          jsonb_agg(jsonb_build_array(cd.id,cd.document_number,cd.supplier_id,cd.marketplace_order_id,cd.purchase_order_id) order by cd.id) as state
        from public.commercial_documents cd
        where cd.organization_id=mo.customer_org_id and cd.id in (
          select r.source_document_id union all
          select dl.document_id from public.document_line_items dl where dl.receipt_line_id=l.id
        )
      ) docs on true
    where mo.id=p_order_id and mo.customer_org_id=public.current_organization_id()
      and mo.status not in ('draft','cancelled')
      and r.mode='bakery' and r.status in ('completed','partial','discrepancy') and r.purchase_order_id is null
      and greatest(r.ddt_date,(r.created_at at time zone 'Europe/Rome')::date,
        (r.completed_at at time zone 'Europe/Rome')::date) >= (mo.created_at at time zone 'Europe/Rome')::date-3
    group by r.id,d.document_number,d.document_type
  )
  select p.id,p.day,p.num,p.version,p.items from possible p
  where not exists (select from public.shared_receipt_decisions a
      where a.marketplace_order_id=p_order_id and a.receipt_id=p.id and a.receipt_version=p.version)
$$;
revoke all on function public.shared_receipt_candidates(uuid) from public,anon;
grant execute on function public.shared_receipt_candidates(uuid) to authenticated;

-- Si confermano solo i carichi visti. Il collegamento riutilizza le quantità
-- registrate e non aggiunge una seconda volta i movimenti.
create function public.review_shared_arrival(p_order_id uuid, p_links jsonb, p_review jsonb, p_receipt_id uuid default null)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  seen jsonb;
  po uuid;
begin
  perform public.assert_org_writer('review_shared_arrival');
  perform 1 from public.marketplace_orders where customer_org_id=org and id=p_order_id for update;
  if not found or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Ordine condiviso non disponibile.' using errcode='P0044';
  end if;
  -- Blocca i carichi mostrati prima del confronto delle versioni. Un'altra
  -- sessione può avere già collegato lo stesso carico allo stesso ordine.
  perform 1 from public.purchase_receipts r where r.organization_id=org
    and (r.id=p_receipt_id or p_review ? r.id::text) order by r.id for update nowait;
  if p_receipt_id is not null and exists (
    select from public.purchase_receipts r join public.purchase_orders p on p.id=r.purchase_order_id
      where r.id=p_receipt_id and r.organization_id=org and p.organization_id=org and p.marketplace_order_id=p_order_id
  ) then
    return public.prepare_shared_arrival(p_order_id,p_links,p_receipt_id);
  end if;
  select coalesce(jsonb_object_agg(c.receipt_id::text,c.receipt_version),'{}'::jsonb) into seen
    from public.shared_receipt_candidates(p_order_id) c
    where p_receipt_id is null or c.receipt_id=p_receipt_id;
  if seen is distinct from p_review or (p_receipt_id is not null and seen='{}'::jsonb) then
    raise exception 'I carichi sono cambiati. Riapri l’ordine e verifica la consegna.' using errcode='P0290';
  end if;
  po := public.prepare_shared_arrival(p_order_id,p_links,p_receipt_id);
  if p_receipt_id is null then
    insert into public.shared_receipt_decisions(organization_id,marketplace_order_id,receipt_id,receipt_version,checked_by)
      select org,p_order_id,x.key::uuid,x.value,auth.uid() from jsonb_each_text(seen) x
      on conflict (marketplace_order_id,receipt_id) do update
        set receipt_version=excluded.receipt_version, checked_by=excluded.checked_by, checked_at=now();
  end if;
  return po;
exception when lock_not_available then
  raise exception 'Un collega sta aggiornando il carico. Riprova dalla scheda.' using errcode='P0290';
end $$;
revoke all on function public.review_shared_arrival(uuid,jsonb,jsonb,uuid) from public,anon;
grant execute on function public.review_shared_arrival(uuid,jsonb,jsonb,uuid) to authenticated;

-- Conserva le regole della 126 fra due ricevimenti diretti. Per il passaggio
-- tra carico libero e ordine condiviso va controllato anche il parziale.
create or replace function public.receipt_repeat_preview(p_supplier uuid,p_day date,p_receipt uuid default null,
  p_number text default null,p_lines jsonb default null) returns jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
  with source_context as (
    select public.current_organization_id() as org,
      coalesce(r.ddt_date,p_day,(now() at time zone 'Europe/Rome')::date) as day,
      nullif(btrim(coalesce(r.ddt_number,p_number)),'') as number,
      coalesce(r.purchase_order_id,(p_lines->0->>'order_id')::uuid) as order_id,
      (p_lines->0->>'marketplace_id')::uuid as marketplace_id,
      nullif(current_setting('bakery.receipt_posting',true),'')::uuid as posting
    from (select 1) dummy left join public.purchase_receipts r
      on r.id=p_receipt and r.organization_id=public.current_organization_id()
  ), context as (
    select sc.*,coalesce(sc.marketplace_id,po.marketplace_order_id) as shared_id
    from source_context sc left join public.purchase_orders po
      on po.id=sc.order_id and po.organization_id=sc.org
  ), pending as materialized (
    select pending.* from context c cross join lateral public.shared_receipt_candidates(c.shared_id) pending
    where c.shared_id is not null
  ), candidates as (
    select 'purchase_receipt' as source, r.id,r.supplier_id,r.purchase_order_id as order_id,
      (select o.marketplace_order_id from public.purchase_orders o where o.id=r.purchase_order_id and o.organization_id=c.org) as shared_id,
      nullif(btrim(r.ddt_number),'') as number,r.ddt_date as day
    from public.purchase_receipts r,context c
    where r.organization_id=c.org and r.id is distinct from p_receipt and r.status<>'cancelled'
      -- L'eventuale decisione è limitata a quel carico e a quell'ordine.
      -- Una versione diversa ricompare tra i candidati da verificare.
      and not (c.shared_id is not null and r.purchase_order_id is null
        and exists(select from public.shared_receipt_decisions sd where sd.receipt_id=r.id and sd.marketplace_order_id=c.shared_id)
        and not exists(select from pending where receipt_id=r.id))
      and (c.order_id is null or r.purchase_order_id is null or
        (r.purchase_order_id<>c.order_id and lower(btrim(r.ddt_number))=lower(c.number) and r.ddt_date=c.day))
      and (r.supplier_id=p_supplier or r.supplier_id is null or p_supplier is null
           or (c.marketplace_id is not null and exists (
             select from public.suppliers a join public.suppliers b on b.organization_id=a.organization_id
             where a.organization_id=c.org and a.id=p_supplier and b.id=r.supplier_id and lower(trim(a.name))=lower(trim(b.name)))))
      and (r.ddt_date is null or r.ddt_date between c.day-3 and c.day+3
        or (c.order_id is null and r.purchase_order_id is not null and
         exists(select from public.purchase_orders p where p.id=r.purchase_order_id and p.marketplace_order_id is not null)))
      and not (coalesce(c.number,'') ~ '^[0-9]+$' and coalesce(btrim(r.ddt_number),'') ~ '^[0-9]+$'
        and ltrim(c.number,'0') <> ltrim(btrim(r.ddt_number),'0'))
    union all
    select 'purchase_order',o.id,o.supplier_id,o.id,o.marketplace_order_id,null,null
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
      and (coalesce(h.day,(m.performed_at at time zone 'Europe/Rome')::date) between c.day-3 and c.day+3
        or (c.order_id is null and c.shared_id is null and h.shared_id is not null and h.supplier_id=p_supplier
          and ((m.performed_at at time zone 'Europe/Rome')::date between c.day-14 and c.day+14
            or (m.performed_at at time zone 'Europe/Rome')::date=(now() at time zone 'Europe/Rome')::date)))
      and (h.supplier_id is not null and p_supplier is not null and (h.number is not null or c.number is not null
        or h.day is not null or h.source='purchase_order' or c.marketplace_id is not null or h.shared_id is not null)
        or coalesce(h.day,(m.performed_at at time zone 'Europe/Rome')::date)=c.day)
  ), totals as (
    select source,id,order_id,shared_id,supplier_id,number,max(business_day) as day,posting,product,sum(qty) as qty
    from posted group by source,id,order_id,shared_id,supplier_id,number,product,grouping sets ((posting),())
  ), history as (
    select source,id,order_id,shared_id,supplier_id,number,max(day) as day,posting,jsonb_object_agg(product,round(qty,4)) as items
    from totals group by source,id,order_id,shared_id,supplier_id,number,posting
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
      -- A quantità diverse e con un altro codice del medesimo fornitore
      -- serve la scelta dell'operatore, mai un secondo ingresso silenzioso.
      or (c.order_id is null and c.shared_id is null and h.shared_id is not null
        and h.supplier_id=p_supplier and b.incoming is not null
        and (h.items ?| array(select jsonb_object_keys(b.incoming)) or h.day=c.day))
      or (h.day=c.day and lower(h.number)=lower(c.number) and b.incoming is not null
          and h.items ?& array(select jsonb_object_keys(b.incoming)))
    union
    select 'purchase_receipt',p.receipt_id,p.doc_number,p.receipt_day,
      jsonb_build_object('version',p.receipt_version),null::uuid
    from pending p, basket b where b.incoming is not null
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

-- Un avviso scomparso dopo il collegamento di un carico invalida la vecchia conferma.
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
  if warning is null and nullif(current_setting('bakery.receipt_review',true),'') is not null then
    raise exception 'Il carico precedente è cambiato. Controlla il residuo prima di confermare.' using errcode='P0290';
  end if;
  if warning is not null and (warning->>'review') is distinct from current_setting('bakery.receipt_review',true) then
    raise exception '%',warning->>'message' using errcode='P0295',detail=warning->>'review';
  end if;
  return new;
end $$;

commit;
