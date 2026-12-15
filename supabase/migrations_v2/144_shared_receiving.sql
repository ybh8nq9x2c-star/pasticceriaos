-- Un ordine condiviso può arrivare prima che il fornitore lo segni consegnato.
-- Il cliente conferma i collegamenti con il suo catalogo. Il carico resta di
-- competenza del motore dei ricevimenti, anche per consegne in più riprese.
begin;

alter table public.order_line_items
  add column marketplace_order_line_id uuid unique references public.marketplace_order_lines(id);
comment on column public.order_line_items.marketplace_order_line_id is
  'Riga condivisa che il cliente ha associato a questo ingrediente. I carichi integrali storici restano senza questo riferimento.';

-- L'identità stabile di un articolo del catalogo condiviso è il suo id.
-- Gli abbinamenti da codice o descrizione sui DDT restano indipendenti.
create table public.shared_item_links (
  organization_id uuid not null,
  supplier_id uuid not null,
  catalog_item_id uuid not null references public.supplier_catalog_items(id) on delete cascade,
  ingredient_product_id uuid not null,
  verified_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, supplier_id, catalog_item_id),
  foreign key (organization_id, supplier_id) references public.suppliers(organization_id, id) on delete cascade,
  foreign key (organization_id, ingredient_product_id) references public.ingredient_products(organization_id, id) on delete cascade
);
alter table public.shared_item_links enable row level security;
revoke all on public.shared_item_links from public, anon, authenticated;
grant select on public.shared_item_links to authenticated;
create policy shared_item_links_read on public.shared_item_links
  for select to authenticated using (organization_id = public.current_organization_id());

-- Le righe di uno specchio non sono una bozza locale modificabile. Il
-- riferimento all'ordine condiviso non deve essere falsificabile dal client.
create function public.guard_shared_purchase() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  if tg_table_name = 'purchase_orders' then
    if public.is_direct_client_write() and
       ((tg_op <> 'DELETE' and new.marketplace_order_id is not null)
        or (tg_op <> 'INSERT' and old.marketplace_order_id is not null)) then
      raise exception 'Modifica questo ordine dalla scheda condivisa.' using errcode = 'P0051';
    end if;
    if tg_op = 'UPDATE' and old.marketplace_order_id is not null and new.status='cancelled'
       and old.status <> 'cancelled' and not exists (
         select from public.marketplace_orders m
          where m.id = old.marketplace_order_id and m.customer_org_id = old.organization_id and m.status='cancelled'
       ) then
      raise exception 'Annulla l’ordine dalla scheda condivisa.' using errcode = 'P0040';
    end if;
  elsif public.is_direct_client_write() and (
    (tg_op <> 'DELETE' and (new.marketplace_order_line_id is not null or exists (
      select from public.purchase_orders where id = new.purchase_order_id and marketplace_order_id is not null)))
    or (tg_op <> 'INSERT' and (old.marketplace_order_line_id is not null or exists (
      select from public.purchase_orders where id = old.purchase_order_id and marketplace_order_id is not null)))
  ) then
    raise exception 'Le quantità di questo ordine si aggiornano dal ricevimento.' using errcode = 'P0051';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function public.guard_shared_purchase() from public, anon, authenticated;
create trigger zz_shared_purchase before insert or update or delete on public.purchase_orders
  for each row execute function public.guard_shared_purchase();
create trigger zz_shared_lines before insert or update or delete on public.order_line_items
  for each row execute function public.guard_shared_purchase();

