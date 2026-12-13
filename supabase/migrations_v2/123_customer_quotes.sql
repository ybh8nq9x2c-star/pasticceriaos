-- 123. Dal preventivo alla prenotazione e al piano di lavoro. L'acconto richiesto
-- non è un versamento. L'incasso al ritiro è distinto dalla vendita al banco.
begin;

create table public.customer_quotes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  number bigint generated always as identity unique,
  revision integer not null default 1 check (revision > 0),
  status text not null default 'draft' check (status in ('draft','accepted','declined')),
  customer_name text not null,
  customer_phone text,
  customer_email text,
  pickup_date date not null,
  pickup_time time,
  notes text,
  items jsonb not null check (jsonb_typeof(items)='array' and jsonb_array_length(items) between 1 and 100),
  total_amount numeric(10,2) not null check (total_amount > 0),
  deposit_requested numeric(10,2) not null default 0 check (deposit_requested between 0 and total_amount),
  photo_path text,
  order_id uuid unique references public.customer_orders(id),
  plan_id uuid references public.production_plans(id) on delete set null,
  plan_status text check (plan_status in ('covered','updated','partial','manual')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status='accepted')=(order_id is not null) and (status='accepted')=(plan_status is not null))
);
create index customer_quotes_org_date on public.customer_quotes(organization_id,pickup_date,number);
create index customer_quotes_plan on public.customer_quotes(plan_id);
create index customer_quotes_author on public.customer_quotes(created_by);
create index customer_quotes_editor on public.customer_quotes(updated_by);

