-- Dopo il carico, solo su richiesta. Si usano le righe della pratica 100.
-- Nessuna scrittura su ricevimenti, documenti o movimenti.
begin;
alter type public.ingredient_price_source add value if not exists 'ddt_provisional';

-- L'ultimo evento resta tale anche se la fattura conferma lo stesso importo.
-- Una riga per ingrediente, senza limiti dovuti alla lunghezza dello storico.
create or replace view public.v_price_heads with (security_invoker = true) as
select i.id, i.organization_id, i.name, i.unit, i.unit_price, e.source
from public.ingredient_products i
left join lateral (
  select a.source from public.ingredient_price_events a
  where a.ingredient_product_id=i.id and a.organization_id=i.organization_id
  order by a.seq desc limit 1
) e on true;

create or replace view public.v_recipe_costs_with_source with (security_invoker = true) as
select c.*, exists (
  select from public.recipe_ingredients l
    join public.v_price_heads i on i.id=l.ingredient_product_id and i.organization_id=c.organization_id
   where l.recipe_id=c.recipe_id and i.source::text='ddt_provisional'
     and i.unit_price is not null and public.unit_conversion_factor(l.unit,i.unit) is not null
) as has_provisional_prices
from public.v_recipe_costs c;
revoke all on public.v_price_heads,public.v_recipe_costs_with_source from public,anon;
grant select on public.v_price_heads,public.v_recipe_costs_with_source to authenticated;

-- 091. Un DDT caricato in ritardo vale alla data del documento. La fattura
-- della consegna non diventa tardiva solo perché il prezzo è stato adottato oggi.
create or replace function public.ingredient_price_head_date(p_ingredient_product_id uuid)
returns date language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(d.document_date,po.order_date,(e.recorded_at at time zone 'Europe/Rome')::date)
    from public.ingredient_price_events e
    left join public.document_line_items l on e.source::text in ('invoice','ddt_provisional') and l.id=e.source_id
    left join public.commercial_documents d on d.id=l.document_id and d.organization_id=e.organization_id
    left join public.purchase_orders po on e.source='order_receipt' and po.id=e.source_id and po.organization_id=e.organization_id
   where e.ingredient_product_id=p_ingredient_product_id and e.organization_id=public.current_organization_id()
   order by e.seq desc limit 1;
$$;
revoke all on function public.ingredient_price_head_date(uuid) from public,anon;
grant execute on function public.ingredient_price_head_date(uuid) to authenticated;