-- La ricezione non cambia lo stato dichiarato dal fornitore. In direzione
-- opposta l'annullamento è possibile solo prima del primo carico. Il lock
-- dell'ordine locale serializza il controllo con post_receipt_lines.
create function public.cancel_shared_purchase() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  po public.purchase_orders%rowtype;
begin
  select * into po from public.purchase_orders
    where marketplace_order_id = new.id and organization_id = new.customer_org_id for update;
  if not found or po.status='cancelled' then return new; end if;
  if po.status in ('partial','received') or exists (
    select from public.order_line_items where purchase_order_id=po.id and quantity_received > 0
  ) then
    raise exception 'Merce già ricevuta, anche solo in parte. Non puoi annullare questo ordine.' using errcode='P0040';
  end if;
  -- Chi sta registrando un arrivo blocca prima il ricevimento e poi l'ordine.
  -- Evitiamo di attendere in ordine inverso e di perdere una bozza compilata.
  perform 1 from public.purchase_receipts where purchase_order_id=po.id and status <> 'cancelled' for update nowait;
  perform 1 from public.purchase_receipts r join public.purchase_receipt_lines l on l.receipt_id=r.id
    where r.purchase_order_id=po.id and r.status<>'cancelled' order by l.id for update of l nowait;
  if exists (select from public.purchase_receipts r join public.purchase_receipt_lines l on l.receipt_id=r.id
              where r.purchase_order_id=po.id and r.status<>'cancelled' and (l.qty_received>0 or l.qty_posted>0)) then
    raise exception 'È in corso un ricevimento. Verifica le quantità prima di annullare.' using errcode='P0040';
  end if;
  update public.purchase_receipts set status='cancelled', updated_at=now()
    where purchase_order_id=po.id and status in ('draft','expected');
  update public.purchase_orders set status='cancelled' where id=po.id;
  insert into public.order_status_history(purchase_order_id,from_status,to_status,changed_by,notes)
    values (po.id,po.status,'cancelled',null,'Ordine condiviso annullato prima del carico.');
  return new;
exception when lock_not_available then
  raise exception 'Ricevimento in corso. Controlla l’ordine e riprova.' using errcode='P0290';
end $$;
revoke all on function public.cancel_shared_purchase() from public, anon, authenticated;
create trigger cancel_shared_purchase after update of status on public.marketplace_orders
  for each row when (new.status='cancelled' and old.status<>new.status)
  execute function public.cancel_shared_purchase();

-- Una mappa completa, anche quando la proposta proviene da un ordine precedente.
-- La stessa conferma ripetuta non cambia le preferenze più recenti.
create function public.prepare_shared_receipt(p_order_id uuid, p_links jsonb)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  mo public.marketplace_orders%rowtype;
  po public.purchase_orders%rowtype;
  sup uuid;
  cnt integer;
  start_status public.order_status;
  line record;