-- L'eventuale acconto ricevuto alla creazione resta sulla testata (029). Qui si
-- registrano solo versamenti e restituzioni successivi, sempre di importo positivo.
create table public.customer_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.customer_orders(id),
  kind text not null check (kind in ('deposit','balance','refund')),
  amount numeric(10,2) not null check (amount > 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index customer_payments_order on public.customer_payments(order_id,created_at,id);
create index customer_payments_org on public.customer_payments(organization_id,created_at);
create index customer_payments_author on public.customer_payments(created_by);

alter table public.customer_quotes enable row level security;
alter table public.customer_payments enable row level security;
revoke all on public.customer_quotes,public.customer_payments from public,anon,authenticated;
grant select on public.customer_quotes,public.customer_payments to authenticated;
revoke all on sequence public.customer_quotes_number_seq from public,anon,authenticated;

create policy customer_quotes_org on public.customer_quotes for select to authenticated
  using (organization_id=(select public.current_organization_id()) and (select public.current_account_type())='customer');
create policy customer_payments_org on public.customer_payments for select to authenticated
  using (organization_id=(select public.current_organization_id()) and (select public.current_account_type())='customer');

-- Un oggetto per caricamento. Nessuna sovrascrittura o cancellazione via client.
do $$
begin
  if to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null then
    insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
    values ('customer-quotes','customer-quotes',false,5242880,array['image/jpeg','image/png','image/webp']);
    create policy customer_quotes_photos_read on storage.objects for select to authenticated
      using (bucket_id='customer-quotes' and split_part(name,'/',1)=(select public.current_organization_id())::text
        and (select public.current_account_type())='customer' and (select public.current_org_role()) in ('owner','baker'));
    create policy customer_quotes_photos_insert on storage.objects for insert to authenticated
      with check (bucket_id='customer-quotes' and split_part(name,'/',1)=(select public.current_organization_id())::text
        and (select public.current_account_type())='customer' and (select public.current_org_role()) in ('owner','baker')
        and name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.](jpg|jpeg|png|webp)$');
  end if;
end $$;

-- Controlli comuni alla prenotazione diretta e al preventivo. Il totale dipende
-- solo dalle righe e resta sconosciuto se manca anche un solo prezzo.
create function public.customer_items_total(p_org uuid,p_items jsonb,p_quote boolean)
returns numeric language plpgsql security invoker set search_path = pg_catalog as $$
declare
  item jsonb; price numeric; total numeric:=0;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0
     or (p_quote and jsonb_array_length(p_items)>100) then
    raise exception 'Controlla il numero degli articoli.' using errcode='P0042';
  end if;
  -- Il riferimento alla ricetta va controllato anche quando il preventivo viene accettato.
  if exists (
    select from jsonb_array_elements(p_items) e
    where nullif(e->>'recipe_id','') is not null and not exists (
      select from public.recipes r where r.id=(e->>'recipe_id')::uuid and r.organization_id=p_org
        and (not p_quote or r.is_active)
    )
  ) then
    raise exception 'Controlla le ricette selezionate e quelle non più attive.' using errcode='P0045';
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item)<>'object'
       or coalesce(item->>'quantity','') !~ '^[1-9][0-9]{0,8}$'
       or jsonb_typeof(item->'description') is distinct from 'string'
       or coalesce(item->>'description','') !~ '[^[:space:]]'
       or (p_quote and ((item->>'quantity')::int>100000 or length(item->>'description')>300
         or length(item->>'notes')>500 or jsonb_typeof(item->'notes') not in ('null','string')
         or (item->>'recipe_id' is not null and item->>'recipe_id' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
         or jsonb_typeof(item->'quantity') is distinct from 'number'
         or jsonb_typeof(item->'unit_price') is distinct from 'number'
         or item - array['recipe_id','description','quantity','unit_price','notes'] <> '{}'::jsonb)) then
      raise exception 'Controlla descrizione, quantità e prezzo degli articoli.' using errcode='P0042';
    end if;
    price:=nullif(item->>'unit_price','')::numeric;
    if price not between 0 and 99999999.99 or price<>round(price,2) then
      raise exception 'Usa prezzi non negativi con al massimo due decimali.' using errcode='P0042';
    end if;
    total:=total+(item->>'quantity')::int*price;
  end loop;
  if total>99999999.99 or (p_quote and coalesce(total,0)<=0) then
    raise exception 'Controlla il totale degli articoli.' using errcode='P0042';
  end if;
  return total;
exception when data_exception then
  raise exception 'Controlla le righe della prenotazione.' using errcode='P0042';
end $$;
revoke all on function public.customer_items_total(uuid,jsonb,boolean) from public,anon,authenticated;

-- La stessa firma a 8 parametri della 074 viene usata anche dall'overload con chiave.
-- Si controllano gli importi PRIMA della conversione a numeric(10,2).
create or replace function public.create_customer_order(
  p_customer_name text,p_customer_phone text,p_customer_email text,p_pickup_date date,p_pickup_time time,
  p_notes text,p_deposit_paid numeric,p_items jsonb
) returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid:=public.current_organization_id();
  booking uuid; total numeric;
begin
  perform public.assert_org_writer('create_customer_order');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  total:=public.customer_items_total(org,p_items,false);
  if p_deposit_paid not between 0 and coalesce(total,0) or p_deposit_paid<>round(p_deposit_paid,2) then
    raise exception 'Per registrare l’acconto indica tutti i prezzi e controlla che non superi il totale.' using errcode='P0042';
  end if;
  insert into public.customer_orders(organization_id,customer_name,customer_phone,customer_email,pickup_date,pickup_time,
    notes,total_amount,deposit_paid,created_by)
  values(org,p_customer_name,nullif(trim(p_customer_phone),''),nullif(trim(p_customer_email),''),
    p_pickup_date,p_pickup_time,nullif(trim(p_notes),''),total,p_deposit_paid,auth.uid())
  returning id into booking;
  insert into public.customer_order_items(customer_order_id,recipe_id,description,quantity,unit_price,notes,sort_order)
    select booking,nullif(e->>'recipe_id','')::uuid,e->>'description',(e->>'quantity')::int,
      nullif(e->>'unit_price','')::numeric,nullif(trim(e->>'notes'),''),ord-1
    from jsonb_array_elements(p_items) with ordinality as t(e,ord);
  return booking;
end $$;
revoke all on function public.create_customer_order(text,text,text,date,time,text,numeric,jsonb) from public,anon;
grant execute on function public.create_customer_order(text,text,text,date,time,text,numeric,jsonb) to authenticated;

-- Rimangono disponibili il cambio stato della prenotazione e l'associazione
-- di una ricetta a una riga libera. Non si può riscrivere il valore pattuito.
create function public.guard_customer_terms() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if not public.is_direct_client_write() then return coalesce(new,old); end if;
  if tg_table_name='customer_orders' then
    if (tg_op='INSERT' and (new.total_amount is not null or new.deposit_paid is not null))
      or (tg_op='UPDATE' and (old.id,old.organization_id,old.total_amount,old.deposit_paid,old.request_key)
        is distinct from (new.id,new.organization_id,new.total_amount,new.deposit_paid,new.request_key))
      or (tg_op='DELETE' and (old.total_amount is not null or coalesce(old.deposit_paid,0)>0)) then
      raise exception 'Per gli importi usa la registrazione della prenotazione o di un pagamento.' using errcode='P0051';
    end if;
  else
    -- Il lock della FK arriverebbe dopo questo trigger. Aspetta qui se un
    -- operatore sta completando i prezzi e rileggi il totale prima di inserire.
    if tg_op='INSERT' then
      perform 1 from public.customer_orders where id=new.customer_order_id for key share;
    end if;
    if tg_op<>'DELETE' and new.recipe_id is not null and not exists (
      select from public.recipes where id=new.recipe_id and organization_id=public.current_organization_id()
    ) then
      raise exception 'Ricetta non disponibile.' using errcode='P0045';
    end if;
    if tg_op='UPDATE' and (old.id,old.customer_order_id,old.unit_price)
       is distinct from (new.id,new.customer_order_id,new.unit_price) then
      raise exception 'Non puoi spostare la riga o cambiare il prezzo pattuito.' using errcode='P0051';
    end if;
    if coalesce(new.unit_price,old.unit_price) is not null or exists (
      select from public.customer_orders o where o.id=coalesce(new.customer_order_id,old.customer_order_id)
        and (o.total_amount is not null or coalesce(o.deposit_paid,0)>0)
    ) then
      if tg_op<>'UPDATE' or (to_jsonb(old)-'recipe_id')<>(to_jsonb(new)-'recipe_id')
        or (old.recipe_id is not null and old.recipe_id is distinct from new.recipe_id) then
        raise exception 'Non puoi modificare le righe con un prezzo concordato.' using errcode='P0051';
      end if;
    end if;
  end if;
  return coalesce(new,old);
end $$;
revoke all on function public.guard_customer_terms() from public,anon,authenticated;
create trigger zz_customer_terms before insert or update or delete on public.customer_orders
  for each row execute function public.guard_customer_terms();
create trigger zz_customer_terms before insert or update or delete on public.customer_order_items
  for each row execute function public.guard_customer_terms();

create function public.save_customer_quote(p_id uuid,p_revision integer,p_input jsonb,p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid:=public.current_organization_id();
  fingerprint text:=md5(jsonb_build_array(auth.uid(),p_id,p_revision,p_input)::text);
  result jsonb;
  q public.customer_quotes%rowtype;
begin
  perform public.assert_org_writer('save_customer_quote');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  if p_request_key is null or (p_id is null)<>(p_revision is null) then
    raise exception 'Riapri il preventivo e riprova.' using errcode='P0042';
  end if;
  result:=public.command_replay(org,p_request_key,'customers.quote',fingerprint);
  if result is not null then return result; end if;
  if p_id is not null then
    select * into q from public.customer_quotes where id=p_id and organization_id=org for update;
    if not found then raise exception 'Preventivo non trovato.' using errcode='P0002'; end if;
    if q.revision<>p_revision or q.status<>'draft' then
      raise exception 'Il preventivo è cambiato o è stato chiuso. Rileggilo prima di continuare.' using errcode='P0290';
    end if;
  end if;
  if jsonb_typeof(p_input) is distinct from 'object'
    or jsonb_typeof(p_input->'customer_name') is distinct from 'string'
    or not (p_input->>'customer_name' ~ '[^[:space:]]')
    or length(p_input->>'customer_name')>200
    or length(p_input->>'customer_phone')>50 or length(p_input->>'customer_email')>320
    or length(p_input->>'notes')>2000
    or coalesce(p_input->>'pickup_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or nullif(p_input->>'pickup_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:00)?$'
    or exists (select from jsonb_each(p_input) x where x.key in ('notes','customer_phone','customer_email','photo_path')
               and jsonb_typeof(x.value) not in ('null','string'))
    or jsonb_typeof(p_input->'deposit_requested') not in ('null','number') then
    raise exception 'Controlla i dati del cliente e il ritiro.' using errcode='P0042';
  end if;
  q.customer_name:=btrim(p_input->>'customer_name');
  q.customer_phone:=nullif(btrim(p_input->>'customer_phone'),'');
  q.customer_email:=nullif(btrim(p_input->>'customer_email'),'');
  q.notes:=nullif(btrim(p_input->>'notes'),'');
  q.pickup_date:=(p_input->>'pickup_date')::date;
  q.pickup_time:=nullif(p_input->>'pickup_time','')::time;
  if q.pickup_date<(now() at time zone 'Europe/Rome')::date then
    raise exception 'La data del ritiro è già passata.' using errcode='P0042';
  end if;
  q.items:=p_input->'items';
  q.total_amount:=public.customer_items_total(org,q.items,true);
  q.deposit_requested:=coalesce((p_input->>'deposit_requested')::numeric,0);
  if q.deposit_requested not between 0 and q.total_amount
     or q.deposit_requested<>(p_input->>'deposit_requested')::numeric then
    raise exception 'L’acconto richiesto non può superare il totale. Usa al massimo due decimali.' using errcode='P0042';
  end if;
  q.photo_path:=nullif(p_input->>'photo_path','');
  if q.photo_path is not null then
    if split_part(q.photo_path,'/',1)<>org::text
      or q.photo_path !~ '^[0-9a-f-]{36}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.](jpg|jpeg|png|webp)$'
      or to_regclass('storage.objects') is null then
      raise exception 'Controlla la foto allegata.' using errcode='P0042';
    end if;
    if not exists (select from storage.objects where bucket_id='customer-quotes' and name=q.photo_path) then
      raise exception 'La foto non risulta caricata. Riprova.' using errcode='P0042';
    end if;
  end if;
  if p_id is null then
    insert into public.customer_quotes(organization_id,customer_name,customer_phone,customer_email,pickup_date,
      pickup_time,notes,items,total_amount,deposit_requested,photo_path,created_by,updated_by)
      values(org,q.customer_name,q.customer_phone,q.customer_email,q.pickup_date,q.pickup_time,q.notes,q.items,
        q.total_amount,q.deposit_requested,q.photo_path,auth.uid(),auth.uid()) returning id into q.id;
  else
    update public.customer_quotes set customer_name=q.customer_name,customer_phone=q.customer_phone,
      customer_email=q.customer_email,pickup_date=q.pickup_date,pickup_time=q.pickup_time,notes=q.notes,items=q.items,
      total_amount=q.total_amount,deposit_requested=q.deposit_requested,photo_path=q.photo_path,
      revision=revision+1,updated_by=auth.uid(),updated_at=now() where id=p_id and organization_id=org;
  end if;
  result:=jsonb_build_object('id',q.id,'replayed',false);
  perform public.command_store(org,p_request_key,'customers.quote',fingerprint,result);
  return result;
exception when data_exception then
  raise exception 'Controlla date e importi del preventivo.' using errcode='P0042';
end $$;
revoke all on function public.save_customer_quote(uuid,integer,jsonb,uuid) from public,anon;
grant execute on function public.save_customer_quote(uuid,integer,jsonb,uuid) to authenticated;

-- Stessa copertura di pickup-coverage.ts. Sul piano del giorno entrano le sole
-- dosi mancanti delle ricette di questa prenotazione. Restano le note, gli id,
-- le righe per il banco e le dosi già registrate. Nessun movimento di magazzino.
create function public.cover_customer_order(p_org uuid,p_order_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  booking public.customer_orders%rowtype;
  plan public.production_plans%rowtype;
  line record;
  missing boolean:=false; changed boolean:=false; known boolean:=false;
  pos integer;
begin
  select * into booking from public.customer_orders where id=p_order_id and organization_id=p_org for update;
  if not found then raise exception 'Prenotazione non trovata.' using errcode='P0002'; end if;
  if booking.status in ('cancelled','delivered') or booking.pickup_date<(now() at time zone 'Europe/Rome')::date then
    raise exception 'Non puoi pianificare una prenotazione chiusa o passata.' using errcode='P0290';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_day:'||p_org::text||':'||booking.pickup_date::text,0));
  perform 1 from public.customer_order_items where customer_order_id=p_order_id order by id for update;
  select * into plan from public.production_plans
    where organization_id=p_org and plan_date=booking.pickup_date for update;
  if plan.id is not null then
    perform 1 from public.production_plan_items where production_plan_id=plan.id order by recipe_id for update;
  end if;
  if plan.id is null or plan.status='draft' then
    select coalesce(max(sort_order),-1) into pos from public.production_plan_items where production_plan_id=plan.id;
    for line in
      with requested as (
        select distinct i.recipe_id from public.customer_order_items i where i.customer_order_id=p_order_id
      ), demand as (
        select i.recipe_id,sum(i.quantity) as qty from public.customer_orders o
        join public.customer_order_items i on i.customer_order_id=o.id
        join requested q on q.recipe_id=i.recipe_id
        where o.organization_id=p_org and o.pickup_date=booking.pickup_date and o.status<>'cancelled'
        group by i.recipe_id
      ), produced as (
        select recipe_id,sum(quantity_delta) as qty from public.finished_goods_movements
        where organization_id=p_org and movement_type='production_output'
          and reference_type='production_plan' and reference_id=plan.id group by recipe_id
      )
      select q.recipe_id,
        case when r.is_active and r.yield_unit='pz' and r.yield_quantity>0 then
          ceil((d.qty-coalesce(m.qty,coalesce(i.posted_batch_count,0)::numeric*r.yield_quantity))/r.yield_quantity)
            - coalesce(i.batch_count-i.posted_batch_count,0)
        end as extra
      from requested q
      left join public.recipes r on r.id=q.recipe_id and r.organization_id=p_org
      left join demand d on d.recipe_id=q.recipe_id
      left join produced m on m.recipe_id=q.recipe_id
      left join public.production_plan_items i on i.recipe_id=q.recipe_id and i.production_plan_id=plan.id
      order by q.recipe_id
    loop
      if line.extra is null or line.extra>100000 then
        missing:=true;
        continue;
      end if;
      known:=true;
      if line.extra<=0 then continue; end if;
      if plan.id is null then
        -- Se nel frattempo è nato un piano da un'altra schermata, si riparte
        -- dalla nuova bozza e dai dati correnti senza sovrascriverne le righe.
        begin
          plan.id:=public.save_production_plan(null,booking.pickup_date,null,null);
        exception when unique_violation then
          raise exception 'Il piano è appena cambiato. Controlla la giornata e riprova.' using errcode='P0290';
        end;
      end if;
      pos:=pos+1;
      insert into public.production_plan_items as i(production_plan_id,recipe_id,batch_count,sort_order)
        values(plan.id,line.recipe_id,line.extra::integer,pos)
      on conflict(production_plan_id,recipe_id) do update set batch_count=i.batch_count+excluded.batch_count;
      changed:=true;
    end loop;
    if changed then
      update public.production_plans set updated_at=now() where id=plan.id and organization_id=p_org;
    end if;
  end if;
  return jsonb_build_object('order_id',p_order_id,'plan_id',plan.id,'replayed',false,
    'plan_status',case when not known then 'manual' when missing then 'partial'
                       when changed then 'updated' else 'covered' end);
end $$;
revoke all on function public.cover_customer_order(uuid,uuid) from public,anon,authenticated;

create function public.plan_customer_order(p_order_id uuid,p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid:=public.current_organization_id();
  fingerprint text:=md5(jsonb_build_array(auth.uid(),p_order_id)::text);
  result jsonb;
begin
  perform public.assert_org_writer('plan_customer_order');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  if p_request_key is null then raise exception 'Riapri la prenotazione e riprova.' using errcode='P0042'; end if;
  result:=public.command_replay(org,p_request_key,'customers.plan',fingerprint);
  if result is not null then return result; end if;
  result:=public.cover_customer_order(org,p_order_id);
  update public.customer_quotes set plan_id=(result->>'plan_id')::uuid, plan_status=result->>'plan_status',
    updated_at=now(),updated_by=auth.uid()
    where organization_id=org and order_id=p_order_id and status='accepted';
  perform public.command_store(org,p_request_key,'customers.plan',fingerprint,result);
  return result;
end $$;
revoke all on function public.plan_customer_order(uuid,uuid) from public,anon;
grant execute on function public.plan_customer_order(uuid,uuid) to authenticated;

create function public.decide_customer_quote(p_id uuid,p_revision integer,p_accept boolean,p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid:=public.current_organization_id();
  fingerprint text:=md5(jsonb_build_array(auth.uid(),p_id,p_revision,p_accept)::text);
  result jsonb;
  q public.customer_quotes%rowtype;
begin
  perform public.assert_org_writer('decide_customer_quote');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  if p_request_key is null or p_accept is null or p_revision is null then
    raise exception 'Riapri il preventivo e riprova.' using errcode='P0042';
  end if;
  result:=public.command_replay(org,p_request_key,'customers.decide',fingerprint);
  if result is not null then return result; end if;
  select * into q from public.customer_quotes where id=p_id and organization_id=org for update;
  if not found then raise exception 'Preventivo non trovato.' using errcode='P0002'; end if;
  if q.status<>'draft' or q.revision<>p_revision then
    raise exception 'Il preventivo è già chiuso o è cambiato. Rileggilo prima di continuare.' using errcode='P0290';
  end if;
  if p_accept then
    if q.pickup_date<(now() at time zone 'Europe/Rome')::date then
      raise exception 'Aggiorna la data di ritiro prima di confermare.' using errcode='P0290';
    end if;
    perform public.customer_items_total(org,q.items,true);
    q.order_id:=public.create_customer_order(q.customer_name,q.customer_phone,q.customer_email,
      q.pickup_date,q.pickup_time,q.notes,0,q.items);
    update public.customer_orders set status='confirmed' where id=q.order_id and organization_id=org;
    result:=public.cover_customer_order(org,q.order_id);
    q.plan_id:=(result->>'plan_id')::uuid;
    q.plan_status:=result->>'plan_status';
  end if;
  update public.customer_quotes set status=case when p_accept then 'accepted' else 'declined' end,
    order_id=q.order_id,plan_id=q.plan_id,plan_status=q.plan_status,revision=revision+1,updated_by=auth.uid(),updated_at=now()
    where id=p_id and organization_id=org;
  result:=jsonb_build_object('id',p_id,'order_id',q.order_id,'plan_id',q.plan_id,
    'plan_status',q.plan_status,'replayed',false);
  perform public.command_store(org,p_request_key,'customers.decide',fingerprint,result);
  return result;
end $$;
revoke all on function public.decide_customer_quote(uuid,integer,boolean,uuid) from public,anon;
grant execute on function public.decide_customer_quote(uuid,integer,boolean,uuid) to authenticated;

-- Un lock per prenotazione, preso anche se i due comandi hanno chiavi diverse.
-- Dopo il lock la somma include gli incassi di chi ha preceduto l'operatore.
create function public.record_customer_payment(
  p_order_id uuid,p_kind text,p_amount numeric,p_expected_paid numeric,p_request_key uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid:=public.current_organization_id();
  fingerprint text:=md5(jsonb_build_array(auth.uid(),p_order_id,p_kind,p_amount,p_expected_paid)::text);
  result jsonb;
  booking public.customer_orders%rowtype;
  paid numeric; due numeric; movement uuid;
begin
  perform public.assert_org_writer('record_customer_payment');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  if p_request_key is null or p_kind is null or p_kind not in ('deposit','balance','refund')
    or p_amount is null or p_amount not between 0.01 and 99999999.99 or p_amount<>round(p_amount,2)
    or p_expected_paid is null or p_expected_paid not between 0 and 99999999.99 then
    raise exception 'Controlla tipo di pagamento e importo. Usa al massimo due decimali.' using errcode='P0042';
  end if;
  result:=public.command_replay(org,p_request_key,'customers.payment',fingerprint);
  if result is not null then return result; end if;
  select * into booking from public.customer_orders where id=p_order_id and organization_id=org for update;
  if not found then raise exception 'Prenotazione non trovata.' using errcode='P0002'; end if;
  select coalesce(booking.deposit_paid,0) + coalesce(sum(case when kind='refund' then -amount else amount end),0)
    into paid from public.customer_payments where organization_id=org and order_id=p_order_id;
  if p_expected_paid<>paid then
    raise exception 'I pagamenti sono cambiati. Controlla il saldo aggiornato.' using errcode='P0290';
  end if;
  due:=booking.total_amount-paid;
  if p_kind='refund' then
    if p_amount>paid then
      raise exception 'Non puoi restituire più di quanto hai ricevuto.' using errcode='P0042';
    end if;
    paid:=paid-p_amount;
  else
    if booking.status='cancelled' then
      raise exception 'La prenotazione è stata annullata. Puoi registrare solo una restituzione.' using errcode='P0290';
    end if;
    if due is null or due<p_amount or (p_kind='balance' and p_amount<>due) then
      raise exception 'Controlla il totale e l’importo ancora da incassare.' using errcode='P0042';
    end if;
    paid:=paid+p_amount;
  end if;
  insert into public.customer_payments(organization_id,order_id,kind,amount,created_by)
    values(org,p_order_id,p_kind,p_amount,auth.uid()) returning id into movement;
  result:=jsonb_build_object('id',movement,'paid',paid,'replayed',false);
  perform public.command_store(org,p_request_key,'customers.payment',fingerprint,result);
  return result;
end $$;
revoke all on function public.record_customer_payment(uuid,text,numeric,numeric,uuid) from public,anon;
grant execute on function public.record_customer_payment(uuid,text,numeric,numeric,uuid) to authenticated;

-- Completa il prezzo delle prenotazioni dirette, anche per chi usa una cassa POS.
-- La chiave della riga permette di ricevere gli articoli in qualunque ordine.
create function public.complete_customer_prices(p_order_id uuid,p_items jsonb,p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  org uuid:=public.current_organization_id();
  fingerprint text:=md5(jsonb_build_array(auth.uid(),p_order_id,p_items)::text);
  result jsonb; by_id jsonb; supplied jsonb;
  booking public.customer_orders%rowtype;
  item public.customer_order_items%rowtype;
  total numeric; paid numeric; price numeric; matched integer:=0;
begin
  perform public.assert_org_writer('complete_customer_prices');
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'Operazione riservata alla pasticceria.' using errcode='P0050';
  end if;
  if p_request_key is null then
    raise exception 'Manca la chiave della richiesta.' using errcode='P0042';
  end if;
  result:=public.command_replay(org,p_request_key,'customers.prices',fingerprint);
  if result is not null then return result; end if;
  select * into booking from public.customer_orders where id=p_order_id and organization_id=org for update;
  if not found then raise exception 'Prenotazione non trovata.' using errcode='P0002'; end if;
  if booking.status='cancelled' or booking.total_amount is not null then
    raise exception 'Prenotazione annullata o prezzi già completi. Riapri la prenotazione.' using errcode='P0290';
  end if;
  total:=public.customer_items_total(org,p_items,false);
  if total is null or exists (
    select from jsonb_array_elements(p_items) e
    where jsonb_typeof(e->'id') is distinct from 'string'
      or jsonb_typeof(e->'quantity') is distinct from 'number'
      or jsonb_typeof(e->'unit_price') is distinct from 'number'
      or e - array['id','description','quantity','unit_price'] <> '{}'::jsonb
  ) then
    raise exception 'Indica il prezzo di ogni articolo.' using errcode='P0042';
  end if;
  select jsonb_object_agg(e->>'id',e) into by_id from jsonb_array_elements(p_items) e;
  for item in select * from public.customer_order_items where customer_order_id=p_order_id order by id for update loop
    supplied:=by_id->(item.id::text);
    price:=(supplied->>'unit_price')::numeric;
    if supplied is null or (supplied->>'quantity')::int is distinct from item.quantity
       or supplied->>'description' is distinct from item.description
       or (item.unit_price is not null and price is distinct from item.unit_price) then
      raise exception 'Articoli o prezzi cambiati. Riapri la prenotazione.' using errcode='P0290';
    end if;
    matched:=matched+1;
    if item.unit_price is null then
      update public.customer_order_items set unit_price=price where id=item.id;
    end if;
  end loop;
  if matched<>jsonb_array_length(p_items) then
    raise exception 'Controlla le righe della prenotazione.' using errcode='P0290';
  end if;
  select coalesce(booking.deposit_paid,0) + coalesce(sum(case when kind='refund' then -amount else amount end),0)
    into paid from public.customer_payments where organization_id=org and order_id=p_order_id;
  if total<paid then
    raise exception 'Il totale è inferiore a quanto già incassato.' using errcode='P0042';
  end if;
  update public.customer_orders set total_amount=total where id=p_order_id and organization_id=org;
  result:=jsonb_build_object('id',p_order_id,'replayed',false);
  perform public.command_store(org,p_request_key,'customers.prices',fingerprint,result);
  return result;
end $$;
revoke all on function public.complete_customer_prices(uuid,jsonb,uuid) from public,anon;
grant execute on function public.complete_customer_prices(uuid,jsonb,uuid) to authenticated;

commit;
