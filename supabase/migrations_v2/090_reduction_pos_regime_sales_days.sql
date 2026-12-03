-- =============================================================================
-- 090_reduction_pos_regime_sales_days.sql — Reduction System, fase R2 (ADR 015).
--
--   1) Regime vendite per organizzazione (manual | pos). Nel regime POS una
--      vendita nasce SOLO da uno scontrino della cassa: il divieto è nel database
--      (P0272), non nei pulsanti. Si attiva dal sito, dal titolare, solo con una
--      cassa collegata e verificata (P0273). Dal canale resta un'impostazione
--      vietata (088, P0261).
--   2) Identità della vendita con l'ambito del negozio/cassa: due casse con lo
--      stesso numero di scontrino non collidono più (audit §8).
--   3) Chiusura giornaliera della cassa (pos_day_closures): il riferimento
--      ESTERNO che permette di accorgersi di uno scontrino mai ricevuto.
--   4) Aggregati per giorno operativo Europe/Rome sull'INTERO periodo, separati
--      dalla lista paginata: sales_daily, sales_top_products, sales_for_day.
--      Un giorno senza flusso affidabile dalla cassa è «incompleto» o «senza
--      dati», mai zero.
--
-- ingest_sale e ingest_sale_system cambiano solo nel bersaglio di ON CONFLICT e
-- nella colonna external_store_id (corpo per il resto identico a 085/050).
-- =============================================================================

-- ── 1) Regime vendite ──────────────────────────────────────────────
alter table public.organizations
  add column if not exists sales_regime text not null default 'manual'
    constraint organizations_sales_regime_check check (sales_regime in ('manual', 'pos')),
  add column if not exists sales_regime_since timestamptz;
comment on column public.organizations.sales_regime is
  'manual = vendite dichiarate a mano · pos = solo scontrini della cassa (090, P0272). Si cambia con set_sales_regime.';

create or replace function public.set_sales_regime(p_regime text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org  uuid := public.current_organization_id();
  v_user uuid := auth.uid();
  v_old  text;
begin
  if v_user is null or v_org is null then
    raise exception 'set_sales_regime: sessione non valida' using errcode = 'P0001';
  end if;
  if not exists (select 1 from org_members where organization_id = v_org and user_id = v_user and role = 'owner') then
    raise exception 'Il regime delle vendite lo cambia solo il titolare.' using errcode = 'P0050';
  end if;
  if p_regime is null or p_regime not in ('manual', 'pos') then
    raise exception 'Regime non valido.' using errcode = 'P0001';
  end if;
  select sales_regime into v_old from organizations where id = v_org for update;
  if p_regime = 'pos' and not exists (
    select 1 from pos_configs where organization_id = v_org and is_active and verified_at is not null
  ) then
    raise exception 'Prima collega e verifica la cassa: senza un collegamento provato le vendite resterebbero senza fonte.'
      using errcode = 'P0273';
  end if;
  if v_old is distinct from p_regime then
    update organizations
       set sales_regime = p_regime,
           sales_regime_since = case when p_regime = 'pos' then now() else null end
     where id = v_org;
  end if;
  return jsonb_build_object('regime', p_regime, 'previous', v_old, 'changed', v_old is distinct from p_regime);
end;
$$;
revoke all on function public.set_sales_regime(text) from public, anon;
grant execute on function public.set_sales_regime(text) to authenticated;

-- Il divieto vale per QUALUNQUE scrittore (RPC, canale, chiamata diretta).
create or replace function public.sales_regime_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.source not like 'pos:%'
     and exists (select 1 from organizations o where o.id = new.organization_id and o.sales_regime = 'pos') then
    raise exception 'Qui le vendite arrivano solo dagli scontrini della cassa: una vendita inserita a mano sarebbe un doppione. Se manca uno scontrino, va recuperato dalla cassa.'
      using errcode = 'P0272';
  end if;
  return new;
end;
$$;
drop trigger if exists sales_regime_guard on public.sales;
create trigger sales_regime_guard before insert on public.sales
  for each row execute function public.sales_regime_guard();

-- ── 2) Identità della vendita nel suo negozio ──────────────────────
alter table public.sales add column if not exists external_store_id text not null default '';
comment on column public.sales.external_store_id is
  'Negozio/cassa che ha emesso lo scontrino (vuoto = sorgente senza ambito, es. manuale). Parte dell''identità (090).';