begin
  perform public.assert_org_writer('prepare_shared_receipt');
  select * into mo from public.marketplace_orders where id=p_order_id and customer_org_id=org for update;
  if not found or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Ordine condiviso non trovato.' using errcode='P0044';
  end if;
  if mo.status in ('draft','cancelled') or mo.submitted_at is null then
    raise exception 'Questo ordine non è stato inviato o è stato annullato.' using errcode='P0040';
  end if;
  if jsonb_typeof(p_links) is distinct from 'object' then
    raise exception 'Conferma gli ingredienti dell’ordine.' using errcode='P0042';
  end if;
  select * into po from public.purchase_orders where marketplace_order_id=mo.id;
  if found then
    if po.organization_id is distinct from org or po.status='cancelled' then
      raise exception 'Ordine non disponibile.' using errcode='P0040';
    end if;
    if p_links is distinct from (
      select jsonb_object_agg(o.marketplace_order_line_id::text,o.ingredient_product_id)
        from public.order_line_items o where o.purchase_order_id=po.id and o.marketplace_order_line_id is not null
    ) then
      raise exception 'L’ordine è già stato preparato. Rileggi gli ingredienti prima di continuare.' using errcode='P0290';
    end if;
    return po.id;
  end if;
  select id into sup from public.suppliers where organization_id=org and supplier_org_id=mo.supplier_org_id
    and is_active for update;
  if not found then
    raise exception 'Verifica il fornitore collegato prima di ricevere questo ordine.' using errcode='P0044';
  end if;
  perform 1 from public.marketplace_order_lines where order_id=mo.id order by id for update;
  get diagnostics cnt = row_count;
  if cnt=0 or cnt<>(select count(*) from jsonb_object_keys(p_links)) or exists (
    select from public.marketplace_order_lines ml where ml.order_id=mo.id and p_links->>ml.id::text is null
  ) or exists (
    select from public.marketplace_order_lines ml where ml.order_id=mo.id and ml.catalog_item_id is not null
      group by ml.catalog_item_id having count(distinct p_links->>ml.id::text)>1
  ) then
    raise exception 'Scegli un ingrediente per ciascun articolo dell’ordine.' using errcode='P0042';
  end if;
  start_status := case when mo.status='submitted' then 'sent'::public.order_status else 'confirmed'::public.order_status end;
  insert into public.purchase_orders
    (organization_id,supplier_id,status,order_date,marketplace_order_id,created_by,sent_at,notes)
    values (org,sup,start_status,(mo.submitted_at at time zone 'Europe/Rome')::date,mo.id,auth.uid(),mo.submitted_at,
            'Ordine condiviso '||left(mo.id::text,8)) returning * into po;
  insert into public.order_status_history(purchase_order_id,from_status,to_status,changed_by,notes)
    values (po.id,null,po.status,auth.uid(),'Collegamenti confermati. Nessun carico registrato.');
  for line in
    select ml.*, ip.id as product, ip.unit as product_unit
      from public.marketplace_order_lines ml
      join public.ingredient_products ip on ip.id=(p_links->>ml.id::text)::uuid
        and ip.organization_id=org and ip.is_active
     where ml.order_id=mo.id order by ip.id,ml.id for share of ip
  loop
    if line.quantity<>round(line.quantity,4) or line.quantity<=0
       or public.unit_conversion_factor(line.unit,line.product_unit) is null
       or round(line.quantity*public.unit_conversion_factor(line.unit,line.product_unit),4)<=0 then
      raise exception 'Verifica quantità e unità di «%».',line.name_snapshot using errcode='P0212';
    end if;
    insert into public.order_line_items
      (purchase_order_id,marketplace_order_line_id,ingredient_product_id,quantity_ordered,quantity_received,unit,unit_price_snapshot)
      values (po.id,line.id,line.product,line.quantity,0,line.unit,line.unit_price_snapshot);
    if line.catalog_item_id is not null then
      if not exists(select from public.supplier_catalog_items where id=line.catalog_item_id and supplier_org_id=mo.supplier_org_id) then
        raise exception 'Articolo estraneo al fornitore dell’ordine.' using errcode='P0045';
      end if;
      insert into public.shared_item_links(organization_id,supplier_id,catalog_item_id,ingredient_product_id,verified_by)
        values (org,sup,line.catalog_item_id,line.product,auth.uid())
        on conflict (organization_id,supplier_id,catalog_item_id) do update
          set ingredient_product_id=excluded.ingredient_product_id, verified_by=excluded.verified_by, updated_at=now();
    end if;
    cnt := cnt-1;
  end loop;
  if cnt<>0 then
    raise exception 'Verifica gli ingredienti scelti per questo ordine.' using errcode='P0045';
  end if;
  update public.commercial_documents set purchase_order_id=po.id
    where organization_id=org and marketplace_order_id=mo.id and purchase_order_id is null
      and (supplier_id is null or supplier_id=sup);
  return po.id;
exception when invalid_text_representation then
  raise exception 'Verifica gli ingredienti scelti per questo ordine.' using errcode='P0042';
end $$;
revoke all on function public.prepare_shared_receipt(uuid,jsonb) from public, anon;
grant execute on function public.prepare_shared_receipt(uuid,jsonb) to authenticated;

-- Il carico libero è già contabilizzato. Si riconcilia l'intero ricevimento
-- con il residuo dell'ordine. Nessuna riscrittura di lotti, prezzi o movimenti.
create function public.link_shared_receipt(p_order_id uuid, p_receipt_id uuid)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  mo public.marketplace_orders%rowtype;
  po public.purchase_orders%rowtype;
  r public.purchase_receipts%rowtype;
  active_id uuid;
  target public.order_line_items%rowtype;
  part record;
  increment_ numeric;
  remaining numeric;
  next_status public.order_status;
  doc_ids uuid[];
  stale constant text := 'C’è un ricevimento in corso. Controlla le righe dell’ordine prima di collegare la consegna.';
