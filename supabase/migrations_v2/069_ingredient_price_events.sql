-- =============================================================================
-- 069_ingredient_price_events.sql
-- ADR 007, opzione B (approvata dall'utente il 2026-11-27): origine del prezzo
-- dell'ingrediente come FATTO registrato.
--
-- Prima: `ingredient_products.unit_price` era una cache senza origine, scritta da
-- cinque percorsi (modifica manuale, verifica fattura senza conversione di unità,
-- ricezione marketplace, ricezione storica 037, insert del marketplace) senza
-- lasciare traccia. L'app poteva solo confrontare numeri (V4).
--
-- Ora (stesso invariante del magazzino: registro → proiezione):
--   * `ingredient_price_events`: registro APPEND-ONLY (chi, quando, da che fonte,
--     in che unità). RLS per org, nessun INSERT/UPDATE/DELETE dal client.
--   * `ingredient_products.unit_price` è una PROIEZIONE: la scrive solo il trigger
--     sull'insert di un evento, convertendo all'unità del prodotto (P0212 se le
--     unità non sono convertibili). Ultimo evento = ordine di `seq`.
--   * Guard di colonna su ingredient_products (stile 058, ma più stretto): nessun
--     writer — client, RPC definer o service role — cambia `unit_price` fuori
--     dalla proiezione (P0214). Il client non inserisce prodotti con un prezzo:
--     li crea senza e registra il prezzo con la RPC. Un writer di sistema (seed,
--     service role, superuser) che inserisce un prodotto con prezzo lo vede
--     registrato come evento `unknown`: il registro resta completo e onesto.
--     Se cambia l'unità del prodotto, il guard riproietta l'ultimo evento nella
--     nuova unità (NULL se non convertibile: il prezzo torna «da inserire»).
--   * RPC `record_ingredient_price` (SECURITY DEFINER): unico write-path client.
--     Org-check, viewer escluso (P0050), fonti ammesse dal client: manual,
--     invoice, import. `invoice` richiede la riga di una FATTURA VERIFICATA
--     (matched) con lo stesso ingrediente, prezzo e unità (P0215); idempotente
--     per riga. `order_receipt` nasce solo dalle RPC di ricezione; `price_list`
--     non scrive la cache (decisione 3); `unknown` solo dal backfill e dai seed.
--   * `receive_marketplace_order` (ultima in CHAIN: 053) e `receive_purchase_order`
--     (037, deprecata, execute revocato in 048) ridefinite: registrano un evento
--     `order_receipt` (source_id = purchase_orders.id) invece di scrivere la cache.
--   * Backfill onesto: un evento `unknown` per ogni ingrediente con prezzo non
--     nullo, `recorded_at` = ora della migration. NESSUNO storico ricostruito
--     dagli snapshot d'ordine (li presenterebbe come prezzi pagati).
--
-- source_id per fonte: invoice → document_line_items.id; order_receipt →
-- purchase_orders.id; import/manual/unknown → NULL.
-- Codici: P0212 unità non convertibile · P0214 prezzo scritto fuori dal registro ·
-- P0215 prova di fattura non valida · P0216 fonte non registrabile dal client ·
-- P0217 prezzo non valido · P0045 ingrediente di un'altra org · P0050 viewer.
--
-- Rollback (solo emergenza, perde il registro): drop dei trigger
-- trg_ingredient_price_guard / trg_ingredient_price_seed_event /
-- trg_ingredient_price_projection, delle funzioni qui sotto, della tabella e del
-- tipo; ri-applicare 053 (receive_marketplace_order) e 037 (receive_purchase_order).
-- =============================================================================

-- ── tipo: fonte del prezzo ───────────────────────────────────────────────────
do $$ begin
  create type ingredient_price_source as enum
    ('manual', 'invoice', 'order_receipt', 'price_list', 'import', 'unknown');
exception when duplicate_object then null;
end $$;

-- ── vincolo tenant per la FK composita (stile 059) ───────────────────────────
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ingredient_products_org_id_key') then
    alter table public.ingredient_products
      add constraint ingredient_products_org_id_key unique (organization_id, id);
  end if;
end $$;

-- ── registro append-only ─────────────────────────────────────────────────────
create table if not exists public.ingredient_price_events (
  id                    uuid primary key default gen_random_uuid(),
  -- ordine totale degli eventi: «ultimo» = seq più alto (now() è uguale per
  -- tutta la transazione, quindi recorded_at da solo non basta)
  seq                   bigint generated always as identity,
  organization_id       uuid not null references public.organizations(id) on delete cascade,
  ingredient_product_id uuid not null,
  unit_price            numeric(12,4) not null,
  unit                  unit_of_measure not null,
  source                ingredient_price_source not null,
  source_id             uuid,
  recorded_at           timestamptz not null default now(),
  recorded_by           uuid references auth.users(id) on delete set null,
  notes                 text,
  constraint ingredient_price_events_price_check check (unit_price >= 0),
  constraint ingredient_price_events_notes_check check (notes is null or char_length(notes) <= 500),
  -- ingrediente e registro nella stessa org (niente eventi cross-tenant)
  constraint ingredient_price_events_ingredient_same_org
    foreign key (organization_id, ingredient_product_id)
    references public.ingredient_products (organization_id, id) on delete cascade
);

create unique index if not exists idx_ipe_seq on public.ingredient_price_events (seq);
create index if not exists idx_ipe_ingredient_seq
  on public.ingredient_price_events (ingredient_product_id, seq desc);
create index if not exists idx_ipe_org_recorded
  on public.ingredient_price_events (organization_id, recorded_at desc);
-- una riga di fattura si applica una volta sola (idempotenza della RPC)
create unique index if not exists idx_ipe_invoice_line_once
  on public.ingredient_price_events (source_id) where source = 'invoice';

comment on table public.ingredient_price_events is
  'ADR 007 (069): registro append-only dei prezzi degli ingredienti. ingredient_products.unit_price ne è la proiezione (ultimo evento per seq, convertito all''unità del prodotto).';
comment on column public.ingredient_price_events.unit is
  'Unità in cui il prezzo è stato registrato (es. quella della riga di fattura). La proiezione converte all''unità del prodotto.';
comment on column public.ingredient_price_events.source_id is
  'invoice → document_line_items.id · order_receipt → purchase_orders.id · manual/import/unknown → NULL.';
comment on column public.ingredient_products.unit_price is
  'PROIEZIONE (069, ADR 007) dell''ultimo evento di ingredient_price_events, nell''unità del prodotto. La scrive solo il trigger di proiezione: si registra un prezzo con record_ingredient_price.';

-- ── RLS + privilegi: lettura per org, scrittura solo dalle funzioni ──────────
alter table public.ingredient_price_events enable row level security;

drop policy if exists ingredient_price_events_select on public.ingredient_price_events;
create policy ingredient_price_events_select on public.ingredient_price_events
  for select using (organization_id = public.current_organization_id());

revoke insert, update, delete, truncate on public.ingredient_price_events from public, anon, authenticated, service_role;
grant select on public.ingredient_price_events to authenticated;

-- =============================================================================
-- Backfill onesto: UN evento `unknown` per ingrediente con prezzo e senza eventi,
-- recorded_at = ora della migration, nessuno storico dagli snapshot d'ordine.
-- Funzione (non esposta) per poterla testare; idempotente. Si esegue qui,
-- PRIMA del trigger di proiezione: non tocca unit_price né updated_at.
-- =============================================================================
create or replace function public.backfill_ingredient_price_events()
returns integer
language plpgsql
set search_path = public
as $$
declare n integer;
begin
  insert into ingredient_price_events
    (organization_id, ingredient_product_id, unit_price, unit, source, source_id, recorded_at, recorded_by, notes)
  select ip.organization_id, ip.id, ip.unit_price, ip.unit, 'unknown', null, now(), null,
         'Prezzo presente prima del registro (migration 069): origine non registrata.'
  from ingredient_products ip
  where ip.unit_price is not null
    and not exists (select 1 from ingredient_price_events e where e.ingredient_product_id = ip.id);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.backfill_ingredient_price_events() from public, anon, authenticated, service_role;

do $$ declare n integer; begin
  n := public.backfill_ingredient_price_events();
  raise notice '069: backfill registro prezzi — % ingredienti con prezzo registrati come «unknown»', n;
end $$;

-- =============================================================================
-- Proiezione: AFTER INSERT sul registro → ingredient_products.unit_price
-- =============================================================================
create or replace function public.fn_ingredient_price_projection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_unit   unit_of_measure;
  v_name   text;
  v_factor numeric;
begin
  select unit, name into v_unit, v_name
  from ingredient_products
  where id = new.ingredient_product_id and organization_id = new.organization_id
  for update;
  if v_unit is null then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;

  v_factor := unit_conversion_factor(new.unit, v_unit);
  if v_factor is null or v_factor = 0 then
    raise exception 'Prezzo in % non convertibile nell''unità di "%" (%).', new.unit, v_name, v_unit
      using errcode = 'P0212';
  end if;

  -- prezzo per unità-prodotto = prezzo per unità-evento ÷ fattore (come 053)
  perform set_config('bakeryos.price_projection', 'on', true);
  update ingredient_products
     set unit_price = round(new.unit_price / v_factor, 4)
   where id = new.ingredient_product_id;
  perform set_config('bakeryos.price_projection', '', true);
  return null;
end;
$$;
revoke all on function public.fn_ingredient_price_projection() from public, anon, authenticated;

drop trigger if exists trg_ingredient_price_projection on public.ingredient_price_events;
create trigger trg_ingredient_price_projection
  after insert on public.ingredient_price_events
  for each row execute function public.fn_ingredient_price_projection();

-- =============================================================================
-- Guard su ingredient_products: unit_price solo dalla proiezione
-- =============================================================================
create or replace function public.fn_ingredient_price_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_projection boolean :=
    coalesce(current_setting('bakeryos.price_projection', true), '') = 'on'
    and not public.is_direct_client_write();
  v_last   record;
  v_factor numeric;
begin
  if tg_op = 'INSERT' then
    -- Il client crea il prodotto SENZA prezzo e lo registra con la RPC.
    -- Un writer di sistema (seed, service role) può: lo registra il trigger
    -- AFTER INSERT come evento `unknown`.
    if new.unit_price is not null and public.is_direct_client_write() then
      raise exception 'Il prezzo si registra con record_ingredient_price, non scrivendo l''anagrafica.'
        using errcode = 'P0214';
    end if;
    return new;
  end if;

  if new.unit_price is distinct from old.unit_price and not v_projection then
    raise exception 'Il prezzo dell''ingrediente si cambia registrando un nuovo prezzo (record_ingredient_price), non scrivendo l''anagrafica.'
      using errcode = 'P0214';
  end if;

  -- Cambio di unità: il prezzo corrente segue l'ultimo evento registrato,
  -- convertito nella nuova unità; se non è convertibile torna «da inserire».
  if new.unit is distinct from old.unit and not v_projection then
    select e.unit_price, e.unit into v_last
    from ingredient_price_events e
    where e.ingredient_product_id = new.id
    order by e.seq desc
    limit 1;
    if v_last is null or v_last.unit_price is null then
      new.unit_price := null;
    else
      v_factor := unit_conversion_factor(v_last.unit, new.unit);
      new.unit_price := case when v_factor is null or v_factor = 0 then null
                             else round(v_last.unit_price / v_factor, 4) end;
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.fn_ingredient_price_guard() from public, anon, authenticated;

drop trigger if exists trg_ingredient_price_guard on public.ingredient_products;
create trigger trg_ingredient_price_guard
  before insert or update on public.ingredient_products
  for each row execute function public.fn_ingredient_price_guard();

-- ── prodotto creato con prezzo da un writer di sistema → evento `unknown` ────
create or replace function public.fn_ingredient_price_seed_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.unit_price is not null then
    insert into ingredient_price_events
      (organization_id, ingredient_product_id, unit_price, unit, source, recorded_by, notes)
    values
      (new.organization_id, new.id, new.unit_price, new.unit, 'unknown', auth.uid(),
       'Prezzo presente alla creazione del prodotto da un processo di sistema: origine non registrata.');
  end if;
  return null;
end;
$$;
revoke all on function public.fn_ingredient_price_seed_event() from public, anon, authenticated;

drop trigger if exists trg_ingredient_price_seed_event on public.ingredient_products;
create trigger trg_ingredient_price_seed_event
  after insert on public.ingredient_products
  for each row execute function public.fn_ingredient_price_seed_event();

-- =============================================================================
-- Funzione interna: registra un evento (lock del prodotto → seq coerente con
-- l'ordine di proiezione anche con transazioni concorrenti). NON esposta.
-- =============================================================================
create or replace function public.record_ingredient_price_event(
  p_org                   uuid,
  p_ingredient_product_id uuid,
  p_unit_price            numeric,
  p_unit                  unit_of_measure,
  p_source                ingredient_price_source,
  p_source_id             uuid,
  p_recorded_by           uuid,
  p_notes                 text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_unit   unit_of_measure;
  v_name   text;
  v_id     uuid;
begin
  if p_unit_price is null or p_unit_price < 0 then
    raise exception 'Prezzo non valido: serve un numero maggiore o uguale a zero.' using errcode = 'P0217';
  end if;

  select unit, name into v_unit, v_name
  from ingredient_products
  where id = p_ingredient_product_id and organization_id = p_org
  for update;
  if v_unit is null then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;
  if unit_conversion_factor(p_unit, v_unit) is null then
    raise exception 'Prezzo in % non convertibile nell''unità di "%" (%).', p_unit, v_name, v_unit
      using errcode = 'P0212';
  end if;

  insert into ingredient_price_events
    (organization_id, ingredient_product_id, unit_price, unit, source, source_id, recorded_by, notes)
  values
    (p_org, p_ingredient_product_id, p_unit_price, p_unit, p_source, p_source_id, p_recorded_by,
     nullif(left(trim(coalesce(p_notes, '')), 500), ''))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.record_ingredient_price_event(uuid, uuid, numeric, unit_of_measure, ingredient_price_source, uuid, uuid, text)
  from public, anon, authenticated, service_role;

comment on function public.record_ingredient_price_event(uuid, uuid, numeric, unit_of_measure, ingredient_price_source, uuid, uuid, text) is
  'Interna (069): inserisce un evento di prezzo sotto lock del prodotto. Solo per le RPC SECURITY DEFINER; nessun ruolo client ha execute.';

-- =============================================================================
-- RPC client: record_ingredient_price
-- =============================================================================
create or replace function public.record_ingredient_price(
  p_ingredient_product_id uuid,
  p_unit_price            numeric,
  p_unit                  unit_of_measure,
  p_source                ingredient_price_source,
  p_source_id             uuid default null,
  p_notes                 text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_role     org_role;
  v_existing uuid;
  v_ok       boolean;
begin
  if v_user is null then
    raise exception 'record_ingredient_price: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'record_ingredient_price: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per cambiare i prezzi (ruolo in sola lettura).' using errcode = 'P0050';
  end if;

  -- Fonti registrabili da un gesto dell'utente. order_receipt nasce solo dalle
  -- RPC di ricezione, unknown solo dal backfill/seed, price_list non scrive la cache.
  if p_source not in ('manual', 'invoice', 'import') then
    raise exception 'Un prezzo di origine «%» si registra solo dal suo flusso, non a mano.', p_source
      using errcode = 'P0216';
  end if;

  if p_source = 'invoice' then
    if p_source_id is null then
      raise exception 'Per un prezzo da fattura serve la riga della fattura.' using errcode = 'P0215';
    end if;
    -- idempotenza: la stessa riga già applicata → stesso evento
    select id into v_existing
    from ingredient_price_events
    where source = 'invoice' and source_id = p_source_id and organization_id = v_org;
    if v_existing is not null then
      return v_existing;
    end if;
    select exists (
      select 1
      from document_line_items l
      join commercial_documents d on d.id = l.document_id
      where l.id = p_source_id
        and d.organization_id = v_org
        and d.document_type = 'invoice'
        and d.document_status = 'matched'
        and l.ingredient_product_id = p_ingredient_product_id
        and l.unit_price is not null
        and l.unit_price = p_unit_price
        and l.unit = p_unit
    ) into v_ok;
    if not v_ok then
      raise exception 'La riga indicata non è una riga di fattura verificata con questo ingrediente, prezzo e unità.'
        using errcode = 'P0215';
    end if;
  elsif p_source_id is not null then
    raise exception 'Solo un prezzo da fattura ha un documento di origine.' using errcode = 'P0215';
  end if;

  return public.record_ingredient_price_event(
    v_org, p_ingredient_product_id, p_unit_price, p_unit, p_source, p_source_id, v_user, p_notes);
end;
$$;
revoke all on function public.record_ingredient_price(uuid, numeric, unit_of_measure, ingredient_price_source, uuid, text) from public, anon;
grant execute on function public.record_ingredient_price(uuid, numeric, unit_of_measure, ingredient_price_source, uuid, text) to authenticated;

comment on function public.record_ingredient_price(uuid, numeric, unit_of_measure, ingredient_price_source, uuid, text) is
  'Unico write-path client del prezzo ingrediente (069, ADR 007): org-check, viewer escluso (P0050), fonti manual/invoice/import (P0216), fattura verificata (P0215, idempotente per riga), conversione unità nella proiezione (P0212).';

-- =============================================================================
-- receive_marketplace_order v3 (da 053): evento order_receipt invece della cache.
-- Tutto il resto è identico a 053.
-- =============================================================================
create or replace function receive_marketplace_order(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_user        uuid := auth.uid();
  v_org         uuid := current_organization_id();
  v_mo          marketplace_orders%rowtype;
  v_existing_po uuid;
  v_supplier_id uuid;
  v_sup_name    text;
  v_sup_slug    text;
  v_sup_email   text;
  v_po_id       uuid;
  v_line        record;
  v_product_id  uuid;
  v_product_unit unit_of_measure;
  v_factor      numeric;
begin
  if v_user is null then
    raise exception 'receive_marketplace_order: utente non autenticato' using errcode = 'P0001';
  end if;

  select * into v_mo from marketplace_orders where id = p_order_id for update;

  if v_mo.id is null then
    raise exception 'receive_marketplace_order: ordine non trovato' using errcode = 'P0044';
  end if;
  if v_mo.customer_org_id is distinct from v_org then
    raise exception 'receive_marketplace_order: non sei il cliente di questo ordine' using errcode = 'P0202';
  end if;
  if v_mo.status <> 'delivered' then
    raise exception 'receive_marketplace_order: l''ordine non è in stato delivered (stato: %)', v_mo.status using errcode = 'P0040';
  end if;

  -- Idempotenza: già importato -> restituisci il PO esistente, nessun doppio movimento.
  select id into v_existing_po from purchase_orders where marketplace_order_id = p_order_id;
  if v_existing_po is not null then
    return v_existing_po;
  end if;

  -- Anagrafica fornitore locale collegata all'org fornitore.
  select name, slug, email into v_sup_name, v_sup_slug, v_sup_email
  from organizations where id = v_mo.supplier_org_id;

  select id into v_supplier_id
  from suppliers
  where organization_id = v_org and supplier_org_id = v_mo.supplier_org_id;

  if v_supplier_id is null then
    insert into suppliers (organization_id, supplier_org_id, name, email, notes)
    values (
      v_org,
      v_mo.supplier_org_id,
      coalesce(v_sup_name, 'Fornitore marketplace'),
      coalesce(v_sup_email, 'ordini+' || coalesce(v_sup_slug, 'fornitore') || '@marketplace.local'),
      'Creato automaticamente dal collegamento marketplace.'
    )
    returning id into v_supplier_id;
  end if;

  -- PO specchio in stato 'confirmed' (la ricezione lo porterà a 'received').
  insert into purchase_orders (
    organization_id, supplier_id, status, order_date, notes,
    marketplace_order_id, created_by, sent_at
  )
  values (
    v_org, v_supplier_id, 'confirmed',
    coalesce(v_mo.delivered_at::date, current_date),
    'Importato da ordine marketplace #' || left(p_order_id::text, 8),
    p_order_id, v_user, v_mo.submitted_at
  )
  returning id into v_po_id;

  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (v_po_id, null, 'confirmed', v_user, 'Importato da ordine marketplace consegnato');

  -- Righe: mappa ingredienti per nome (case-insensitive); crea se mancanti.
  for v_line in
    select * from marketplace_order_lines where order_id = p_order_id order by sort_order
  loop
    select id, unit into v_product_id, v_product_unit
    from ingredient_products
    where organization_id = v_org
      and lower(trim(name)) = lower(trim(v_line.name_snapshot))
    order by (unit = v_line.unit) desc, is_active desc, created_at asc
    limit 1;

    if v_product_id is null then
      -- 069: il prodotto nasce SENZA prezzo; il prezzo è l'evento qui sotto.
      insert into ingredient_products (organization_id, supplier_id, name, sku, unit)
      values (v_org, v_supplier_id, v_line.name_snapshot, v_line.sku_snapshot, v_line.unit)
      returning id into v_product_id;
      v_product_unit := v_line.unit;
    end if;

    -- P1-2 (053): mai un movimento in un'unità semanticamente diversa da quella del
    -- prodotto. Identica -> factor 1; metrica convertibile -> converti;
    -- incompatibile -> errore esplicito, rollback totale.
    v_factor := unit_conversion_factor(v_line.unit, v_product_unit);
    if v_factor is null then
      raise exception
        'receive_marketplace_order: unità % della riga "%" incompatibile con il prodotto a magazzino (unità %)',
        v_line.unit, v_line.name_snapshot, v_product_unit
        using errcode = 'P0212';
    end if;

    insert into order_line_items (
      purchase_order_id, ingredient_product_id,
      quantity_ordered, quantity_received, unit, unit_price_snapshot
    )
    values (v_po_id, v_product_id, v_line.quantity, v_line.quantity, v_line.unit, v_line.unit_price_snapshot);

    -- Carico a magazzino: SOLO tramite movimento (trigger aggiorna inventory_levels),
    -- nell'unità del PRODOTTO, con quantità convertita.
    insert into inventory_movements (
      organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
      reference_type, reference_id, performed_by, notes
    )
    values (
      v_org, v_product_id, 'purchase_receipt', v_line.quantity * v_factor, v_product_unit,
      'purchase_order', v_po_id, v_user, 'Ricezione ordine marketplace'
    );

    -- 069: il prezzo della riga diventa un EVENTO order_receipt (unità della riga);
    -- la proiezione lo converte nell'unità del prodotto.
    if v_line.unit_price_snapshot is not null then
      perform record_ingredient_price_event(
        v_org, v_product_id, v_line.unit_price_snapshot, v_line.unit,
        'order_receipt', v_po_id, v_user,
        'Ricezione ordine marketplace #' || left(p_order_id::text, 8));
    end if;
  end loop;

  update purchase_orders set status = 'received' where id = v_po_id;

  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (v_po_id, 'confirmed', 'received', v_user, 'Carico a magazzino registrato');

  return v_po_id;
exception
  when unique_violation then
    -- gara persa su marketplace_order_id: qualcun altro ha già importato.
    select id into v_existing_po from purchase_orders where marketplace_order_id = p_order_id;
    if v_existing_po is not null then
      return v_existing_po;
    end if;
    raise;
end;
$$;

revoke all on function receive_marketplace_order(uuid) from public, anon;
grant execute on function receive_marketplace_order(uuid) to authenticated;

-- =============================================================================
-- receive_purchase_order (037, DEPRECATA, execute revocato in 048): il refresh
-- del prezzo diventa un evento order_receipt, così il guard resta senza eccezioni.
-- Tutto il resto è identico a 037. Privilegi invariati (create or replace).
-- =============================================================================
create or replace function public.receive_purchase_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org    uuid;
  v_status order_status;
  v_user   uuid := auth.uid();
  v_line   record;
begin
  if v_user is null then
    raise exception 'receive_purchase_order: utente non autenticato' using errcode = 'P0001';
  end if;

  select organization_id, status into v_org, v_status
  from purchase_orders where id = p_order_id
  for update;

  if v_org is null then
    raise exception 'receive_purchase_order: ordine non trovato' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'receive_purchase_order: ordine di un''altra organizzazione' using errcode = 'P0043';
  end if;
  if v_status <> 'confirmed' then
    raise exception 'receive_purchase_order: transizione non consentita % -> received', v_status using errcode = 'P0040';
  end if;

  insert into inventory_movements (
    organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
    reference_type, reference_id, performed_by
  )
  select v_org, oli.ingredient_product_id, 'purchase_receipt',
         oli.quantity_ordered - coalesce(oli.quantity_received, 0), oli.unit,
         'purchase_order', p_order_id, v_user
  from order_line_items oli
  where oli.purchase_order_id = p_order_id
    and oli.quantity_ordered - coalesce(oli.quantity_received, 0) > 0;

  update order_line_items
  set quantity_received = quantity_ordered
  where purchase_order_id = p_order_id;

  -- 069: prezzo dello snapshot → evento order_receipt (convertito dalla proiezione)
  for v_line in
    select oli.ingredient_product_id, oli.unit_price_snapshot, oli.unit
    from order_line_items oli
    where oli.purchase_order_id = p_order_id
      and oli.unit_price_snapshot is not null
    order by oli.id
  loop
    perform record_ingredient_price_event(
      v_org, v_line.ingredient_product_id, v_line.unit_price_snapshot, v_line.unit,
      'order_receipt', p_order_id, v_user, 'Ricezione ordine (percorso storico)');
  end loop;

  update purchase_orders set status = 'received' where id = p_order_id;

  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by)
  values (p_order_id, v_status, 'received', v_user);
end;
$$;

comment on function public.receive_purchase_order(uuid) is
  'DEPRECATED (Sprint 2, execute revocato in 048): la ricezione passa dal goods receipt engine. 069: il prezzo dello snapshot diventa un evento order_receipt del registro prezzi.';
