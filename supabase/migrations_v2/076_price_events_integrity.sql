-- =============================================================================
-- 076_price_events_integrity.sql — Chiusura P0, P4 (PRE_PUSH_REVIEW rilievo 3, blocca 947d468)
--
-- 1. Storia dei prezzi: la FK evento → ingrediente è ON DELETE CASCADE e la
--    RLS consente al titolare di cancellare un ingrediente: la cancellazione
--    portava via il registro append-only (ADR 007). Ora un ingrediente con eventi
--    di prezzo non si cancella (P0218: si disattiva, come fa già l'app);
--    l'eliminazione dell'organizzazione intera resta possibile.
-- 2. Replay concorrente: in record_ingredient_price la lettura dell'evento già
--    applicato per una riga di fattura precedeva ogni lock: due applicazioni
--    simultanee della stessa riga → il secondo riceveva un errore di unicità.
--    Ora un advisory lock per riga di fattura precede la lettura: il secondo
--    attende e riceve lo stesso evento.
-- 3. Valori non validi al confine DB: in Postgres 'NaN'::numeric supera
--    `>= 0`. Esclusi nei writer (P0217) e con un vincolo su eventi, proiezione e
--    righe di documento (fonte dei prezzi da fattura).
-- Corpi dei writer = versione 069 con le sole righe marcate «076».
-- =============================================================================

-- ── 1. storia intoccabile ─────────────────────────────────────────────────────
-- Non si cambia la FK (CASCADE): con NO ACTION la cancellazione dell'org intera
-- dipenderebbe dall'ordine dei trigger RI. Un trigger BEFORE DELETE rifiuta la
-- cancellazione di un ingrediente con storico prezzi; durante la cascata
-- dall'organizzazione la riga della org è già stata rimossa e il trigger lascia
-- passare.
create or replace function public.fn_ingredient_price_history_delete_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (select 1 from public.organizations o where o.id = old.organization_id)
     and exists (select 1 from public.ingredient_price_events e where e.ingredient_product_id = old.id) then
    raise exception 'L''ingrediente «%» ha uno storico dei prezzi: disattivalo invece di eliminarlo.', old.name
      using errcode = 'P0218';
  end if;
  return old;
end;
$$;
revoke all on function public.fn_ingredient_price_history_delete_guard() from public, anon, authenticated;

drop trigger if exists trg_ingredient_price_history_delete_guard on public.ingredient_products;
create trigger trg_ingredient_price_history_delete_guard
  before delete on public.ingredient_products
  for each row execute function public.fn_ingredient_price_history_delete_guard();

-- ── 3. NaN escluso ───────────────────────────────────────────────────────────
alter table public.ingredient_price_events
  add constraint ingredient_price_events_price_not_nan check (unit_price <> 'NaN'::numeric);
alter table public.ingredient_products
  add constraint ingredient_products_price_not_nan check (unit_price is null or unit_price <> 'NaN'::numeric);
alter table public.document_line_items
  add constraint document_line_items_price_not_nan check (unit_price is null or unit_price <> 'NaN'::numeric);

-- ── 2./3. writer ─────────────────────────────────────────────────────────────

-- ── record_ingredient_price_event: versione 069, più il controllo NaN (076) ──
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
  -- 076 (P4): NaN passa `>= 0` in Postgres (NaN è più grande di ogni numero): escluso esplicitamente.
  if p_unit_price is null or p_unit_price = 'NaN'::numeric or p_unit_price < 0 then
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

-- ── record_ingredient_price: versione 069, più NaN e lock prima del replay (076) ──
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
  if p_unit_price is null or p_unit_price = 'NaN'::numeric or p_unit_price < 0 then
    raise exception 'Prezzo non valido: serve un numero maggiore o uguale a zero.' using errcode = 'P0217';
  end if;
  if p_source not in ('manual', 'invoice', 'import') then
    raise exception 'Un prezzo di origine «%» si registra solo dal suo flusso, non a mano.', p_source
      using errcode = 'P0216';
  end if;

  if p_source = 'invoice' then
    if p_source_id is null then
      raise exception 'Per un prezzo da fattura serve la riga della fattura.' using errcode = 'P0215';
    end if;
    -- 076 (P4): serializza le applicazioni concorrenti della STESSA riga di fattura PRIMA di
    -- leggere il replay: il secondo concorrente attende il primo e riceve lo stesso evento,
    -- invece di un errore di unicità.
    perform pg_advisory_xact_lock(hashtextextended('price-invoice-line:' || p_source_id::text, 0));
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