begin
  perform public.assert_org_writer('link_shared_receipt');
  select * into mo from public.marketplace_orders where id=p_order_id and customer_org_id=org for update;
  if not found or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Ordine condiviso non trovato.' using errcode='P0044';
  end if;
  if mo.status in ('draft','cancelled') then
    raise exception 'Ordine non disponibile.' using errcode='P0040';
  end if;
  select * into po from public.purchase_orders where organization_id=org and marketplace_order_id=mo.id;
  if not found then
    raise exception 'Prima di collegare il carico, conferma gli ingredienti dell’ordine.' using errcode='P0044';
  end if;
  -- Stesso ordine dei lock di open_receipt_for_order e post_receipt_lines.
  perform pg_advisory_xact_lock(hashtextextended('open_receipt:'||po.id::text,0));
  select * into r from public.purchase_receipts where id=p_receipt_id and organization_id=org for update;
  if not found or r.supplier_id is distinct from po.supplier_id or r.mode<>'bakery' or r.status='cancelled' then
    raise exception 'Il carico non appartiene a questo fornitore o è stato annullato.' using errcode='P0044';
  end if;
  if r.purchase_order_id=po.id then return po.id; end if;
  if r.purchase_order_id is not null or r.status<>'completed' then
    raise exception 'Scegli una consegna già completata e ancora senza ordine.' using errcode='P0290';
  end if;
  select id into active_id from public.purchase_receipts
    where purchase_order_id=po.id and organization_id=org and status in ('draft','expected','partial') for update;
  select * into po from public.purchase_orders where organization_id=org and marketplace_order_id=mo.id for update;
  if not found or po.status not in ('sent','confirmed','partial') or po.supplier_id is distinct from r.supplier_id
     or not exists(select from public.suppliers where id=po.supplier_id and organization_id=org and supplier_org_id=mo.supplier_org_id) then
    raise exception 'L’ordine è già chiuso o è cambiato.' using errcode='P0290';
  end if;
  perform 1 from public.order_line_items where purchase_order_id=po.id order by id for update;
  perform 1 from public.purchase_receipt_lines where receipt_id in (r.id,active_id) order by id for update;
  if not exists(select from public.purchase_receipt_lines where receipt_id=r.id)
     or exists (select from public.purchase_receipt_lines l where l.receipt_id=r.id
       and (l.qty_posted<=0 or l.qty_received<>l.qty_posted or l.product_id is null or l.order_line_item_id is not null
            or l.discrepancy_reason is not null or l.open_reason is not null or l.off_order)) then
    raise exception 'Verifica le righe e le quantità già caricate.' using errcode='P0290';
  end if;
  -- Anche per i carichi precedenti alla 132, dove mancava receipt_line_id,
  -- devono coincidere unità e totali contabilizzati per ciascun prodotto.
  if exists (
    with recorded as (
      select m.ingredient_product_id as product, m.unit, sum(m.quantity_delta) as qty
        from public.inventory_movements m where m.organization_id=org and m.reference_type='purchase_receipt'
         and m.reference_id=r.id and m.movement_type='purchase_receipt' group by 1,2
    ), declared as (
      select l.product_id as product, ip.unit, sum(round(l.qty_posted*public.unit_conversion_factor(l.unit,ip.unit),4)) as qty
        from public.purchase_receipt_lines l join public.ingredient_products ip on ip.id=l.product_id and ip.organization_id=org
       where l.receipt_id=r.id group by 1,2
    )
    select from recorded a full join declared b using (product,unit)
      where a.qty is null or b.qty is null or a.qty<>b.qty
  ) then
    raise exception 'Le quantità non corrispondono ai movimenti del ricevimento.' using errcode='P0290';
  end if;
  if active_id is not null and exists (
    select from public.purchase_receipt_lines l
      left join public.order_line_items o on o.id=l.order_line_item_id and o.purchase_order_id=po.id
     where l.receipt_id=active_id and (l.qty_received<>l.qty_posted or l.discrepancy_reason is not null
      or l.open_reason is not null or l.line_status='discrepancy' or o.id is null or l.product_id is distinct from o.ingredient_product_id
      or (l.qty_posted=0 and (l.document_key is not null or l.lot_number is not null or l.expiry_date is not null)))
  ) then
    raise exception '%',stale using errcode='P0290';
  end if;
  select array_agg(distinct d.id) into doc_ids from public.commercial_documents d
   where d.id=r.source_document_id or exists (
      select from public.document_line_items dl join public.purchase_receipt_lines rl on rl.id=dl.receipt_line_id
       where rl.receipt_id=r.id and dl.document_id=d.id
   );
  perform 1 from public.commercial_documents where id=any(doc_ids) order by id for update nowait;
  if exists(select from public.commercial_documents d where d.id=any(doc_ids) and
       (d.organization_id<>org or (d.supplier_id is not null and d.supplier_id<>po.supplier_id)
        or (d.purchase_order_id is not null and d.purchase_order_id<>po.id)
        or (d.marketplace_order_id is not null and d.marketplace_order_id<>mo.id))) then
    raise exception 'Il documento è collegato a un altro ordine o fornitore.' using errcode='P0290';
  end if;
  -- La guardia 061 permette il collegamento delle righe solo dopo la testata.
  -- Un singolo errore nelle verifiche successive annulla anche la testata.
  update public.purchase_receipts set purchase_order_id=po.id,updated_at=now() where id=r.id;
  for part in
    select l.product_id, count(*) as lines from public.purchase_receipt_lines l where l.receipt_id=r.id group by l.product_id
  loop
    begin
      select * into strict target from public.order_line_items o where o.purchase_order_id=po.id
        and o.ingredient_product_id=part.product_id and o.marketplace_order_line_id is not null
        and o.quantity_ordered>coalesce(o.quantity_received,0);
    exception
      when no_data_found then
        raise exception 'Una riga non è presente nell’ordine o è già stata ricevuta.' using errcode='P0046';
      when too_many_rows then
        raise exception 'Più righe dell’ordine corrispondono allo stesso ingrediente. Verifica le righe.' using errcode='P0290';
    end;
    select sum(l.qty_posted * public.unit_conversion_factor(l.unit,target.unit)) into increment_
      from public.purchase_receipt_lines l where l.receipt_id=r.id and l.product_id=part.product_id
      having count(public.unit_conversion_factor(l.unit,target.unit))=part.lines;
    if increment_ is null or increment_<=0 or increment_<>round(increment_,4) then
      raise exception 'Le unità o la precisione della quantità non corrispondono all’ordine.' using errcode='P0212';
    end if;
    remaining := target.quantity_ordered-coalesce(target.quantity_received,0)-increment_;
    if remaining<0 then
      raise exception 'La consegna supera il residuo dell’ordine. Verifica le quantità.' using errcode='P0046';
    end if;
    if active_id is not null then
      -- Le quantità documentate e caricate non cambiano. Ricalcoliamo solo
      -- l'atteso per i lotti della stessa riga nella sessione ancora aperta.
      if not exists (
        select from public.purchase_receipt_lines l
         where l.receipt_id=active_id and l.order_line_item_id=target.id
         having bool_and(l.unit=target.unit)
            and sum(coalesce(l.qty_expected,0)-l.qty_posted)=remaining+increment_
      ) then
        raise exception '%',stale using errcode='P0290';
      end if;
      with ranked as (
        select id,row_number() over (order by qty_posted desc,sort_order,id) as pos
          from public.purchase_receipt_lines where receipt_id=active_id and order_line_item_id=target.id
      )
      update public.purchase_receipt_lines l
        set qty_expected=nullif(l.qty_posted+case when ranked.pos=1 then remaining else 0 end,0)
        from ranked where ranked.id=l.id;
      delete from public.purchase_receipt_lines where receipt_id=active_id and order_line_item_id=target.id
        and qty_expected is null and qty_posted=0 and document_key is null;
    end if;
    update public.order_line_items set quantity_received=coalesce(quantity_received,0)+increment_ where id=target.id;
    update public.purchase_receipt_lines set order_line_item_id=target.id where receipt_id=r.id and product_id=part.product_id;
  end loop;
  if active_id is not null then
    -- Con un insieme vuoto di righe il motore ricalcola solo lo stato.
    perform public.post_receipt_lines(active_id,'{}'::uuid[]);
  end if;
  update public.commercial_documents set purchase_order_id=po.id where id=any(doc_ids) and purchase_order_id is null;
  next_status := case when exists(select from public.order_line_items where purchase_order_id=po.id
                        and quantity_ordered>coalesce(quantity_received,0))
                      then 'partial'::public.order_status else 'received'::public.order_status end;
  update public.purchase_orders set status=next_status where id=po.id;
  insert into public.order_status_history(purchase_order_id,from_status,to_status,changed_by,notes)
    values (po.id,po.status,next_status,auth.uid(),'Collegato il ricevimento '||r.id||' già registrato a magazzino.');
  return po.id;
