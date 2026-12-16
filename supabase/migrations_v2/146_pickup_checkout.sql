-- 146. In manuale la conferma chiude il ritiro e registra la vendita.
-- Nessuna riscrittura dello storico. Restano recuperabili i ritiri già consegnati.
begin;

-- Il client può continuare a cambiare gli altri stati. Solo la cassa collegata
-- consente una consegna separata. Il viewer viene respinto prima dalla 103.
create function public.guard_pickup_delivery() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if not public.is_direct_client_write() then return new; end if;
  if tg_op='UPDATE' and old.status='delivered' then
    if new.status<>'delivered' then
      raise exception 'Il ritiro è già stato consegnato.' using errcode='P0290';
    end if;
    return new;
  end if;
  if new.status='delivered' and (tg_op='INSERT' or old.status<>'ready' or not exists (
    select from public.organizations where id=new.organization_id and sales_regime='pos'
  )) then
    raise exception 'Controlla lo stato del ritiro. In modalità manuale conferma insieme consegna e vendita.' using errcode='P0290';
  end if;
  return new;
end $$;
revoke all on function public.guard_pickup_delivery() from public,anon,authenticated;
create trigger zz_guard_pickup_delivery before insert or update of status on public.customer_orders
  for each row execute function public.guard_pickup_delivery();