-- Senza impronta e chiave si legge soltanto. Il client non fornisce
-- prezzi, prodotti né unità. Alla conferma si ricostruisce l'intera proposta.
create or replace function public.ddt_prices(p_document_id uuid, p_expected text default null, p_request_key uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org uuid := public.current_organization_id();
  doc public.commercial_documents%rowtype;
  rows_ jsonb;
  fp text;
  result jsonb;
  cmd_hash text := md5(p_document_id::text || ':' || p_expected);
  item jsonb;
  n integer := 0;
  corrected boolean;
begin
  if p_expected is not null then
    perform public.assert_org_writer('ddt_prices');
  end if;
  if auth.uid() is null or org is null or public.current_account_type()::text is distinct from 'customer'
     or p_document_id is null or (p_expected is null) <> (p_request_key is null) then
    raise exception 'Richiesta di prezzi del DDT non valida.' using errcode='P0001';
  end if;
  if p_expected is not null then
    result := public.command_replay(org,p_request_key,'documents.ddt_prices',cmd_hash);
    if result is not null then return result; end if;
    perform pg_advisory_xact_lock(hashtextextended('delivery_note:'||org::text,0));
    -- Stesso ordine della 147. Ricevimento, documento, righe e prodotti.
    perform 1 from public.purchase_receipts r where r.organization_id=org and exists(
      select from public.purchase_receipt_lines l
      join public.document_line_items d on d.receipt_line_id=l.id
      join public.commercial_documents doc_ on doc_.id=d.document_id
      where l.receipt_id=r.id and d.document_id=p_document_id and doc_.organization_id=org
    ) order by r.id for share;
    perform 1 from public.commercial_documents where id=p_document_id and organization_id=org for update;
  end if;
  select * into doc from public.commercial_documents
    where id=p_document_id and organization_id=org and document_type='delivery_note';
  if not found then
    raise exception 'DDT non trovato.' using errcode='P0002';
  end if;
  if p_expected is not null then
    perform 1 from public.purchase_receipt_lines l
      join public.purchase_receipts r on r.id=l.receipt_id and r.organization_id=org
      join public.document_line_items d on d.receipt_line_id=l.id
      where d.document_id=doc.id order by l.id for share of l;
    perform 1 from public.document_line_items where document_id=doc.id order by id for update;
    -- Stesso blocco di record_ingredient_price_event, in ordine stabile.
    perform 1 from public.ingredient_products i
      join public.purchase_receipt_lines l on l.product_id=i.id
      join public.document_line_items d on d.receipt_line_id=l.id
      where i.organization_id=org and d.document_id=doc.id order by i.id for update of i;
  end if;

  select exists (select from public.commercial_documents c where c.organization_id=org
    and c.twin_document_id=doc.id and c.twin_relation='correction') into corrected;

  with candidates as (
    select d.id, d.position, d.description, d.receipt_line_id, d.line_total, d.quantity, d.normalized_price,
      i.id as product_id, i.name, i.unit, i.unit_price, pack.uncertain,
      case
        when corrected or doc.document_status='anomaly' then 'check'
        when i.id is null or not i.is_active or r.status='cancelled' or l.part_of is not null
          or l.document_position is distinct from d.position or d.position is null
          or (d.ingredient_product_id is not null and d.ingredient_product_id<>i.id)
          or (doc.supplier_id is not null and doc.supplier_id is distinct from r.supplier_id)
          -- Anche un residuo iniziale pari a zero chiude la riga della 147.
          or not (l.qty_posted>0 or (r.initial_stock and r.status='completed' and r.source_document_id=doc.id)
            or exists (select from public.purchase_receipt_lines part
            where part.part_of=l.id and part.receipt_id=r.id and part.product_id=i.id and part.qty_posted>0))
          then 'unlinked'
        when exists (select from public.ingredient_price_events e where e.source_id=d.id
          and e.source='ddt_provisional' and e.organization_id=org) then 'applied'
        when i.unit_price is not null then 'existing'
        when pack.uncertain then 'check'
        -- Le quantità qui sono quelle del documento convertite nell'unità di magazzino.
        -- Una consegna parziale non rende il prezzo per unità più alto.
        when d.source<>'document_read' or d.price_status is distinct from 'document_only'
          or d.quantity is null or d.quantity<=0 or d.quantity='NaN'::numeric
          or d.line_total is null or d.line_total<=0 or d.line_total='NaN'::numeric
          or d.normalized_price is null or d.normalized_price<=0 or d.normalized_price='NaN'::numeric
          or d.normalized_unit is distinct from i.unit or d.unit is distinct from i.unit
          or round(d.line_total/nullif(d.quantity,0),8) is distinct from d.normalized_price
          then 'check'
        else 'apply'
      end as status
    from public.document_line_items d
    left join public.purchase_receipt_lines l on l.id=d.receipt_line_id
    left join public.purchase_receipts r on r.id=l.receipt_id and r.organization_id=org
    left join public.ingredient_products i on i.id=l.product_id and i.organization_id=r.organization_id
    -- Nei DDT storici anche «1 pz» può indicare una confezione.
    -- Come in suggestedPack, escludiamo i formati già espressi in singoli.
    cross join lateral (
      select i.unit='pz' and l.pack_size is null and exists (
        select from regexp_matches(lower(normalize(d.description,NFKC)),
          '(?:\m(?:pz|pezzi|pcs)\.?\s*([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{1,6})\M|(?:^|[^0-9.,x/[:alpha:]])([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{1,6})\s*(?:pz|pezzi|pcs)\M)', 'g') m
        where replace(coalesce(m[1],m[2]),'.','')::numeric > coalesce(d.doc_quantity,d.quantity,0)
      ) as uncertain
    ) pack
    where d.document_id=doc.id
  ), ranked as (
    select c.*, min(normalized_price) over w as lo, max(normalized_price) over w as hi,
      row_number() over (partition by product_id,status order by position,id) as pos
    from candidates c window w as (partition by product_id,status)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'lineId',id,'position',position,'receiptLineId',receipt_line_id,'productId',product_id,
      'name',coalesce(name,description),'unit',unit,'before',unit_price,
      'checkPack',coalesce(uncertain,false),
      'price',case when status='apply' then normalized_price end,
      'status',case when status='apply' and lo<>hi then 'conflict'
                    when status='apply' and pos>1 then 'duplicate' else status end
    ) order by position,id),'[]'::jsonb) into rows_ from ranked;

  fp := encode(sha256(convert_to(jsonb_build_array(org,doc.id,doc.document_date,doc.document_number,
    doc.supplier_id,doc.document_status,rows_)::text,'UTF8')),'hex');
  if p_expected is null then
    return jsonb_build_object('fingerprint',fp,'rows',rows_);
  end if;
  if p_expected<>fp then
    raise exception 'Il DDT o i prezzi sono cambiati. Controlla la nuova proposta.' using errcode='P0290';
  end if;
  for item in select value from jsonb_array_elements(rows_) where value->>'status'='apply' loop
    perform public.record_ingredient_price_event(org,(item->>'productId')::uuid,(item->>'price')::numeric,
      (item->>'unit')::public.unit_of_measure,'ddt_provisional',(item->>'lineId')::uuid,auth.uid(),
      'Prezzo provvisorio dal DDT '||coalesce(doc.document_number,'senza numero')||' del '||to_char(doc.document_date,'DD/MM/YYYY'));
    n := n+1;
  end loop;
  if n=0 then
    raise exception 'Nessun prezzo provvisorio da applicare.' using errcode='P0290';
  end if;
  result := jsonb_build_object('applied',n,'replayed',false);
  perform public.command_store(org,p_request_key,'documents.ddt_prices',cmd_hash,result);
  return result;
end;
$$;
revoke all on function public.ddt_prices(uuid,text,uuid) from public,anon;
grant execute on function public.ddt_prices(uuid,text,uuid) to authenticated;
commit;