exception when lock_not_available then
  raise exception '%',stale using errcode='P0290';
end $$;
revoke all on function public.link_shared_receipt(uuid,uuid) from public, anon;
grant execute on function public.link_shared_receipt(uuid,uuid) to authenticated;

-- L'eventuale collegamento fa parte della stessa conferma. Se il ricevimento
-- è cambiato, anche la preparazione e la memoria degli articoli tornano indietro.
create function public.prepare_shared_arrival(p_order_id uuid, p_links jsonb, p_receipt_id uuid default null)
returns uuid language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  po uuid;
begin
  po := public.prepare_shared_receipt(p_order_id,p_links);
  if p_receipt_id is not null then
    return public.link_shared_receipt(p_order_id,p_receipt_id);
  end if;
  return po;
end $$;
revoke all on function public.prepare_shared_arrival(uuid,jsonb,uuid) from public, anon;
grant execute on function public.prepare_shared_arrival(uuid,jsonb,uuid) to authenticated;

-- La vecchia RPC integrale mantiene eventi di prezzo, conversioni, controlli
-- della 126 e permessi. Un ordine già preparato non entra mai in quel percorso.
-- La 074 usa il nome se manca un collegamento. Se ci sono carichi liberi con
-- altri nomi, si torna alla conferma degli ingredienti prima di procedere.
do $migration$
declare
  def text := pg_get_functiondef('public.receive_marketplace_order(uuid)'::regprocedure);
  before_state constant text := $old$  if v_mo.status <> 'delivered' then$old$;
  before_match constant text := $old$    select id, unit into v_product_id, v_product_unit
    from ingredient_products
    where organization_id = v_org
      and lower(trim(name)) = lower(trim(v_line.name_snapshot))
    order by (unit = v_line.unit) desc, is_active desc, created_at asc
    limit 1;$old$;
  before_replay constant text := $old$  -- Idempotenza: già importato -> restituisci il PO esistente, nessun doppio movimento.
  select id into v_existing_po from purchase_orders where marketplace_order_id = p_order_id;
  if v_existing_po is not null then
    return v_existing_po;
  end if;$old$;
  before_race constant text := $old$    select id into v_existing_po from purchase_orders where marketplace_order_id = p_order_id;$old$;