create or replace function public.register_pickup_sale(p_order_id uuid, p_payload jsonb, p_expected_paid numeric,
                                            p_collect numeric, p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  org uuid := public.current_organization_id();
  booking public.customer_orders%rowtype;
  fingerprint text := md5(jsonb_build_array(p_order_id,p_payload-'sold_at',p_expected_paid,p_collect)::text);
  result jsonb;
  payment uuid;
  paid numeric;
  receipt_code text := btrim(p_payload->>'external_sale_id');
  sale_lines jsonb := '[]'::jsonb;
  sale_line jsonb;
  item record;
  price numeric;
  total numeric := 0;
  n integer := 0;
  linked integer := 0;
  marker uuid := gen_random_uuid();
begin
  perform public.assert_org_writer('register_pickup_sale');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  if p_request_key is null or p_collect is null or p_collect not between 0 and 99999999.99
    or p_expected_paid is null or p_expected_paid not between 0 and 99999999.99
    or receipt_code is null or receipt_code='' or p_payload->>'source' is distinct from 'manual'
    or jsonb_typeof(p_payload->'lines') is distinct from 'array' then
    raise exception 'Controlla i dati della vendita.' using errcode='P0042';
  end if;
  result := public.command_replay(org,p_request_key,'customers.sale',fingerprint);
  if result is not null then return result; end if;
  perform 1 from public.organizations where id=org and sales_regime='manual' for share;
  if not found then
    raise exception 'Registra la vendita con la cassa collegata.' using errcode='P0290';
  end if;
  select * into booking from public.customer_orders where id=p_order_id and organization_id=org for update;
  if not found or booking.status not in ('ready','delivered') then
    raise exception 'Verifica la prenotazione. Il ritiro deve essere pronto per la consegna.' using errcode='P0290';
  end if;
  -- Il blocco sulla prenotazione serializza le vendite. Gli storni rimangono nello storico.
  perform 1 from public.customer_order_sales link join public.sales sale on sale.id=link.sale_id
    where link.order_id=p_order_id and sale.status not in ('reversed','void') for update of sale;
  if found then
    raise exception 'La vendita di questo ritiro è già registrata. Riapri la prenotazione.' using errcode='P0290';
  end if;
  if (select count(*) from public.customer_order_sales where order_id=p_order_id)
     <> coalesce((p_payload->>'previous_sales')::integer,0) then
    raise exception 'La vendita è stata stornata. Riapri la prenotazione e verifica gli incassi.' using errcode='P0290';
  end if;
  -- Rilettura delle condizioni concordate. Il cassiere può completare un prezzo mancante
  -- ma non sostituire i pezzi o il prezzo accettato con quelli di una vecchia bozza.
  for item in select * from public.customer_order_items where customer_order_id=p_order_id order by sort_order,id for share loop
    sale_line := p_payload->'lines'->n;
    price := (sale_line->>'unit_price')::numeric;
    if price is null then
      raise exception 'Completa il prezzo di ogni articolo del ritiro.' using errcode='P0290';
    end if;
    if sale_line is null or (sale_line->>'quantity')::numeric is distinct from item.quantity
      or (item.unit_price is not null and price is distinct from item.unit_price)
      or (item.recipe_id is not null and (sale_line->>'recipe_id')::uuid is distinct from item.recipe_id)
      or price not between 0 and 99999999.99 or price<>round(price,2) then
      raise exception 'Le righe non coincidono con il ritiro. Riapri la prenotazione.' using errcode='P0290';
    end if;
    if nullif(sale_line->>'recipe_id','') is not null then
      linked:=linked+1;
    end if;
    if item.unit_price is null then
      update public.customer_order_items set unit_price=price where id=item.id;
    end if;
    total := total+price*item.quantity;
    sale_lines := sale_lines || jsonb_build_array(sale_line || jsonb_build_object(
      'external_product_ref',item.description, 'product_name_snapshot',item.description,
      'external_line_id',marker::text || '-' || n, 'sort_order',n,
      'status',case when nullif(sale_line->>'recipe_id','') is null then 'unlinked' else 'deducted' end,
      'line_amount',price*item.quantity));
    n:=n+1;
  end loop;
  if n=0 or n<>jsonb_array_length(p_payload->'lines')
     or (booking.total_amount is not null and total is distinct from booking.total_amount) then
    raise exception 'Verifica il totale e le righe della prenotazione.' using errcode='P0290';
  end if;
  -- Lo stesso lock della 123 serializza il saldo con acconti e rimborsi.
  -- Anche chi non sta incassando deve vedere il saldo corrente.
  select coalesce(booking.deposit_paid,0) + coalesce(sum(case when kind='refund' then -amount else amount end),0)
    into paid from public.customer_payments where organization_id=org and order_id=p_order_id;
  if paid<>p_expected_paid then
    raise exception 'I pagamenti sono cambiati. Riapri la prenotazione e verifica il saldo.' using errcode='P0290';
  end if;
  if booking.total_amount is null and total<paid then
    raise exception 'Il totale è inferiore a quanto già ricevuto. Verifica gli incassi.' using errcode='P0290';
  end if;
  if booking.total_amount is null then
    update public.customer_orders set total_amount=total where id=booking.id;
  end if;
  if p_collect>0 then
    payment := (public.record_customer_payment(p_order_id,'balance',p_collect,p_expected_paid,gen_random_uuid())->>'id')::uuid;
  end if;
  result := public.ingest_sale_with_effect(p_payload || jsonb_build_object(
    'source','manual','external_store_id','','external_sale_id',receipt_code,
    'status',case when linked=n then 'processed' when linked=0 then 'unlinked' else 'partially_linked' end,
    'customer_id',null,'total_amount',total,'lines',sale_lines));
  -- La RPC di vendita riusa l'id di uno scontrino preesistente. Solo una riga di questa
  -- transazione prova che non appartiene a un'altra vendita, anche tra scritture concorrenti.
  if not exists (select from public.sale_lines where organization_id=org and sale_id=(result->>'id')::uuid
                 and external_line_id=marker::text || '-0') then
    raise exception 'ID scontrino già usato. Nessuna nuova vendita o pagamento registrato.' using errcode='P0290';
  end if;
  insert into public.customer_order_sales(organization_id,order_id,sale_id,payment_id)
    values(org,p_order_id,(result->>'id')::uuid,payment);
  if booking.status='ready' then
    update public.customer_orders set status='delivered' where id=p_order_id and organization_id=org;
  end if;
  result := result || jsonb_build_object('replayed',false);
  perform public.command_store(org,p_request_key,'customers.sale',fingerprint,result);
  return result;
end $$;
revoke all on function public.register_pickup_sale(uuid,jsonb,numeric,numeric,uuid) from public,anon;
grant execute on function public.register_pickup_sale(uuid,jsonb,numeric,numeric,uuid) to authenticated;
commit;
