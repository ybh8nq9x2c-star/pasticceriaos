-- Catalogo e ricevimento da una fattura fotografata già salvata. Due
-- conferme indipendenti. La foto, la stima IVA e i prezzi non cambiano.
begin;
create function public.receive_invoice_items(p_command jsonb, p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  invoice uuid := (p_command->>'invoice_id')::uuid;
  po uuid := (p_command->>'order_id')::uuid;
  mode_ text := p_command->>'mode';
  items jsonb := p_command->'lines';
  d public.commercial_documents%rowtype;
  l public.document_line_items%rowtype;
  x jsonb;
  result jsonb;
  rid uuid;
  receipt_line uuid;
  product uuid;
  n integer;
  line_ids uuid[];
  printed jsonb;
  pos integer;
  cmd_hash text := md5(p_command::text);
  repeated jsonb;
begin
  perform public.assert_org_writer('receive_invoice_items');
  if public.current_account_type()::text is distinct from 'customer' or invoice is null
    or p_request_key is null or coalesce(mode_,'') not in ('catalog','receive')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 120
    or p_command->>'receipt_id' is not null or p_command->>'document_id' is not null
    or coalesce((p_command->>'incomplete')::boolean,false)
    or coalesce((p_command->>'draft')::boolean,false) or coalesce((p_command->>'practice')::boolean,false) then
    raise exception 'Proposta per la fattura non valida.' using errcode='P0001';
  end if;
  result := public.command_replay(org,p_request_key,'receipts.invoice',cmd_hash);
  if result is not null then return result; end if;
  -- Stesso lock del DDT, anche per chi conferma contemporaneamente da un altro canale.
  perform pg_advisory_xact_lock(hashtextextended('delivery_note:' || org::text,0));
  select * into d from public.commercial_documents
   where id=invoice and organization_id=org and document_type='invoice' for update;
  if not found or d.supplier_id is null or d.supplier_id is distinct from (p_command->>'supplier_id')::uuid
    or d.reading_detail is null or d.einvoice is not null or d.storage_path is null
    or d.document_date is distinct from (p_command->>'ddt_date')::date
    or d.document_number is distinct from (p_command->>'ddt_number')
    or exists(select from public.commercial_documents c where c.organization_id=org
      and c.twin_document_id=d.id and c.twin_relation='correction') then
    raise exception 'Verifica la fattura e il fornitore prima di continuare.' using errcode='P0290';
  end if;
  perform 1 from public.document_line_items where document_id=invoice order by id for update;
  get diagnostics n = row_count;
  select array_agg(id order by created_at,id) into line_ids from public.document_line_items where document_id=invoice;
  if n <> jsonb_array_length(d.reading_detail->'lines')
    or (select count(distinct (a->>'invoice_line_id')::uuid) from jsonb_array_elements(items) a) <> jsonb_array_length(items)
    or (mode_='receive' and (d.reading_detail->>'deliveryNoteNumber' is not null or n<>jsonb_array_length(items) or d.reading_coverage is distinct from 'complete'
        or nullif(btrim(d.document_number),'') is null))
    or (po is not null and (mode_<>'receive' or (d.purchase_order_id is distinct from po and
      (d.purchase_order_id is not null or not exists (
        select from public.purchase_orders o join public.order_line_items ol on ol.purchase_order_id=o.id
          join public.document_line_items dl on dl.ingredient_product_id=ol.ingredient_product_id
          where o.id=po and o.organization_id=org and o.supplier_id=d.supplier_id
            and o.marketplace_order_id is not null and dl.document_id=d.id
      ))))) then
    raise exception 'Le righe o l’ordine della fattura sono cambiati. Riapri la fattura.' using errcode='P0290';
  end if;
  if mode_='receive' then
    if exists (
      select from public.purchase_receipts r left join public.commercial_documents other on other.id=r.source_document_id
       where r.organization_id=org and r.status<>'cancelled' and (
         r.source_document_id=d.id
         or (other.organization_id=org and other.supplier_id=d.supplier_id and
            ((other.document_date=d.document_date and lower(trim(other.document_number))=lower(trim(d.document_number)))
             or other.id=d.twin_document_id or other.twin_document_id=d.id or other.content_sha256=d.content_sha256))
         or (r.supplier_id=d.supplier_id and r.ddt_date=d.document_date
             and lower(trim(r.ddt_number))=lower(trim(d.document_number)))))
       or exists(select from public.document_line_items i where i.document_id=invoice and i.receipt_line_id is not null) then
      raise exception 'Esiste già un ricevimento per questo documento. Controlla i carichi.' using errcode='P0290';
    end if;
    if po is not null then
      perform pg_advisory_xact_lock(hashtextextended('open_receipt:'||po::text,0));
      perform 1 from public.purchase_orders where id=po and organization_id=org for update;
      -- Non assorbire la pratica di un altro documento o le quantità in bozza.
      if exists(select from public.purchase_receipts r where r.organization_id=org and r.purchase_order_id=po
          and r.status in ('expected','draft','partial')) or not exists(
          select from public.purchase_orders o where o.id=po and o.organization_id=org and o.supplier_id=d.supplier_id
           and o.status in ('sent','confirmed','partial')) then
        raise exception 'Verifica il ricevimento già aperto o chiuso per l’ordine.' using errcode='P0290';
      end if;
      perform 1 from public.order_line_items where purchase_order_id=po order by id for update;
    end if;
    -- Non ignorare un precedente DDT solo perché ha un altro numero.
    repeated := public.receipt_repeat_preview(d.supplier_id,d.document_date,null,null,
      jsonb_set(items,'{0,order_id}',coalesce(to_jsonb(po),'null'::jsonb)));
    if repeated is not null then
      raise exception 'Possibile doppione. Controlla i carichi del fornitore prima di ricevere questa fattura.' using errcode='P0290';
    end if;
  end if;
  for x in select value from jsonb_array_elements(items) loop
    select * into l from public.document_line_items where document_id=invoice and id=(x->>'invoice_line_id')::uuid;
    pos := (x->>'position')::integer;
    printed := d.reading_detail->'lines'->(pos-1);
    if l.id is null or l.source is distinct from 'document_read' or l.unit is null or l.quantity is null or l.quantity<=0
      or line_ids[pos] is distinct from l.id or printed is null
      or printed->>'code' is distinct from x->>'code'
      or printed->>'description' is distinct from l.description
      or printed->>'unit' is distinct from l.unit::text
      or round((printed->>'quantity')::numeric,4) is distinct from l.quantity
      or x->>'lot' is not null or x->>'lot_basis' is not null
      or x->>'key' is distinct from ('invoice·'||l.id::text)
      or x->>'description' is distinct from l.description or x->>'unit' is distinct from l.unit::text
      or x->>'line_id' is not null or x->>'extra' is not null or x->>'lots' is not null
      or x->>'pack' is not null or x->>'open_reason' is not null
      or coalesce((x->>'seen_posted')::numeric,0)<>0 then
      raise exception 'La riga della fattura è cambiata. Riapri la fattura.' using errcode='P0290';
    end if;
    if mode_='catalog' then
      if l.ingredient_product_id is not null or l.receipt_line_id is not null or x->>'quantity' is not null
        or x->>'expiry' is not null or x->>'order_line_id' is not null
        or coalesce(x->>'link','') not in ('existing','new')
        or (nullif(trim(x->>'code'),'') is not null and
            x->>'link_key' is distinct from 'code:'||lower(regexp_replace(x->>'code','[[:space:]]+','','g')))
        or coalesce(x->>'link_key','') !~ '^(code|name):.{1,220}$' then
        raise exception 'Verifica il collegamento della riga «%».',l.description using errcode='P0290';
      end if;
    else
      if x->>'link' is distinct from 'existing' or l.ingredient_product_id is null
        or l.ingredient_product_id is distinct from (x->>'product_id')::uuid
        or x->>'link_key' is not null or printed->'uncertain'='true'::jsonb
        or (x->>'expected')::numeric is distinct from l.quantity
        or (x->>'doc_quantity')::numeric is distinct from coalesce((printed#>>'{conversion,count}')::numeric,
            (printed#>>'{printed,quantity}')::numeric,l.quantity)
        or x->>'doc_unit' is distinct from coalesce(printed->>'unitSaid',printed#>>'{cells,unit}',l.unit::text)
        or ((x->>'expiry') is null) is distinct from (nullif(trim(printed#>>'{cells,expiry}'),'') is null)
        or (x->>'expiry' is not null and x->>'expiry_basis' is distinct from 'read')
        or not (coalesce((x->>'quantity')::numeric,0)>0)
        or coalesce(x->>'basis','') not in ('as_document','stated')
        or (x->>'basis'='as_document' and (x->>'quantity')::numeric is distinct from l.quantity) then
        raise exception 'Verifica prodotto e quantità ricevuta per «%».',l.description using errcode='P0290';
      end if;
      if exists(select from public.order_line_items ol where ol.purchase_order_id=coalesce(po,d.purchase_order_id)
                  and ol.ingredient_product_id=l.ingredient_product_id and coalesce(ol.quantity_received,0)>0)
        or (x->>'order_line_id' is not null and not exists(
            select from public.order_line_items ol where ol.id=(x->>'order_line_id')::uuid
              and ol.purchase_order_id=po and ol.ingredient_product_id=l.ingredient_product_id))
        or (x->>'order_line_id' is null and exists(select from public.order_line_items ol
            where ol.purchase_order_id=coalesce(po,d.purchase_order_id) and ol.ingredient_product_id=l.ingredient_product_id)) then
        raise exception 'Verifica il carico dell’ordine per «%» prima di procedere.',l.description using errcode='P0290';
      end if;
    end if;
  end loop;

  -- Solo il motore dei ricevimenti può creare movimenti. Il numero di fattura
  -- non è un numero di DDT. Nessuna autorizzazione a superare avvisi di doppione.
  result := public.receive_delivery_note(
    jsonb_build_object('mode',mode_,'supplier_id',d.supplier_id,'ddt_date',d.document_date,
      'order_id',po,'lines',items),null);
  rid := (result->>'receipt_id')::uuid;
  if mode_='receive' then
    update public.purchase_receipts set source_document_id=invoice,
      notes='Merce ricevuta con fattura n. '||d.document_number||'.'
      where id=rid and organization_id=org and source_document_id is null;
    if not found or jsonb_array_length(result->'posted')<>n then
      raise exception 'Ricevimento incompleto. Verifica le righe della fattura.' using errcode='P0290';
    end if;
  else
    update public.ingredient_products set notes='Creato dalla fattura '||coalesce(d.document_number,'')||'.'
      where organization_id=org and id in (select (j->>'id')::uuid from jsonb_array_elements(result->'created') j);
  end if;
  for x in select value from jsonb_array_elements(items) loop
    if mode_='receive' then
      select id,product_id into receipt_line,product from public.purchase_receipt_lines
        where receipt_id=rid and document_key=x->>'key' and qty_posted>0;
    else
      select s.ingredient_product_id into product from public.supplier_item_links s
        where s.organization_id=org and s.supplier_id=d.supplier_id and s.item_key=x->>'link_key';
    end if;
    if product is null or (x->>'link'='existing' and product is distinct from (x->>'product_id')::uuid)
      or not exists(select from public.ingredient_products ip where ip.id=product and ip.organization_id=org
        and ip.is_active and public.unit_conversion_factor((x->>'unit')::public.unit_of_measure,ip.unit) is not null) then
      raise exception 'Il prodotto scelto non corrisponde alla riga. Rivedi il riepilogo.' using errcode='P0290';
    end if;
    update public.document_line_items set ingredient_product_id=product,receipt_line_id=receipt_line
      where document_id=invoice and id=(x->>'invoice_line_id')::uuid;
  end loop;
  result:=result||jsonb_build_object('document_id',invoice);
  perform public.command_store(org,p_request_key,'receipts.invoice',cmd_hash,result);
  return result;
end $$;
revoke all on function public.receive_invoice_items(jsonb,uuid) from public,anon;
grant execute on function public.receive_invoice_items(jsonb,uuid) to authenticated;
commit;