begin
  if array_length(string_to_array(def,before_state),1)<>2
    or array_length(string_to_array(def,before_match),1)<>2
    or array_length(string_to_array(def,before_replay),1)<>2
    or array_length(string_to_array(def,before_race),1)<>2 then
    raise exception 'receive_marketplace_order è cambiata. Verificare la migrazione 144.';
  end if;
  def := replace(def,before_replay,'');
  def := replace(def,before_race,$new$    select id into v_existing_po from purchase_orders
      where marketplace_order_id=p_order_id and organization_id=v_org and status='received';$new$);
  def := replace(def,before_state,$new$  select id into v_existing_po from public.purchase_orders
    where marketplace_order_id=p_order_id and organization_id=v_org for update;
  if v_existing_po is not null then
    if exists(select from public.purchase_orders where id=v_existing_po and status='received')
       and not exists(select from public.order_line_items where purchase_order_id=v_existing_po
                       and coalesce(quantity_received,0)<quantity_ordered)
       and exists(select from public.inventory_movements m
         where m.organization_id=v_org and m.movement_type='purchase_receipt' and
          ((m.reference_type='purchase_order' and m.reference_id=v_existing_po)
           or (m.reference_type='purchase_receipt' and exists(
             select from public.purchase_receipts r where r.id=m.reference_id and r.purchase_order_id=v_existing_po)))) then
      return v_existing_po;
    end if;
    raise exception 'Apri il ricevimento dell’ordine e controlla le quantità ancora da ricevere.' using errcode='P0296';
  end if;
  if not exists(select from public.marketplace_order_lines where order_id=p_order_id) then
    raise exception 'Ordine senza righe.' using errcode='P0042';
  end if;
$new$ || before_state);
  def := replace(def,before_match,$new$    select ip.id, ip.unit into v_product_id,v_product_unit
      from public.shared_item_links s join public.ingredient_products ip
        on ip.id=s.ingredient_product_id and ip.organization_id=s.organization_id
     where s.organization_id=v_org and s.supplier_id=v_supplier_id and s.catalog_item_id=v_line.catalog_item_id;
    if not found then
      if (select count(*) from public.ingredient_products
           where organization_id=v_org and lower(trim(name))=lower(trim(v_line.name_snapshot))) > 1 then
        raise exception 'Più ingredienti hanno lo stesso nome. Verifica gli articoli dell’ordine.' using errcode='P0296';
      end if;
      select id,unit into v_product_id,v_product_unit from public.ingredient_products
       where organization_id=v_org and lower(trim(name))=lower(trim(v_line.name_snapshot));
      if exists(
        select from public.purchase_receipts r
          join public.suppliers s on s.id=r.supplier_id and s.organization_id=v_org
          join public.inventory_movements m on m.reference_type='purchase_receipt' and m.reference_id=r.id
            and m.organization_id=v_org and m.movement_type='purchase_receipt'
         where r.organization_id=v_org and r.purchase_order_id is null and r.status<>'cancelled'
           and (s.id=v_supplier_id or lower(trim(s.name))=lower(trim(v_sup_name)))
           and (coalesce(r.ddt_date,m.performed_at::date)>=v_mo.submitted_at::date-3 or m.performed_at>=v_mo.submitted_at)
           and m.ingredient_product_id is distinct from v_product_id
      ) then
        raise exception 'Ci sono carichi senza ordine. Verifica gli ingredienti e collega la consegna se è già arrivata.' using errcode='P0296';
      end if;
    end if;
    if v_product_id is not null and not exists(
      select from public.ingredient_products where id=v_product_id and organization_id=v_org and is_active
    ) then
      raise exception 'Verifica l’ingrediente non attivo.' using errcode='P0296';
    end if;$new$);
  execute def;
