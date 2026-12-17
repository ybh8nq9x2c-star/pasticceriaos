-- 147. Per un DDT storico si conta ciò che resta oggi. Il documento e i
-- prezzi restano quelli di origine. Anche un conteggio a zero chiude la pratica.
begin;

alter table public.purchase_receipts
  add column initial_stock boolean not null default false,
  add constraint initial_stock_document check (not initial_stock or
    (mode='bakery' and source_document_id is not null and purchase_order_id is null));
comment on column public.purchase_receipts.initial_stock is
  'Giacenza iniziale da DDT storico. qty_documented conserva il dato del foglio, qty_received il residuo contato.';

create function public.guard_ddt_initial_stock() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  if public.is_direct_client_write() and new.initial_stock is distinct from
      (case when tg_op='INSERT' then false else old.initial_stock end) then
    raise exception 'Per registrare la giacenza iniziale conferma il conteggio del DDT.' using errcode='P0051';
  end if;
  return new;
end $$;
revoke all on function public.guard_ddt_initial_stock() from public, anon, authenticated;
create trigger guard_ddt_initial_stock before insert or update of initial_stock on public.purchase_receipts
  for each row execute function public.guard_ddt_initial_stock();

-- La RPC ha già controllato ruolo, organizzazione, chiave e stato del
-- ricevimento. Verificare il foglio PRIMA di aggiornare gli abbinamenti.
create function public.check_initial_stock_ddt(p_receipt uuid, p_command jsonb) returns void
language plpgsql security invoker set search_path = pg_catalog, public, pg_temp as $$
declare
  org uuid := public.current_organization_id();
  doc_id uuid := (p_command->>'document_id')::uuid;
  items jsonb := p_command->'lines';
  d public.commercial_documents%rowtype;
  printed public.document_line_items%rowtype;
  x jsonb;
  n integer;
  q numeric;
  size_ numeric;
  maximum numeric;
  label text;
  u public.unit_of_measure;
  stale constant text := 'La pratica è cambiata. Riapri il DDT e ricontrolla le righe prima di confermare.';