update public.sales s
   set external_store_id = e.external_store_id
  from public.pos_events e
 where e.sale_id = s.id and e.event_type = 'sale' and e.external_store_id <> '' and s.external_store_id = '';

alter table public.sales drop constraint if exists sales_external_unique;
alter table public.sales add constraint sales_external_unique
  unique (organization_id, source, external_store_id, external_sale_id);

CREATE OR REPLACE FUNCTION public.ingest_sale(p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
      product_name_snapshot, recipe_id, quantity, unit_price, status, exception, sort_order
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
      coalesce((v_line->>'sort_order')::int, 0)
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
$$;

CREATE OR REPLACE FUNCTION public.ingest_sale_system(p_org uuid, p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
      product_name_snapshot, recipe_id, quantity, unit_price, status, exception, sort_order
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
      coalesce((v_line->>'sort_order')::int, 0)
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
$$;
revoke all on function public.ingest_sale_system(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_sale_system(uuid, jsonb) to service_role;

-- ── 3) Chiusura giornaliera della cassa: il riferimento esterno ───
create table if not exists public.pos_day_closures (
  id                uuid        primary key default gen_random_uuid(),
  organization_id   uuid        not null references public.organizations(id) on delete cascade,
  provider          text        not null check (char_length(trim(provider)) > 0),
  external_store_id text        not null default '',
  business_day      date        not null,
  receipts_count    integer     not null check (receipts_count >= 0),
  total_cents       bigint      check (total_cents is null or total_cents >= 0),
  first_receipt     text,
  last_receipt      text,
  raw_payload       jsonb       not null default '{}'::jsonb,
  received_at       timestamptz not null default now(),
  constraint pos_day_closures_unique unique (organization_id, provider, external_store_id, business_day)
);
comment on table public.pos_day_closures is
  'Chiusura giornaliera dichiarata dalla cassa (numero di scontrini e totale per negozio e giorno operativo): serve a trovare gli scontrini mai ricevuti (090).';

alter table public.pos_day_closures enable row level security;
revoke all on public.pos_day_closures from public, anon, authenticated;
grant select on public.pos_day_closures to authenticated;
drop policy if exists pos_day_closures_select on public.pos_day_closures;
create policy pos_day_closures_select on public.pos_day_closures
  for select to authenticated using (organization_id = public.current_organization_id());

-- Scritta solo dal bordo POS (service role). L'ultima chiusura ricevuta per quel giorno vale.
create or replace function public.record_pos_day_closure(
  p_org uuid, p_provider text, p_store text, p_day date, p_receipts integer,
  p_total_cents bigint, p_first text, p_last text, p_raw jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare v_id uuid;
begin
  if p_org is null or p_day is null or p_receipts is null then
    raise exception 'record_pos_day_closure: dati mancanti' using errcode = 'P0001';
  end if;
  insert into pos_day_closures (organization_id, provider, external_store_id, business_day, receipts_count, total_cents, first_receipt, last_receipt, raw_payload)
  values (p_org, lower(p_provider), coalesce(p_store, ''), p_day, p_receipts, p_total_cents, nullif(p_first, ''), nullif(p_last, ''), coalesce(p_raw, '{}'::jsonb))
  on conflict (organization_id, provider, external_store_id, business_day) do update
    set receipts_count = excluded.receipts_count, total_cents = excluded.total_cents,
        first_receipt = excluded.first_receipt, last_receipt = excluded.last_receipt,
        raw_payload = excluded.raw_payload, received_at = now()
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.record_pos_day_closure(uuid, text, text, date, integer, bigint, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_pos_day_closure(uuid, text, text, date, integer, bigint, text, text, jsonb) to service_role;

-- ── 4) Aggregati per giorno operativo (Europe/Rome) ────────────────
create index if not exists idx_sales_org_sold_at on public.sales (organization_id, sold_at);

-- Una riga per OGNI giorno del periodo, anche senza vendite. `coverage`:
--   complete    chiusura della cassa presente e coerente con gli scontrini ricevuti
--   incomplete  scontrini ricevuti ma non registrati, oppure la chiusura ne dichiara di più / un totale diverso
--   unverified  scontrini della cassa presenti, nessuna chiusura con cui confrontarli
--   open        oggi: la giornata è in corso
--   no_data     regime POS, giorno passato, nulla dalla cassa: NON è zero
--   manual      giorno fuori dal regime POS: solo vendite dichiarate a mano
-- Importi: `gross_amount` = tutti gli scontrini del giorno; `reversed_amount` = quelli poi
-- annullati; `net_amount` = lordo − annullati. Nessuno di questi è un incasso: i pagamenti
-- non sono fra i dati ricevuti.
create or replace function public.sales_daily(p_from date, p_to date)
returns table (
  day date, receipts integer, pos_receipts integer, manual_receipts integer, reversed_receipts integer,
  gross_amount numeric, reversed_amount numeric, net_amount numeric, amount_missing integer,
  units_linked numeric, units_unlinked numeric, pending_events integer,
  closure_receipts integer, closure_amount numeric, missing_receipts integer, coverage text
)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_org   uuid := public.current_organization_id();
  v_today date := (now() at time zone 'Europe/Rome')::date;
  v_regime text;
  v_since  date;
begin
  if v_org is null then
    raise exception 'sales_daily: organizzazione non risolta' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Periodo non valido (al più 400 giorni).' using errcode = 'P0001';
  end if;
  select o.sales_regime, (o.sales_regime_since at time zone 'Europe/Rome')::date into v_regime, v_since
    from organizations o where o.id = v_org;

  return query
  with days as (select d::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d),
  s as (
    select (sa.sold_at at time zone 'Europe/Rome')::date as day,
           count(*)::int as receipts,
           (count(*) filter (where sa.source like 'pos:%'))::int as pos_receipts,
           (count(*) filter (where sa.source not like 'pos:%'))::int as manual_receipts,
           (count(*) filter (where sa.status in ('reversed', 'void')))::int as reversed_receipts,
           coalesce(sum(sa.total_amount), 0) as gross_amount,
           coalesce(sum(sa.total_amount) filter (where sa.status in ('reversed', 'void')), 0) as reversed_amount,
           coalesce(sum(sa.total_amount) filter (where sa.source like 'pos:%' and sa.status not in ('reversed', 'void')), 0) as pos_net_amount,
           (count(*) filter (where sa.total_amount is null and sa.status not in ('reversed', 'void')))::int as amount_missing
      from sales sa
     where sa.organization_id = v_org
       and sa.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
       and sa.sold_at <  ((p_to + 1)::timestamp at time zone 'Europe/Rome')
     group by 1
  ),
  u as (
    select (sa.sold_at at time zone 'Europe/Rome')::date as day,
           coalesce(sum(sl.quantity) filter (where sl.recipe_id is not null), 0) as units_linked,
           coalesce(sum(sl.quantity) filter (where sl.recipe_id is null), 0) as units_unlinked
      from sale_lines sl join sales sa on sa.id = sl.sale_id
     where sa.organization_id = v_org and sa.status not in ('reversed', 'void')
       and sa.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
       and sa.sold_at <  ((p_to + 1)::timestamp at time zone 'Europe/Rome')
     group by 1
  ),
  ev as (
    -- Scontrini arrivati ma non diventati una vendita: il giorno è quello dichiarato dalla cassa
    -- quando c'è, altrimenti quello di ricezione.
    select (coalesce(nullif(e.raw_payload->>'sold_at', '')::timestamptz, e.received_at) at time zone 'Europe/Rome')::date as day,
           count(*)::int as pending
      from pos_events e
     where e.organization_id = v_org and e.event_type = 'sale' and e.status in ('received', 'failed')
     group by 1
  ),
  cl as (
    select c.business_day as day, sum(c.receipts_count)::int as receipts,
           case when bool_and(c.total_cents is not null) then sum(c.total_cents) / 100.0 end as amount
      from pos_day_closures c
     where c.organization_id = v_org and c.business_day between p_from and p_to
     group by 1
  )
  select d.day,
         coalesce(s.receipts, 0), coalesce(s.pos_receipts, 0), coalesce(s.manual_receipts, 0), coalesce(s.reversed_receipts, 0),
         coalesce(s.gross_amount, 0), coalesce(s.reversed_amount, 0), coalesce(s.gross_amount, 0) - coalesce(s.reversed_amount, 0),
         coalesce(s.amount_missing, 0),
         coalesce(u.units_linked, 0), coalesce(u.units_unlinked, 0), coalesce(ev.pending, 0),
         cl.receipts, cl.amount,
         case when cl.day is not null then greatest(cl.receipts - coalesce(s.pos_receipts, 0), 0) end,
         case
           when coalesce(ev.pending, 0) > 0 then 'incomplete'
           when cl.day is not null then
             case when cl.receipts = coalesce(s.pos_receipts, 0)
                   and (cl.amount is null or abs(cl.amount - coalesce(s.pos_net_amount, 0)) < 0.005)
                  then 'complete' else 'incomplete' end
           when not ((v_regime = 'pos' and v_since is not null and d.day >= v_since) or coalesce(s.pos_receipts, 0) > 0) then 'manual'
           when d.day >= v_today then 'open'
           when coalesce(s.pos_receipts, 0) > 0 then 'unverified'
           else 'no_data'
         end
    from days d
    left join s  on s.day  = d.day
    left join u  on u.day  = d.day
    left join ev on ev.day = d.day
    left join cl on cl.day = d.day
   order by d.day;
end;
$$;
revoke all on function public.sales_daily(date, date) from public, anon;
grant execute on function public.sales_daily(date, date) to authenticated;

-- Prodotti più venduti nel periodo, per QUANTITÀ (pezzi o porzioni registrate sulle righe).
-- Niente importi per prodotto: il prezzo di riga è per unità di cassa, la quantità può essere in porzioni.
create or replace function public.sales_top_products(p_from date, p_to date, p_limit integer default 10)
returns table (product_name text, recipe_id uuid, linked boolean, quantity numeric, receipts integer)
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(r.name, sl.product_name_snapshot) as product_name, sl.recipe_id, sl.recipe_id is not null as linked,
         sum(sl.quantity) as quantity, count(distinct sl.sale_id)::int as receipts
    from sale_lines sl
    join sales sa on sa.id = sl.sale_id
    left join recipes r on r.id = sl.recipe_id
   where sa.organization_id = public.current_organization_id()
     and sa.status not in ('reversed', 'void')
     and p_to >= p_from and p_to - p_from <= 400
     and sa.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
     and sa.sold_at <  ((p_to + 1)::timestamp at time zone 'Europe/Rome')
   group by 1, 2, 3
   order by sum(sl.quantity) desc, 1
   limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;
revoke all on function public.sales_top_products(date, date, integer) from public, anon;
grant execute on function public.sales_top_products(date, date, integer) to authenticated;

-- Gli scontrini che compongono un giorno operativo (la barra del grafico), paginati.
create or replace function public.sales_for_day(p_day date, p_limit integer default 50, p_offset integer default 0)
returns setof public.sales
language sql
stable
security invoker
set search_path = public
as $$
  select sa.*
    from sales sa
   where sa.organization_id = public.current_organization_id()
     and sa.sold_at >= (p_day::timestamp at time zone 'Europe/Rome')
     and sa.sold_at <  ((p_day + 1)::timestamp at time zone 'Europe/Rome')
   order by sa.sold_at, sa.id
   limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0);
$$;
revoke all on function public.sales_for_day(date, integer, integer) from public, anon;
grant execute on function public.sales_for_day(date, integer, integer) to authenticated;