end
$migration$;

-- La 061 controlla l'appartenenza della riga all'ordine. Per gli ordini
-- condivisi va rispettato anche il prodotto confermato, compresi i carichi
-- partiti da una bozza del sito. La parte fuori ordine non consuma il residuo.
create function public.guard_shared_delivery() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  po public.purchase_orders%rowtype;
begin
  if tg_table_name='purchase_receipts' then
    if exists (select from public.purchase_orders o where o.id=new.purchase_order_id
             and o.marketplace_order_id is not null and o.supplier_id is distinct from new.supplier_id) then
      raise exception 'Il fornitore del ricevimento non corrisponde all’ordine condiviso.' using errcode='P0045';
    end if;
  else
    select o.* into po from public.purchase_orders o join public.purchase_receipts r on r.purchase_order_id=o.id
      where r.id=new.receipt_id and o.marketplace_order_id is not null;
    -- Il DDT può contenere anche un ingrediente assente dall'ordine.
    -- La 100 lo carica senza impegnare nessuna riga. Se invece il prodotto
    -- è ordinato serve un collegamento univoco a una riga di questo ordine.
    if found and not new.off_order and (
      new.order_line_item_id is not null or exists (
        select from public.order_line_items l where l.purchase_order_id=po.id and l.ingredient_product_id=new.product_id
      )
    ) and not exists (
      select from public.order_line_items l where l.id=new.order_line_item_id and l.purchase_order_id=po.id
        and l.ingredient_product_id=new.product_id and l.marketplace_order_line_id is not null
    ) then
      raise exception 'Verifica l’ingrediente collegato alla riga dell’ordine condiviso.' using errcode='P0290';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_shared_delivery() from public, anon, authenticated;
create trigger shared_delivery_supplier before insert or update of purchase_order_id,supplier_id on public.purchase_receipts
  for each row when (new.purchase_order_id is not null) execute function public.guard_shared_delivery();
create trigger shared_delivery_item before insert or update of qty_posted,order_line_item_id on public.purchase_receipt_lines
  for each row when (new.qty_posted>0) execute function public.guard_shared_delivery();

commit;