begin
  select * into d from public.commercial_documents where id=doc_id and organization_id=org
    and document_type='delivery_note' for update;
  if not found or d.purchase_order_id is not null or d.marketplace_order_id is not null
     or coalesce(d.delivery_date,d.document_date)>=(now() at time zone 'Europe/Rome')::date
     or d.reading_coverage='partial' or d.supplier_id is distinct from (p_command->>'supplier_id')::uuid
     or d.document_date is distinct from (p_command->>'ddt_date')::date
     or nullif(trim(d.document_number),'') is distinct from nullif(trim(p_command->>'ddt_number'),'')
     or not exists (select from public.purchase_receipts r where r.id=p_receipt
       and r.organization_id=org and r.mode='bakery' and r.status in ('draft','expected')
       and r.source_document_id=doc_id and r.purchase_order_id is null and not r.initial_stock
       and r.ddt_date=d.document_date and nullif(trim(r.ddt_number),'') is not distinct from nullif(trim(d.document_number),''))
     or exists (select from public.purchase_receipts r where r.organization_id=org
       and r.id<>p_receipt and r.status<>'cancelled' and r.source_document_id=doc_id) then
    raise exception '%', stale using errcode='P0290',detail='receipt';
  end if;
  perform 1 from public.purchase_receipt_lines where receipt_id=p_receipt order by id for update;
  perform 1 from public.document_line_items where document_id=doc_id order by id for update;
  get diagnostics n = row_count;
  if n<>jsonb_array_length(items) or n<>(select count(distinct (a->>'position')::integer) from jsonb_array_elements(items) a)
     or exists (
       select from public.purchase_receipt_lines l where l.receipt_id=p_receipt and
         (l.qty_posted<>0 or l.part_of is not null or l.order_line_item_id is not null or l.off_order or l.discrepancy_reason is not null
          or not exists (select from public.document_line_items i
             where i.document_id=doc_id and i.receipt_line_id=l.id)
          or exists (select from public.document_line_items i where i.receipt_line_id=l.id and i.document_id<>doc_id)))
     or exists (select from public.inventory_movements m where m.organization_id=org
       and m.reference_type='purchase_receipt' and m.reference_id=p_receipt) then
    raise exception '%', stale using errcode='P0290',detail='line';
  end if;

  for x in select value from jsonb_array_elements(items) loop
    select * into printed from public.document_line_items
      where document_id=doc_id and position=(x->>'position')::integer;
    if not found or printed.receipt_line_id is distinct from (x->>'line_id')::uuid
       or (printed.receipt_line_id is not null and (not exists (
           select from public.purchase_receipt_lines l where l.id=printed.receipt_line_id
             and l.receipt_id=p_receipt and l.part_of is null and l.document_position=printed.position)
           or x->>'seen_state' is distinct from public.receipt_line_state(printed.receipt_line_id)))
       or printed.description is distinct from x->>'description' or printed.code is distinct from x->>'code'
       or printed.doc_quantity is distinct from (x->>'doc_quantity')::numeric
       or printed.doc_unit is distinct from x->>'doc_unit' then
      raise exception '%', stale using errcode='P0290',detail='line';
    end if;
    if jsonb_typeof(x->'quantity') is distinct from 'number' or x->>'order_line_id' is not null
       or printed.expiry_unreadable or jsonb_array_length(printed.lots_read)>1
       or jsonb_array_length(x->'lots')>1 or printed.order_line_item_id is not null
       or x->>'extra' is not null or x->>'open_reason' is not null
       or coalesce(x->>'link','') not in ('existing','new') or printed.doc_quantity is null then
      raise exception 'Collega ogni riga e indica quanto rimane, anche se è zero.' using errcode='P0042';
    end if;
    q := (x->>'quantity')::numeric;
    u := (x->>'unit')::public.unit_of_measure;
    label := lower(trim(printed.doc_unit));
    size_ := (x#>>'{pack,size}')::numeric;
    -- Confezione dichiarata in pezzi, anche quando il DDT conta la
    -- confezione come 1 PZ. Mai moltiplicare due volte la quantità convertita.
    if size_ is not null then
      if u<>'pz' or label in ('g','kg','ml','l') or jsonb_typeof(x#>'{pack,size}')<>'number'
         or size_<=0 or size_>100000 or size_<>trunc(size_) then
        raise exception 'Verifica il numero di pezzi per confezione.' using errcode='P0042';
      end if;
      maximum := printed.doc_quantity * size_;
    elsif label in ('g','kg','ml','l','pz','bustina','foglio') then
      maximum := printed.doc_quantity * public.unit_conversion_factor(label::public.unit_of_measure,u);
    else
      maximum := printed.quantity * public.unit_conversion_factor(printed.unit,u);
    end if;
    if maximum is null or q<0 or q>maximum or q<>round(q,4)
       or (u in ('pz','bustina','foglio') and q<>trunc(q)) then
      raise exception 'Verifica il residuo della riga % e l’unità del DDT.', printed.position using errcode='P0042';
    end if;
  end loop;
end $$;
revoke all on function public.check_initial_stock_ddt(uuid,jsonb) from public, anon, authenticated;

-- Dopo la risoluzione del catalogo sono noti anche gli ID dei prodotti
-- riusati per codice o nome. Il lock sul prodotto serializza il primo carico
-- con la FK dei movimenti anche quando inventory_levels non ha ancora righe.
create function public.prepare_initial_stock_ddt(p_receipt uuid, p_command jsonb) returns void
language plpgsql security invoker set search_path = pg_catalog, public, pg_temp as $$
declare
  org uuid := public.current_organization_id();
  doc_id uuid := (p_command->>'document_id')::uuid;
  products uuid[];
begin
  select array_agg(distinct product_id) into products from public.purchase_receipt_lines where receipt_id=p_receipt;
  perform 1 from public.ingredient_products where id=any(products) and organization_id=org and is_active
    order by id for update;
  if (select count(*) from public.ingredient_products where id=any(products) and organization_id=org and is_active)
      <>cardinality(products)
    or exists (select from public.inventory_movements m where m.organization_id=org
      and m.ingredient_product_id=any(products))
    or exists (select from public.purchase_receipts r join public.purchase_receipt_lines l on l.receipt_id=r.id
      where r.organization_id=org and r.initial_stock and l.product_id=any(products)) then
    raise exception 'Una di queste giacenze è già stata registrata. Controlla il magazzino prima di proseguire.'
      using errcode='P0290', detail='stock';
  end if;
  -- La conversione non deve aggiungere o perdere merce per arrotondamento.
  if exists (
    select from public.purchase_receipt_lines l
    left join public.ingredient_products p on p.id=l.product_id and p.organization_id=org
    left join public.document_line_items d on d.receipt_line_id=l.id and d.document_id=doc_id
    where l.receipt_id=p_receipt and (d.id is null or p.id is null or l.qty_posted<>0
      or l.document_position is distinct from d.position or l.off_order or l.open_reason is not null
      or public.unit_conversion_factor(l.unit,p.unit) is null
      or l.qty_received*public.unit_conversion_factor(l.unit,p.unit)
            <>round(l.qty_received*public.unit_conversion_factor(l.unit,p.unit),4))
  ) or exists (
    select from jsonb_array_elements(p_command->'lines') x
    join public.document_line_items d on d.document_id=doc_id and d.position=(x->>'position')::int
    left join public.purchase_receipt_lines root on root.id=d.receipt_line_id and root.receipt_id=p_receipt
    where root.id is null or root.part_of is not null or root.document_key<>x->>'key'
      or root.pack_size is distinct from (x#>>'{pack,size}')::numeric
      or root.qty_received is distinct from (x->>'quantity')::numeric
  ) then
    raise exception 'Ricontrolla il residuo e i lotti di ogni riga del DDT.' using errcode='P0042';
  end if;
  update public.purchase_receipt_lines
    set qty_expected=null, received_basis='stated', line_status='received'
    where receipt_id=p_receipt;
  update public.purchase_receipts set initial_stock=true, notes='Giacenza iniziale da DDT storico.'
    where id=p_receipt and organization_id=org and source_document_id=doc_id;
  if not found then raise exception 'Controlla il DDT.' using errcode='P0290'; end if;
end $$;
revoke all on function public.prepare_initial_stock_ddt(uuid,jsonb) from public, anon, authenticated;

-- Estensioni puntuali come nelle 129 e 132. Restano unici il controllo
-- della chiave, la serializzazione per organizzazione, il motore dei lotti
-- e il calcolo dei saldi. Se la definizione è cambiata si annulla la 147.
do $migration$
declare
  receive_def text := pg_get_functiondef('public.receive_delivery_note(jsonb,uuid)'::regprocedure);
  post_def text := pg_get_functiondef('public.post_receipt_lines(uuid,uuid[])'::regprocedure);
  shared_def text := pg_get_functiondef('public.shared_receipt_candidates(uuid)'::regprocedure);
  guard_ constant text := 'perform public.assert_org_writer(''receive_delivery_note'');';
  header_ constant text := 'update purchase_receipts
       set supplier_id = coalesce(supplier_id, v_supplier),';
  lines_ constant text := 'into v_to_post;';
  result_ constant text := 'perform public.command_store(v_org, p_request_key, ''receipts.delivery_note'', v_hash, v_result);';
  movement_ constant text := 'v_org, v_line.product_id, ''purchase_receipt'', v_post_qty,';
  shared_ constant text := 'and r.mode=''bakery'' and r.status in';
begin
  if array_length(string_to_array(receive_def,guard_),1)<>2
     or array_length(string_to_array(receive_def,header_),1)<>2
     or array_length(string_to_array(receive_def,lines_),1)<>2
     or array_length(string_to_array(receive_def,result_),1)<>2
     or array_length(string_to_array(post_def,movement_),1)<>2
     or array_length(string_to_array(shared_def,shared_),1)<>2 then
    raise exception 'Le procedure di ricevimento sono cambiate. Verifica la migrazione 147.';
  end if;
  receive_def := replace(receive_def,guard_,guard_ || $code$
  if p_command ? 'initial_stock' and jsonb_typeof(p_command->'initial_stock')<>'boolean' then
    raise exception 'Modalità di giacenza iniziale non valida.' using errcode='P0042';
  end if;
  if p_command->'initial_stock'='true'::jsonb and
    (public.current_account_type()::text is distinct from 'customer' or p_request_key is null
     or v_mode is distinct from 'receive' or v_document is null or v_supplier is null
     or v_order is not null or v_draft or v_incomplete or p_command->>'invoice_id' is not null) then
    raise exception 'Per il conteggio iniziale serve un DDT completo senza ordine.' using errcode='P0042';
  end if;$code$);
  receive_def := replace(receive_def,header_, $code$if p_command->'initial_stock'='true'::jsonb then
      perform public.check_initial_stock_ddt(v_receipt.id,p_command);
    end if;
    $code$ || header_);
  receive_def := replace(receive_def,lines_,lines_ || $code$
    if p_command->'initial_stock'='true'::jsonb then
      perform public.prepare_initial_stock_ddt(v_receipt.id,p_command);
      v_to_post := true;  -- Anche con tutti i residui a zero si chiude la pratica.
    end if;$code$);
  receive_def := replace(receive_def,result_, $code$if p_command->'initial_stock'='true'::jsonb then
    if v_status is distinct from 'completed' then
      raise exception 'Il conteggio iniziale richiede tutte le righe del DDT.' using errcode='P0042';
    end if;
    v_result := v_result || jsonb_build_object('initial_stock',true);
  end if;
  $code$ || result_);
  execute receive_def;
  execute replace(post_def,movement_, $code$v_org, v_line.product_id,
      case when (select r.initial_stock from public.purchase_receipts r where r.id=p_receipt_id)
        then 'initial_stock'::public.movement_type else 'purchase_receipt'::public.movement_type end, v_post_qty,$code$);
  -- Un conteggio non è una consegna da abbinare a un ordine condiviso.
  execute replace(shared_def,shared_,'and not r.initial_stock ' || shared_);
end
$migration$;

comment on function public.receive_delivery_note(jsonb,uuid) is
  '147. Con initial_stock=true registra i soli residui dichiarati di un DDT senza ordine. Anche zero chiude la riga.';
commit;
