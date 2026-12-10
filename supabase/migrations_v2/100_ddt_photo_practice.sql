-- =============================================================================
-- 100_ddt_photo_practice.sql — Ricevimento completo da UNA foto del DDT.
--
-- Una foto, una pratica: il ricevimento in bozza nato dal DDT archiviato è la
-- pratica che chat e app riprendono (anche due colleghi). Questa migration:
--   1) DOCUMENTO: data di consegna, importi separati (merce, trasporto, altro),
--      fornitore come letto (`supplier_read`). Righe del documento con posizione
--      sul foglio, quantità e unità come stampate (anche CFZ), prezzo stampato e
--      sua unità, sconto, netto di riga, prezzo netto normalizzato per unità di
--      magazzino e stato del prezzo (ADR 007: sul DDT il prezzo è SOLO
--      documentale; il catalogo lo cambia solo una fattura verificata, P0215).
--      Quantità e unità della riga del documento diventano facoltative: una
--      riga illeggibile o in CFZ resta una riga del DDT.
--   2) RIGHE DEL RICEVIMENTO: posizione sul foglio, provenienza di lotto e
--      scadenza (letto / confermato / corretto), confezione confermata (pezzi
--      per unità del documento), riga figlia (`part_of`) per il secondo lotto o
--      per la parte fuori ordine (`off_order`). Un lotto resta una riga del
--      ricevimento (ADR 006).
--   3) FORMATO della confezione ricordato sull'articolo del fornitore
--      (`supplier_item_links.pack_*`), scritto solo dalle RPC.
--   4) receive_delivery_note v2 (da 094): pratica anche senza fornitore
--      (identità = documento archiviato, cioè l'impronta del file), lotti con
--      somma = ricevuto (P0293), parte fuori ordine, confezione, stato visto
--      per riga (`seen_state`, P0290), ricevuto della riga d'ordine visto
--      (`seen_order_received`, P0290 'order', sotto lock dell'ordine). Con un
--      documento la conferma carica SOLO le righe di quel documento (quelle che le
--      righe del documento puntano, con lotti e parte fuori ordine): più DDT nella
--      stessa sessione d'ordine (061) si confermano ciascuno per sé.
--   5) post_receipt_lines (interna): il corpo di complete_purchase_receipt v4 (068)
--      con un perimetro di righe facoltativo; una riga `off_order` non si instrada
--      sull'ordine; lo stato si calcola sul caricato (identico senza perimetro).
--      complete_purchase_receipt v5 = controllo di ruolo (074) + carico di tutto.
--   6) set_receipt_supplier: collega la pratica a un fornitore esistente sotto
--      lock (chi arriva secondo trova il fornitore già collegato: P0290).
--      add_practice_supplier (SECURITY INVOKER: grant, RLS e trigger P0260 del
--      canale valgono come per l'insert diretto dell'app): crea il fornitore
--      dall'app, o riusa quello con lo stesso nome, e lo collega alla pratica.
-- Nessun fornitore nasce dal canale: P0260 resta com'è.
-- =============================================================================

-- ── 1) Documento ──────────────────────────────────────────────────────────────
alter table public.commercial_documents
  add column if not exists delivery_date date,
  add column if not exists goods_amount numeric(12,2) check (goods_amount is null or goods_amount >= 0),
  add column if not exists transport_amount numeric(12,2) check (transport_amount is null or transport_amount >= 0),
  add column if not exists other_amount numeric(12,2) check (other_amount is null or other_amount >= 0),
  add column if not exists supplier_read jsonb
    check (supplier_read is null or (jsonb_typeof(supplier_read) = 'object' and octet_length(supplier_read::text) <= 2000));
comment on column public.commercial_documents.delivery_date is 'Data di consegna / trasporto letta dal documento: distinta dalla data del documento (100).';
comment on column public.commercial_documents.goods_amount is 'Totale merce (imponibile delle righe), separato da IVA, trasporto e altri importi (100).';
comment on column public.commercial_documents.supplier_read is 'Fornitore come stampato sul documento (nome, P. IVA, email, telefono): precompila «Aggiungi fornitore» (100).';

alter table public.document_line_items
  alter column quantity drop not null,
  alter column unit drop not null,
  add column if not exists position int check (position is null or position between 1 and 500),
  add column if not exists doc_quantity numeric(12,4) check (doc_quantity is null or doc_quantity > 0),
  add column if not exists doc_unit text check (doc_unit is null or char_length(doc_unit) between 1 and 20),
  add column if not exists list_price numeric(18,8) check (list_price is null or list_price >= 0),
  add column if not exists price_unit text check (price_unit is null or char_length(price_unit) between 1 and 20),
  add column if not exists discount text check (discount is null or char_length(discount) between 1 and 40),
  add column if not exists normalized_price numeric(18,8) check (normalized_price is null or normalized_price >= 0),
  add column if not exists normalized_unit unit_of_measure,
  add column if not exists price_status text
    check (price_status is null or price_status in ('document_only', 'to_verify', 'unknown')),
  add column if not exists receipt_line_id uuid references public.purchase_receipt_lines(id) on delete set null,
  add column if not exists code text check (code is null or char_length(code) between 1 and 100),
  add column if not exists lots_read jsonb check (lots_read is null or jsonb_typeof(lots_read) = 'array'),
  add column if not exists expiry_read date,
  add column if not exists expiry_unreadable boolean not null default false;
comment on column public.document_line_items.lots_read is 'Lotti stampati sulla riga, com''erano letti: [{lot, expiry}]. La divisione delle quantità la dice chi riceve (100).';
comment on column public.document_line_items.expiry_unreadable is 'La scadenza c''è sul foglio ma non si legge: la si chiede, non la si indovina (100).';
comment on column public.document_line_items.list_price is 'Prezzo stampato sulla riga, per `price_unit` (l''unità del documento: CFZ, KG…), prima dello sconto (100).';
comment on column public.document_line_items.normalized_price is 'Netto di riga ÷ (quantità del documento × confezione confermata), per unità di magazzino. Mai diviso per la quantità ricevuta (100).';
comment on column public.document_line_items.price_status is 'document_only = prezzo del DDT, non del catalogo (ADR 007) · to_verify = i numeri della riga non tornano · unknown = senza prezzo (100).';
create index if not exists idx_dli_receipt_line on public.document_line_items (receipt_line_id) where receipt_line_id is not null;
create unique index if not exists uq_dli_document_position on public.document_line_items (document_id, position) where position is not null;

-- ── 2) Righe del ricevimento ──────────────────────────────────────────────────
alter table public.purchase_receipt_lines
  add column if not exists document_position int check (document_position is null or document_position between 1 and 500),
  add column if not exists part_of uuid references public.purchase_receipt_lines(id) on delete cascade,
  add column if not exists off_order boolean not null default false,
  add column if not exists lot_basis text check (lot_basis is null or lot_basis in ('read', 'confirmed', 'corrected')),
  add column if not exists expiry_basis text check (expiry_basis is null or expiry_basis in ('read', 'confirmed', 'corrected')),
  add column if not exists pack_size numeric(12,4) check (pack_size is null or pack_size > 0),
  add column if not exists pack_basis text check (pack_basis is null or pack_basis in ('stated', 'remembered'));
comment on column public.purchase_receipt_lines.part_of is 'Riga del DDT di cui questa è il secondo lotto (o successivo) o la parte fuori ordine (100). Somma = ricevuto della riga del DDT.';
comment on column public.purchase_receipt_lines.off_order is 'Parte della riga dichiarata fuori ordine: entra a magazzino senza avanzare l''ordine (100).';
comment on column public.purchase_receipt_lines.pack_size is 'Pezzi (o unità di magazzino) per unità del documento, confermati da chi opera: 1 CFZ = 180 pz (100).';
create index if not exists idx_receipt_lines_part_of on public.purchase_receipt_lines (part_of) where part_of is not null;

-- I dati del documento e della pratica li scrive la conferma, non un client.
create or replace function public.fn_receipt_line_document_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.is_direct_client_write() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.qty_documented is not null or new.document_unit is not null or new.document_key is not null
       or new.document_position is not null or new.part_of is not null or new.off_order or new.pack_size is not null then
      raise exception 'I dati del documento sulla riga li scrive solo la conferma del DDT.' using errcode = 'P0051';
    end if;
    return new;
  end if;
  if new.qty_documented is distinct from old.qty_documented
     or new.document_unit is distinct from old.document_unit
     or new.document_key is distinct from old.document_key
     or new.document_position is distinct from old.document_position
     or new.part_of is distinct from old.part_of
     or new.off_order is distinct from old.off_order
     or new.pack_size is distinct from old.pack_size
     or new.pack_basis is distinct from old.pack_basis then
    raise exception 'I dati del documento sulla riga non si modificano: correggi la quantità arrivata.' using errcode = 'P0051';
  end if;
  -- Un lotto o una scadenza cambiati a mano dall'app sono «corretti»: la provenienza lo dice.
  if new.lot_number is distinct from old.lot_number then
    new.lot_basis := case when new.lot_number is null then null else 'corrected' end;
  end if;
  if new.expiry_date is distinct from old.expiry_date then
    new.expiry_basis := case when new.expiry_date is null then null else 'corrected' end;
  end if;
  return new;
end;
$$;

-- ── 3) Formato della confezione per articolo del fornitore ────────────────────
alter table public.supplier_item_links
  add column if not exists pack_unit text check (pack_unit is null or char_length(pack_unit) between 1 and 20),
  add column if not exists pack_size numeric(12,4) check (pack_size is null or pack_size > 0),
  add column if not exists pack_content_unit unit_of_measure,
  add column if not exists pack_set_at timestamptz,
  add column if not exists pack_set_by uuid;
comment on column public.supplier_item_links.pack_size is 'Contenuto confermato di una unità del documento (`pack_unit`, es. CFZ) in `pack_content_unit`: 1 CFZ = 180 pz (100). Si propone, non si applica da solo.';

-- Stato di una riga (con i suoi lotti e la parte fuori ordine) per il confronto «visto nel riepilogo».
-- Invoker: chi chiama vede solo le righe della propria organizzazione (RLS).
create or replace function public.receipt_line_state(p_line_id uuid)
returns text
language sql
stable
set search_path = public
as $$
  select md5(coalesce(string_agg(concat_ws('|', l.id, l.product_id, l.qty_received, l.qty_posted, l.unit, l.lot_number,
                                            l.expiry_date, l.pack_size, l.open_reason, l.off_order), ';' order by l.document_key, l.id), ''))
    from purchase_receipt_lines l
   where l.id = p_line_id or l.part_of = p_line_id;
$$;
revoke all on function public.receipt_line_state(uuid) from public, anon;
grant execute on function public.receipt_line_state(uuid) to authenticated;

create or replace function public.receipt_line_states(p_receipt_id uuid)
returns table (line_id uuid, state text)
language sql
stable
set search_path = public
as $$
  select l.id, public.receipt_line_state(l.id)
    from purchase_receipt_lines l
   where l.receipt_id = p_receipt_id and l.part_of is null;
$$;
revoke all on function public.receipt_line_states(uuid) from public, anon;
grant execute on function public.receipt_line_states(uuid) to authenticated;

-- ── 5) complete_purchase_receipt v5 ──────────────────────────────────────────
-- Corpo del carico, con un perimetro facoltativo di righe (p_line_ids). NULL = tutto il ricevimento (il
-- comportamento di sempre, quello di complete_purchase_receipt). Con un perimetro: carica SOLO quelle righe;
-- le altre (bozze di un altro DDT della stessa sessione d'ordine) restano come sono e il ricevimento non si
-- chiude finché hanno quantità non caricate. Interna: non è concessa ad `authenticated` (la chiamano
-- complete_purchase_receipt e receive_delivery_note, che fanno il controllo di ruolo).
create or replace function public.post_receipt_lines(p_receipt_id uuid, p_line_ids uuid[])
returns receipt_status
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org          uuid;
  v_status       receipt_status;
  v_order        uuid;
  v_supplier     uuid;
  v_user         uuid := auth.uid();
  v_line         record;
  v_oli          record;
  v_delta        numeric(12,4);
  v_before       numeric(12,4);
  v_new_status   receipt_status;
  v_has_partial  boolean := false;
  v_has_discrepancy boolean := false;
  v_has_pending  boolean := false;
  v_posted_any   boolean := false;
  v_order_status order_status;
  v_order_org    uuid;
  v_product_unit unit_of_measure;
  v_product_name text;
  v_factor       numeric;
  v_post_qty     numeric(12,4);
  v_left         numeric;      -- delta ancora da allocare, unità della riga di ricevimento
  v_oli_factor   numeric;      -- unità riga ricevimento → unità riga ordine
  v_residual     numeric;      -- residuo della riga d'ordine, sua unità
  v_take         numeric;      -- quantità allocata alla riga d'ordine, unità riga ricevimento
  v_targets      int;
  v_single_oli   uuid;
  v_group_open   boolean := false;  -- 068: una riga d'ordine del ricevimento non è completa
  v_unposted     boolean := false;  -- 100: righe fuori dal perimetro con quantità non caricate
  c_eps constant numeric := 0.0001;
begin
  if v_user is null then
    raise exception 'complete_purchase_receipt: utente non autenticato' using errcode = 'P0001';
  end if;

  -- Ordine dei lock (sempre lo stesso, niente deadlock): ricevimento → ordine →
  -- righe d'ordine → righe ricevimento → giacenze.
  select organization_id, status, purchase_order_id, supplier_id
    into v_org, v_status, v_order, v_supplier
  from purchase_receipts where id = p_receipt_id
  for update;

  if v_org is null then
    raise exception 'complete_purchase_receipt: ricevimento non trovato' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'complete_purchase_receipt: ricevimento di un''altra organizzazione' using errcode = 'P0043';
  end if;
  if v_status in ('completed', 'cancelled') then
    raise exception 'complete_purchase_receipt: il ricevimento è già %', v_status using errcode = 'P0040';
  end if;

  if v_order is not null then
    select status, organization_id into v_order_status, v_order_org
    from purchase_orders where id = v_order for update;
    if v_order_org is null then
      raise exception 'complete_purchase_receipt: ordine collegato non trovato' using errcode = 'P0044';
    end if;
    if v_order_org is distinct from v_org then
      raise exception 'complete_purchase_receipt: l''ordine collegato appartiene a un''altra organizzazione' using errcode = 'P0045';
    end if;
    if v_order_status = 'received' then
      raise exception 'complete_purchase_receipt: l''ordine collegato risulta già ricevuto a magazzino' using errcode = 'P0041';
    end if;
    if v_order_status = 'cancelled' then
      raise exception 'complete_purchase_receipt: l''ordine collegato è annullato' using errcode = 'P0041';
    end if;
    -- 061: lock di TUTTE le righe d'ordine: il residuo letto sotto è quello vero
    -- anche con un altro completamento concorrente sullo stesso ordine.
    perform 1 from order_line_items where purchase_order_id = v_order for update;
  end if;

  for v_line in
    select * from purchase_receipt_lines
    where receipt_id = p_receipt_id
      and (p_line_ids is null or id = any(p_line_ids))
    order by sort_order, created_at
    for update
  loop
    v_delta := v_line.qty_received - v_line.qty_posted;

    if v_delta < 0 then
      raise exception 'complete_purchase_receipt: qty_received (%) sotto il già contabilizzato (%) sulla riga "%"',
        v_line.qty_received, v_line.qty_posted, v_line.raw_product_name using errcode = 'P0042';
    end if;
    continue when v_delta = 0;

    if v_line.product_id is null then
      raise exception 'complete_purchase_receipt: riga "%" senza prodotto associato: risolvi il matching prima di completare',
        v_line.raw_product_name using errcode = 'P0042';
    end if;

    select unit, name into v_product_unit, v_product_name
    from ingredient_products
    where id = v_line.product_id and organization_id = v_org;
    if v_product_unit is null then
      raise exception 'complete_purchase_receipt: il prodotto della riga "%" non appartiene a questa organizzazione',
        v_line.raw_product_name using errcode = 'P0045';
    end if;

    v_factor := unit_conversion_factor(v_line.unit, v_product_unit);
    if v_factor is null then
      raise exception
        'complete_purchase_receipt: unità % della riga "%" incompatibile con il prodotto "%" (unità %)',
        v_line.unit, v_line.raw_product_name, v_product_name, v_product_unit
        using errcode = 'P0212';
    end if;
    v_post_qty := v_delta * v_factor;

    -- ── 061: avanzamento ordine PRIMA del movimento, solo sulla riga target ──
    -- Regola (ADR 002):
    --   * riga collegata (order_line_item_id) → si evade SOLO quella riga;
    --   * riga non collegata con lo stesso prodotto su UNA riga d'ordine →
    --     quella, e il collegamento viene registrato;
    --   * riga non collegata con lo stesso prodotto su PIÙ righe d'ordine →
    --     riempimento deterministico per id fino al residuo di ciascuna;
    --   * prodotto non presente nell'ordine → merce non ordinata: entra a
    --     magazzino senza avanzare l'ordine (la differenza la vede la verifica
    --     documenti);
    --   * eccedenza oltre il residuo → RIFIUTO P0046, nessuna scrittura.
    if v_order is not null and not coalesce(v_line.off_order, false) then  -- 100: la parte fuori ordine non tocca l'ordine
      v_left := v_delta;
      v_targets := 0;
      v_single_oli := null;
      for v_oli in
        select id, quantity_ordered, coalesce(quantity_received, 0) as received, unit
        from order_line_items
        where purchase_order_id = v_order
          and case when v_line.order_line_item_id is not null
                   then id = v_line.order_line_item_id
                   else ingredient_product_id = v_line.product_id end
        order by id
      loop
        v_targets := v_targets + 1;
        v_single_oli := case when v_targets = 1 then v_oli.id else null end;
        exit when v_left <= c_eps;

        v_oli_factor := unit_conversion_factor(v_line.unit, v_oli.unit);
        if v_oli_factor is null then
          raise exception
            'complete_purchase_receipt: unità % della riga "%" incompatibile con la riga d''ordine (unità %)',
            v_line.unit, v_line.raw_product_name, v_oli.unit using errcode = 'P0212';
        end if;
        v_residual := v_oli.quantity_ordered - v_oli.received;
        continue when v_residual <= c_eps;

        v_take := least(v_left, v_residual / v_oli_factor);
        update order_line_items
        set quantity_received = v_oli.received + v_take * v_oli_factor
        where id = v_oli.id;
        v_left := v_left - v_take;
      end loop;

      if v_targets > 0 and v_left > c_eps then
        raise exception
          'Eccedenza sulla riga "%": ricevuti % % oltre il residuo dell''ordine. Correggi la quantità (o registra la merce extra in un ricevimento senza ordine) — ADR 002.',
          v_line.raw_product_name, round(v_left, 4), v_line.unit using errcode = 'P0046';
      end if;

      -- collegamento registrato quando l'abbinamento è univoco
      if v_line.order_line_item_id is null and v_targets = 1 and v_single_oli is not null then
        update purchase_receipt_lines set order_line_item_id = v_single_oli where id = v_line.id;
      end if;
    end if;

    -- ── Movimento a magazzino (dopo la verifica dell'ordine) ──────────────────
    select current_quantity into v_before
    from inventory_levels
    where organization_id = v_org and ingredient_product_id = v_line.product_id
    for update;
    v_before := coalesce(v_before, 0);

    insert into inventory_movements (
      organization_id, ingredient_product_id, movement_type, quantity_delta,
      unit, reference_type, reference_id, performed_by, qty_before, qty_after, notes
    ) values (
      v_org, v_line.product_id, 'purchase_receipt', v_post_qty,
      v_product_unit, 'purchase_receipt', p_receipt_id, v_user, v_before, v_before + v_post_qty,
      nullif(concat_ws(' · ',
        'riga: ' || v_line.raw_product_name,
        case when v_line.lot_number is not null then 'lotto ' || v_line.lot_number end,
        case when v_factor <> 1 then format('convertito da %s %s', v_delta, v_line.unit) end
      ), '')
    );

    if v_line.expiry_date is not null then
      insert into ingredient_batches (
        organization_id, ingredient_product_id, purchase_order_id, supplier_id,
        lot_number, expiry_date, quantity_received, quantity_remaining, unit,
        receipt_line_id, notes
      ) values (
        v_org, v_line.product_id, v_order, v_supplier,
        v_line.lot_number, v_line.expiry_date, v_post_qty, v_post_qty, v_product_unit,
        v_line.id, 'Da ricevimento ' || p_receipt_id
      );
    end if;

    update purchase_receipt_lines
    set qty_posted = v_line.qty_received,
        line_status = case
          when v_line.discrepancy_reason is not null then 'discrepancy'::receipt_line_status
          when v_line.qty_expected is null then 'received'::receipt_line_status
          when v_line.qty_received >= v_line.qty_expected then 'received'::receipt_line_status
          else 'partial'::receipt_line_status
        end
    where id = v_line.id;

    v_posted_any := true;
  end loop;

  -- ── 068 (ADR 006): stato per RIGA D'ORDINE ──────────────────────────────────
  -- Più righe di lotto possono evadere la stessa riga d'ordine. Il gruppo è
  -- completo se il suo ricevuto ≥ il suo atteso (somme nell'unità della riga
  -- d'ordine): allora tutte le sue righe senza discrepanza sono 'received',
  -- anche quelle senza un nuovo delta in questa conferma. Un gruppo con unità
  -- non convertibili resta riga per riga, come le righe senza ordine.
  with grp as (
    select l.order_line_item_id as oli_id,
           sum(l.qty_posted * unit_conversion_factor(l.unit, oli.unit)) as rec,
           sum(coalesce(l.qty_expected, 0) * unit_conversion_factor(l.unit, oli.unit)) as expected
    from purchase_receipt_lines l
    join order_line_items oli on oli.id = l.order_line_item_id
    where l.receipt_id = p_receipt_id
    group by l.order_line_item_id
    having bool_and(unit_conversion_factor(l.unit, oli.unit) is not null)
  )
  update purchase_receipt_lines l
  set line_status = 'received'::receipt_line_status
  from grp
  where l.receipt_id = p_receipt_id
    and l.order_line_item_id = grp.oli_id
    and grp.rec > c_eps
    and grp.rec >= grp.expected - c_eps
    and l.discrepancy_reason is null
    and l.qty_posted >= l.qty_received - c_eps
    and l.line_status not in ('discrepancy', 'received');

  with grp as (
    select l.order_line_item_id as oli_id,
           sum(l.qty_posted * unit_conversion_factor(l.unit, oli.unit)) as rec,
           sum(coalesce(l.qty_expected, 0) * unit_conversion_factor(l.unit, oli.unit)) as expected
    from purchase_receipt_lines l
    join order_line_items oli on oli.id = l.order_line_item_id
    where l.receipt_id = p_receipt_id
    group by l.order_line_item_id
    having bool_and(unit_conversion_factor(l.unit, oli.unit) is not null)
  )
  select
    bool_or(l.line_status = 'discrepancy' or l.discrepancy_reason is not null),
    bool_or(g.oli_id is null and l.line_status = 'partial'),
    bool_or(g.oli_id is null and l.line_status in ('pending', 'matched')
            and coalesce(l.qty_expected, 0) > 0 and l.qty_posted < l.qty_expected),
    bool_or(g.oli_id is not null and g.rec < g.expected - c_eps),
    bool_or(l.qty_received > l.qty_posted + c_eps)
    into v_has_discrepancy, v_has_partial, v_has_pending, v_group_open, v_unposted
  from purchase_receipt_lines l
  left join grp g on g.oli_id = l.order_line_item_id
  where l.receipt_id = p_receipt_id;

  v_new_status := case
    when coalesce(v_has_discrepancy, false) then 'discrepancy'::receipt_status
    when coalesce(v_has_partial, false) or coalesce(v_has_pending, false)
         or coalesce(v_group_open, false) or coalesce(v_unposted, false) then 'partial'::receipt_status
    else 'completed'::receipt_status
  end;

  update purchase_receipts
  set status = v_new_status,
      updated_at = now(),
      completed_at = case when v_new_status in ('completed', 'discrepancy') then now() else completed_at end
  where id = p_receipt_id;

  if v_order is not null and v_posted_any then
    if not exists (
      select 1 from order_line_items
      where purchase_order_id = v_order
        and coalesce(quantity_received, 0) < quantity_ordered - c_eps
    ) then
      update purchase_orders set status = 'received' where id = v_order;
      insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
      values (v_order, v_order_status, 'received', v_user,
              'Ricevuto tramite goods receipt ' || p_receipt_id);
    elsif v_order_status is distinct from 'partial' then
      update purchase_orders set status = 'partial' where id = v_order;
      insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
      values (v_order, v_order_status, 'partial', v_user,
              'Ricezione parziale tramite goods receipt ' || p_receipt_id);
    end if;
  end if;

  return v_new_status;
end;
$$;
revoke all on function public.post_receipt_lines(uuid, uuid[]) from public, anon, authenticated;
comment on function public.post_receipt_lines(uuid, uuid[]) is
  '100: corpo del carico (068/074 + off_order) con perimetro di righe facoltativo; lo stato si calcola sul caricato. Interna.';

create or replace function public.complete_purchase_receipt(p_receipt_id uuid)
returns receipt_status
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.assert_org_writer('complete_purchase_receipt');  -- 074 (P1): viewer = sola lettura
  return public.post_receipt_lines(p_receipt_id, null);
end;
$$;
comment on function public.complete_purchase_receipt(uuid) is 'v5 (100): come la v4 (068) con il controllo di ruolo (074); una riga off_order non si instrada sull''ordine. Carica tutto il ricevimento (post_receipt_lines senza perimetro).';

-- ── 4) receive_delivery_note v2 ──────────────────────────────────────────────
create or replace function public.receive_delivery_note(p_command jsonb, p_request_key uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_mode     text := p_command->>'mode';
  v_supplier uuid := nullif(p_command->>'supplier_id', '')::uuid;
  v_number   text := nullif(btrim(coalesce(p_command->>'ddt_number', '')), '');
  v_date     date := nullif(p_command->>'ddt_date', '')::date;
  v_order    uuid := nullif(p_command->>'order_id', '')::uuid;
  v_seen     uuid := nullif(p_command->>'receipt_id', '')::uuid;
  v_lines    jsonb := coalesce(p_command->'lines', '[]'::jsonb);
  v_hash     text;
  v_result   jsonb;
  v_found    uuid;
  v_receipt  purchase_receipts%rowtype;
  v_status   receipt_status;
  v_l        jsonb;
  v_n        int := 0;
  v_key      text;
  v_link     text;
  v_code     text;
  v_desc     text;
  v_name     text;
  v_new_unit unit_of_measure;
  v_product  uuid;
  v_pid      uuid;
  v_pname    text;
  v_punit    unit_of_measure;
  v_psupplier uuid;
  v_psku     text;
  v_pactive  boolean;
  v_line     purchase_receipt_lines%rowtype;
  v_new_oli  uuid;
  v_line_id  uuid;
  v_seen_posted numeric;
  v_qty      numeric;
  v_unit     unit_of_measure;
  v_target   unit_of_measure;
  v_factor   numeric;
  v_q        numeric(12,4);
  v_expected numeric(12,4);
  v_docq     numeric(12,4);
  v_reason   text;
  v_created  jsonb := '[]'::jsonb;
  v_reused   jsonb := '[]'::jsonb;
  v_linked   int := 0;
  v_touched  uuid[] := '{}';
  v_posted   jsonb := '[]'::jsonb;
  v_open     jsonb := '[]'::jsonb;
  v_to_post  boolean;
  v_incomplete boolean := coalesce((p_command->>'incomplete')::boolean, false);
  -- 100: pratica del DDT (anche senza fornitore), lotti, parte fuori ordine, confezione, stato visto per riga.
  v_document uuid := nullif(p_command->>'document_id', '')::uuid;
  v_scope    uuid[];      -- 100: righe del documento (collegamenti persistenti) che questa conferma carica
  v_oli_id   uuid;
  v_oli_rec  numeric;
  v_practice boolean := coalesce((p_command->>'practice')::boolean, false);
  -- 100: `draft` = salva nella pratica ciò che chi opera ha detto (quantità, lotti, confezione) SENZA caricare.
  v_draft    boolean := coalesce((p_command->>'draft')::boolean, false);
  v_pos      int;
  v_lots     jsonb;
  v_lot      jsonb;
  v_lot1     jsonb;
  v_lot_sum  numeric;
  v_lot_ok   boolean;
  v_extra    numeric;
  v_main_qty numeric;
  v_plan     jsonb;        -- 100: parti figlie della riga (lotti successivi, parti fuori ordine), in ordine di DDT
  v_part     jsonb;
  v_on_left  numeric;      -- quantità sull'ordine ancora da assegnare ai lotti
  v_lq       numeric;
  v_on       numeric;
  v_off      numeric;
  v_child    purchase_receipt_lines%rowtype;
  v_child_key text;
  v_kept     text[];
  v_i        int;
  v_pack     jsonb;
  v_pack_size numeric;
begin
  perform public.assert_org_writer('receive_delivery_note');
  if v_mode is null or v_mode not in ('receive', 'catalog') then
    raise exception 'receive_delivery_note: modalità non valida' using errcode = 'P0001';
  end if;
  if jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) = 0 or jsonb_array_length(v_lines) > 200 then
    raise exception 'receive_delivery_note: righe non valide' using errcode = 'P0001';
  end if;
  if v_supplier is null then
    -- 100: senza fornitore si apre solo la pratica di un DDT archiviato, con righe da completare e nessuna quantità.
    if not (v_practice and v_mode = 'receive' and v_document is not null) then
      raise exception 'Fornitore non trovato in questa organizzazione.' using errcode = 'P0044';
    end if;
    if exists (select 1 from jsonb_array_elements(v_lines) e
                where coalesce(e->>'link', '') <> 'open' or nullif(e->>'quantity', '') is not null) then
      raise exception 'Senza fornitore la pratica si apre solo con righe da completare: collega prima il fornitore.'
        using errcode = 'P0044';
    end if;
  elsif not exists (select 1 from suppliers where id = v_supplier and organization_id = v_org) then
    raise exception 'Fornitore non trovato in questa organizzazione.' using errcode = 'P0044';
  end if;
  if v_document is not null and not exists (
    select 1 from commercial_documents where id = v_document and organization_id = v_org and document_type = 'delivery_note') then
    raise exception 'Documento non trovato fra i DDT di questa organizzazione.' using errcode = 'P0044';
  end if;
  if v_mode = 'receive' and v_date is null then
    raise exception 'Per registrare la merce serve la data del documento.' using errcode = 'P0001';
  end if;

  -- Stessa richiesta (chiave e contenuto): l'esito già registrato, nessun secondo effetto.
  v_hash := md5(p_command::text);
  v_result := public.command_replay(v_org, p_request_key, 'receipts.delivery_note', v_hash);
  if v_result is not null then
    return v_result;
  end if;

  -- Una conferma alla volta per organizzazione: due persone che propongono lo
  -- stesso prodotto nuovo, o lo stesso DDT, si mettono in fila qui.
  perform pg_advisory_xact_lock(hashtextextended('delivery_note:' || v_org::text, 0));

  -- ── Ricevimento: quello visto nel riepilogo, o nessuno ─────────────────────
  if v_mode = 'receive' then
    v_found := public.find_delivery_note_receipt(v_supplier, v_number, v_date);
    -- 100: lo stesso documento (stesso file) è già una pratica, anche se allora mancava il fornitore.
    if v_found is null and v_document is not null then
      select id into v_found from purchase_receipts
       where organization_id = v_org and source_document_id = v_document and status <> 'cancelled'
       order by created_at desc limit 1;
    end if;
    -- … o le righe di quel documento stanno già nella sessione di un ordine aperta da un altro DDT (061: una sola).
    if v_found is null and v_document is not null then
      select l.receipt_id into v_found
        from document_line_items d
        join purchase_receipt_lines l on l.id = d.receipt_line_id
        join purchase_receipts r on r.id = l.receipt_id
       where d.document_id = v_document and r.organization_id = v_org and r.status <> 'cancelled'
       order by r.created_at desc limit 1;
    end if;
    if v_found is null and v_order is not null then
      select id into v_found from purchase_receipts
       where organization_id = v_org and purchase_order_id = v_order and status in ('draft', 'expected', 'partial')
       order by created_at desc limit 1;
    end if;
    if v_found is not null and v_found is distinct from v_seen then
      raise exception 'Per questo documento nel frattempo è stato aperto o registrato un ricevimento: rivedi il riepilogo aggiornato.'
        using errcode = 'P0290', detail = 'receipt';
    end if;
    if v_seen is not null then
      select * into v_receipt from purchase_receipts where id = v_seen for update;
      if not found or v_receipt.organization_id is distinct from v_org
         or v_receipt.purchase_order_id is distinct from v_order
         or (v_receipt.supplier_id is not null and v_receipt.supplier_id is distinct from v_supplier) then
        raise exception 'Il ricevimento di questo documento non è più quello del riepilogo: rivedilo.'
          using errcode = 'P0290', detail = 'receipt';
      end if;
    elsif v_order is not null then
      -- find-or-create canonico della sessione dell'ordine (061). La chiamata sta in un'istruzione
      -- a sé: dentro il WHERE la riga appena creata non sarebbe visibile alla stessa istruzione.
      v_found := public.open_receipt_for_order(v_order, 'bakery', v_number, v_date, null);
      select * into v_receipt from purchase_receipts where id = v_found for update;
      if not found then
        raise exception 'receive_delivery_note: il ricevimento dell''ordine non risulta aperto' using errcode = 'P0001';
      end if;
    else
      insert into purchase_receipts (organization_id, mode, supplier_id, ddt_number, ddt_date, status, created_by, notes, source_document_id)
      values (v_org, 'bakery', v_supplier, v_number, v_date, 'draft', v_user,
              case when v_practice then 'Pratica del DDT: righe lette dalla foto, merce ancora da dichiarare arrivata.' else 'Merce dichiarata arrivata come da DDT.' end,
              v_document)
      returning * into v_receipt;
    end if;
    if v_receipt.status in ('completed', 'cancelled') then
      raise exception 'Il ricevimento di questo documento è già chiuso: non carico nulla una seconda volta.'
        using errcode = 'P0040';
    end if;
    update purchase_receipts
       set supplier_id = coalesce(supplier_id, v_supplier),
           ddt_number  = coalesce(ddt_number, v_number),
           ddt_date    = coalesce(ddt_date, v_date),
           source_document_id = coalesce(source_document_id, v_document),
           updated_at  = now()
     where id = v_receipt.id;
    -- 100: lock dell'ordine e delle sue righe PRIMA delle righe del ricevimento (stesso ordine dei lock di
    -- post_receipt_lines): il residuo confrontato sotto è quello vero fino al carico.
    if v_receipt.purchase_order_id is not null then
      perform 1 from purchase_orders where id = v_receipt.purchase_order_id for update;
      perform 1 from order_line_items where purchase_order_id = v_receipt.purchase_order_id for update;
    end if;
  end if;

  -- ── Righe ──────────────────────────────────────────────────────────────────
  for v_l in select value from jsonb_array_elements(v_lines) loop
    v_n := v_n + 1;
    v_key  := v_l->>'key';
    v_link := v_l->>'link';
    v_code := nullif(btrim(coalesce(v_l->>'code', '')), '');
    v_desc := btrim(coalesce(v_l->>'description', ''));
    if v_key is null or char_length(v_key) not between 3 and 240 or v_desc = '' or char_length(v_desc) > 300
       or v_link is null or v_link not in ('existing', 'new', 'open') then
      raise exception 'receive_delivery_note: riga % non valida', v_n using errcode = 'P0001';
    end if;
    if v_mode = 'catalog' and v_link = 'open' then
      raise exception 'receive_delivery_note: riga % senza prodotto in un comando di solo catalogo', v_n using errcode = 'P0001';
    end if;

    -- Prodotto: esistente, nuovo, oppure nessuno (riga che resta aperta).
    v_product := null;
    v_pid := null; v_pname := null; v_punit := null; v_psupplier := null; v_psku := null; v_pactive := null;
    if v_link = 'existing' then
      select id, name, unit into v_pid, v_pname, v_punit from ingredient_products
       where id = nullif(v_l->>'product_id', '')::uuid and organization_id = v_org and is_active;
      if v_pid is null then
        raise exception 'Un ingrediente collegato a «%» non è più disponibile: rivedi il riepilogo.', v_desc
          using errcode = 'P0290', detail = 'product';
      end if;
      v_product := v_pid;
    elsif v_link = 'new' then
      v_name := btrim(coalesce(v_l->>'new_name', ''));
      if v_name = '' or char_length(v_name) > 200
         or coalesce(v_l->>'new_unit', '') not in ('g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio') then
        raise exception 'receive_delivery_note: prodotto nuovo della riga % non valido', v_n using errcode = 'P0001';
      end if;
      v_new_unit := (v_l->>'new_unit')::unit_of_measure;
      -- Lo stesso articolo dello stesso fornitore è già a catalogo (un'altra persona
      -- lo ha appena creato): si riusa, non nasce un doppione.
      if v_code is not null then
        select id, name, unit, supplier_id, sku, is_active into v_pid, v_pname, v_punit, v_psupplier, v_psku, v_pactive
          from ingredient_products
         where organization_id = v_org and supplier_id = v_supplier and is_active
           and lower(btrim(sku)) = lower(v_code)
         order by created_at limit 1;
      end if;
      if v_pid is null then
        select id, name, unit, supplier_id, sku, is_active into v_pid, v_pname, v_punit, v_psupplier, v_psku, v_pactive
          from ingredient_products
         where organization_id = v_org and lower(btrim(name)) = lower(v_name)
         order by (name = v_name) desc, created_at limit 1;
        -- Un nome uguale NON basta a dire che è lo stesso prodotto: serve lo stesso
        -- fornitore e nessun codice diverso.
        if v_pid is not null and not (
             v_pactive
             and v_psupplier is not distinct from v_supplier
             and (v_psku is null or v_code is null or lower(btrim(v_psku)) = lower(v_code))) then
          raise exception 'Esiste già un ingrediente «%» che non è questo prodotto: rivedi il riepilogo.', v_pname
            using errcode = 'P0290', detail = 'name';
        end if;
      end if;
      if v_pid is not null then
        if v_punit is distinct from v_new_unit then
          raise exception '«%» è già a catalogo con un''altra unità (%): rivedi il riepilogo.', v_pname, v_punit
            using errcode = 'P0290', detail = 'unit';
        end if;
        v_product := v_pid;
        if not v_reused @> jsonb_build_array(jsonb_build_object('id', v_pid))
           and not v_created @> jsonb_build_array(jsonb_build_object('id', v_pid)) then
          v_reused := v_reused || jsonb_build_object('id', v_pid, 'name', v_pname, 'unit', v_punit);
        end if;
      else
        -- Nasce senza prezzo: un prezzo letto dal DDT non è un prezzo verificato (registro prezzi, 069).
        insert into ingredient_products (organization_id, supplier_id, name, sku, unit, notes)
        values (v_org, v_supplier, v_name, v_code, v_new_unit,
                'Creato dal DDT' || coalesce(' n. ' || v_number, '') || coalesce(' del ' || to_char(v_date, 'DD/MM/YYYY'), '') || '.')
        returning id into v_product;
        v_created := v_created || jsonb_build_object('id', v_product, 'name', v_name, 'unit', v_new_unit);
      end if;
    end if;

    -- Collegamento verificato: la prossima volta questa riga non si chiede più.
    if v_product is not null and coalesce(v_l->>'link_key', '') ~ '^(code|name):.{1,220}$' then
      perform public.supplier_item_link_upsert(v_org, v_supplier, v_l->>'link_key', v_code, v_desc, v_product);
      v_linked := v_linked + 1;
    end if;

    continue when v_mode = 'catalog';

    -- ── Riga del ricevimento ─────────────────────────────────────────────────
    v_line_id     := nullif(v_l->>'line_id', '')::uuid;
    v_seen_posted := coalesce(nullif(v_l->>'seen_posted', '')::numeric, 0);
    v_qty         := nullif(v_l->>'quantity', '')::numeric;
    v_docq        := nullif(v_l->>'doc_quantity', '')::numeric;
    v_reason      := nullif(btrim(coalesce(v_l->>'open_reason', '')), '');
    if coalesce(v_l->>'unit', '') not in ('g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio') then
      raise exception 'receive_delivery_note: unità della riga % non valida', v_n using errcode = 'P0001';
    end if;
    v_unit := (v_l->>'unit')::unit_of_measure;
    if v_qty is not null and (v_qty < 0 or v_qty > 1000000) then
      raise exception 'receive_delivery_note: quantità della riga % non valida', v_n using errcode = 'P0001';
    end if;
    if v_qty is not null and v_qty > 0 and v_product is null then
      raise exception 'La riga «%» non ha un prodotto: non si può caricare.', v_desc using errcode = 'P0042';
    end if;
    if coalesce(v_l->>'basis', 'as_document') not in ('as_document', 'stated') then
      raise exception 'receive_delivery_note: provenienza della riga % non valida', v_n using errcode = 'P0001';
    end if;

    v_line := null;
    if v_line_id is not null then
      select * into v_line from purchase_receipt_lines
       where id = v_line_id and receipt_id = v_receipt.id for update;
      if not found or (v_line.document_key is not null and v_line.document_key <> v_key) then
        raise exception 'Le righe del ricevimento sono cambiate dopo il riepilogo: rivedilo.'
          using errcode = 'P0290', detail = 'line';
      end if;
    elsif exists (select 1 from purchase_receipt_lines where receipt_id = v_receipt.id and document_key = v_key) then
      raise exception 'Questa riga del documento è già nel ricevimento: rivedi il riepilogo aggiornato.'
        using errcode = 'P0290', detail = 'line';
    elsif nullif(v_l->>'order_line_id', '') is not null then
      -- Sessione dell'ordine appena aperta: la riga del documento adotta quella della riga d'ordine,
      -- così ordinato, documentato e ricevuto stanno sulla stessa riga.
      select * into v_line from purchase_receipt_lines
       where receipt_id = v_receipt.id and order_line_item_id = (v_l->>'order_line_id')::uuid
         and document_key is null and not (id = any(v_touched))
       order by sort_order, created_at limit 1 for update;
    end if;
    if v_line.id = any(v_touched) then
      raise exception 'receive_delivery_note: due righe del comando puntano alla stessa riga del ricevimento' using errcode = 'P0001';
    end if;
    -- 100: la riga (con i suoi lotti) com'era nel riepilogo. Un collega l'ha cambiata nel frattempo → nessuna scrittura.
    if v_line.id is not null and nullif(v_l->>'seen_state', '') is not null
       and v_l->>'seen_state' is distinct from public.receipt_line_state(v_line.id) then
      raise exception 'La riga «%» è stata modificata dopo il riepilogo: rivedi il riepilogo aggiornato.', v_desc
        using errcode = 'P0290', detail = 'line';
    end if;
    -- Quantità già caricate: devono essere quelle viste nel riepilogo.
    if coalesce(v_line.qty_posted, 0) <> v_seen_posted then
      raise exception 'Per «%» nel frattempo è stata registrata altra merce: rivedi il riepilogo aggiornato.', v_desc
        using errcode = 'P0290', detail = 'posted';
    end if;
    -- 100: il ricevuto della riga d'ordine visto nel riepilogo (da cui si sono calcolati «sull'ordine» e
    -- «fuori ordine»). Cambiato nel frattempo (un altro DDT della sessione ha caricato) → riepilogo da rifare.
    if nullif(v_l->>'seen_order_received', '') is not null and v_receipt.purchase_order_id is not null then
      v_oli_id := coalesce(nullif(v_l->>'order_line_id', '')::uuid, v_line.order_line_item_id);
      if v_oli_id is not null then
        select coalesce(quantity_received, 0) into v_oli_rec from order_line_items
         where id = v_oli_id and purchase_order_id = v_receipt.purchase_order_id;
        if v_oli_rec is distinct from (v_l->>'seen_order_received')::numeric then
          raise exception 'Per «%» nel frattempo sull''ordine è stata ricevuta altra merce: rivedi il riepilogo aggiornato.', v_desc
            using errcode = 'P0290', detail = 'order';
        end if;
      end if;
    end if;
    if v_line.id is not null and v_line.product_id is not null and v_product is not null
       and v_line.product_id <> v_product and v_line.qty_posted > 0 then
      raise exception 'La riga «%» ha già un carico con un altro prodotto: non cambia collegamento.', v_desc
        using errcode = 'P0290', detail = 'product';
    end if;

    -- Unità della riga: quella già in uso se la riga esiste con un carico o viene
    -- dall'ordine; altrimenti quella del comando. Le quantità si convertono, mai si riscrivono.
    v_target := case when v_line.id is not null and (v_line.qty_posted > 0 or v_line.order_line_item_id is not null)
                     then v_line.unit else v_unit end;
    v_factor := unit_conversion_factor(v_unit, v_target);
    if v_factor is null then
      raise exception 'Unità % della riga «%» incompatibile con quella del ricevimento (%).', v_unit, v_desc, v_target
        using errcode = 'P0212';
    end if;
    if v_product is not null then
      select unit, name into v_punit, v_pname from ingredient_products where id = v_product;
      if unit_conversion_factor(v_target, v_punit) is null then
        raise exception 'Unità % della riga «%» incompatibile con «%» (unità %).', v_target, v_desc, v_pname, v_punit
          using errcode = 'P0212';
      end if;
    end if;
    -- 100: lotti (la somma è il ricevuto) e parte fuori ordine; la riga principale tiene il primo lotto.
    v_pos  := nullif(v_l->>'position', '')::int;
    v_lots := case when jsonb_typeof(v_l->'lots') = 'array' then v_l->'lots' else '[]'::jsonb end;
    v_extra := nullif(v_l->>'extra', '')::numeric;
    v_main_qty := v_qty;
    if jsonb_array_length(v_lots) > 1 or v_extra is not null then
      if v_qty is null or v_qty <= 0 or v_product is null then
        raise exception 'receive_delivery_note: lotti o parte fuori ordine della riga % senza quantità o senza prodotto', v_n using errcode = 'P0001';
      end if;
      -- Lotti su una riga già caricata non cambiano da qui; la parte fuori ordine sì (la parte principale non scende
      -- sotto il caricato: lo ricontrolla P0042 più sotto).
      if coalesce(v_line.qty_posted, 0) > 0 and jsonb_array_length(v_lots) > 1 then
        raise exception 'La riga «%» è già caricata in parte: i suoi lotti non cambiano più.', v_desc
          using errcode = 'P0290', detail = 'line';
      end if;
      if v_extra is not null and (v_extra <= 0 or v_extra > v_qty) then  -- = v_qty: tutto fuori ordine (residuo già ricevuto)
        raise exception 'receive_delivery_note: parte fuori ordine della riga % non valida', v_n using errcode = 'P0001';
      end if;
    end if;
    -- Il piano delle parti. Senza lotti: la riga tiene v_qty - extra, la figlia «#fuori-ordine» l'extra (stesso lotto).
    -- Con più lotti: la parte sull'ordine (v_qty - extra) riempie i lotti NELL'ORDINE DEL DDT; ciò che di un lotto
    -- resta oltre va in una figlia fuori ordine dello STESSO lotto. Regola fissa: chi opera non la sceglie.
    v_plan := '[]'::jsonb;
    if jsonb_array_length(v_lots) > 1 then
      select coalesce(sum(nullif(e->>'quantity', '')::numeric), 0), coalesce(bool_and(nullif(e->>'quantity', '')::numeric > 0), false)
        into v_lot_sum, v_lot_ok from jsonb_array_elements(v_lots) e;
      if not v_lot_ok or abs(v_lot_sum - v_qty) > 0.00005 then
        raise exception 'Per «%» la somma dei lotti (%) non è uguale al ricevuto (%): correggi i lotti.',
          v_desc, trim(to_char(v_lot_sum, 'FM999999990.####')), trim(to_char(v_qty, 'FM999999990.####')) using errcode = 'P0293';
      end if;
      v_on_left := v_qty - coalesce(v_extra, 0);
      for v_i in 0 .. jsonb_array_length(v_lots) - 1 loop
        v_lq  := (v_lots->v_i->>'quantity')::numeric;
        v_on  := least(v_lq, greatest(v_on_left, 0));
        v_off := v_lq - v_on;   -- per sottrazione: le parti di un lotto sommano sempre al lotto
        v_on_left := v_on_left - v_on;
        if v_i = 0 then
          v_main_qty := v_on;
          if v_off > 0 then
            v_plan := v_plan || jsonb_build_array((v_lots->0) || jsonb_build_object('quantity', v_off, 'off', true, 'suffix', '#fuori-ordine'));
          end if;
        else
          if v_on > 0 then
            v_plan := v_plan || jsonb_build_array((v_lots->v_i) || jsonb_build_object('quantity', v_on, 'off', false, 'suffix', '#lotto-' || (v_i + 1)));
          end if;
          if v_off > 0 then
            v_plan := v_plan || jsonb_build_array((v_lots->v_i) || jsonb_build_object('quantity', v_off, 'off', true, 'suffix', '#lotto-' || (v_i + 1) || '#fuori-ordine'));
          end if;
        end if;
      end loop;
    elsif v_extra is not null then
      v_main_qty := v_qty - v_extra;
      -- lotto e scadenza: quelli della riga, presi dopo averla scritta
      v_plan := jsonb_build_array(jsonb_build_object('quantity', v_extra, 'off', true, 'suffix', '#fuori-ordine', 'inherit', true));
    end if;
    v_lot1 := case when jsonb_array_length(v_lots) >= 1 then v_lots->0
                   else jsonb_build_object('lot', v_l->'lot', 'expiry', v_l->'expiry', 'lot_basis', v_l->'lot_basis', 'expiry_basis', v_l->'expiry_basis') end;
    v_pack := case when jsonb_typeof(v_l->'pack') = 'object' then v_l->'pack' end;
    v_pack_size := nullif(v_pack->>'size', '')::numeric;
    if v_pack is not null and (v_pack_size is null or v_pack_size <= 0 or coalesce(v_pack->>'basis', '') not in ('stated', 'remembered')) then
      raise exception 'receive_delivery_note: confezione della riga % non valida', v_n using errcode = 'P0001';
    end if;
    v_q := case when v_main_qty is null then coalesce(v_line.qty_received, 0) else round(v_main_qty * v_factor, 4) end;
    if v_q < coalesce(v_line.qty_posted, 0) then
      raise exception 'Per «%» risultano già caricati % %: non si scende sotto con questa conferma.',
        v_desc, trim(to_char(v_line.qty_posted, 'FM999999990.####')), v_target using errcode = 'P0042';
    end if;
    v_expected := nullif(round(coalesce(nullif(v_l->>'expected', '')::numeric, 0) * v_factor, 4), 0);

    if v_line.id is null then
      -- 100: un secondo DDT nella sessione dell'ordine (la riga d'ordine è già adottata dal primo): la riga nuova
      -- resta comunque sulla riga d'ordine (ADR 006: più righe per riga d'ordine), se è di QUESTO ordine.
      v_new_oli := null;
      if nullif(v_l->>'order_line_id', '') is not null and v_receipt.purchase_order_id is not null then
        select id into v_new_oli from order_line_items
         where id = (v_l->>'order_line_id')::uuid and purchase_order_id = v_receipt.purchase_order_id;
      end if;
      insert into purchase_receipt_lines (
        receipt_id, product_id, raw_product_name, sku, qty_expected, qty_received, unit, line_status, sort_order,
        qty_documented, document_unit, document_key, open_reason, received_basis,
        document_position, lot_number, expiry_date, lot_basis, expiry_basis, pack_size, pack_basis, order_line_item_id)
      values (
        v_receipt.id, v_product, v_desc, v_code, v_expected, v_q, v_target,
        case when v_product is null then 'pending'::receipt_line_status else 'matched'::receipt_line_status end,
        (select count(*) from purchase_receipt_lines where receipt_id = v_receipt.id and part_of is null),
        v_docq, nullif(btrim(coalesce(v_l->>'doc_unit', '')), ''), v_key, v_reason,
        case when v_qty is not null and v_qty > 0 then coalesce(v_l->>'basis', 'as_document') end,
        v_pos, nullif(btrim(coalesce(v_lot1->>'lot', '')), ''), nullif(v_lot1->>'expiry', '')::date,
        case when nullif(btrim(coalesce(v_lot1->>'lot', '')), '') is not null then coalesce(nullif(v_lot1->>'lot_basis', ''), 'read') end,
        case when nullif(v_lot1->>'expiry', '') is not null then coalesce(nullif(v_lot1->>'expiry_basis', ''), 'read') end,
        v_pack_size, v_pack->>'basis', v_new_oli)
      returning * into v_line;
    else
      update purchase_receipt_lines
         set product_id     = coalesce(v_product, product_id),
             sku            = coalesce(sku, v_code),
             unit           = v_target,
             qty_expected   = coalesce(qty_expected, v_expected),
             qty_received   = v_q,
             qty_documented = coalesce(v_docq, qty_documented),
             document_unit  = coalesce(nullif(btrim(coalesce(v_l->>'doc_unit', '')), ''), document_unit),
             document_key   = v_key,
             open_reason    = v_reason,
             received_basis = case when v_qty is not null and v_q > qty_posted then coalesce(v_l->>'basis', 'as_document') else received_basis end,
             line_status    = case when line_status = 'pending' and coalesce(v_product, product_id) is not null
                                   then 'matched'::receipt_line_status else line_status end,
             document_position = coalesce(v_pos, document_position),
             lot_number     = coalesce(nullif(btrim(coalesce(v_lot1->>'lot', '')), ''), lot_number),
             lot_basis      = case when nullif(btrim(coalesce(v_lot1->>'lot', '')), '') is not null then coalesce(nullif(v_lot1->>'lot_basis', ''), 'read') else lot_basis end,
             expiry_date    = coalesce(nullif(v_lot1->>'expiry', '')::date, expiry_date),
             expiry_basis   = case when nullif(v_lot1->>'expiry', '') is not null then coalesce(nullif(v_lot1->>'expiry_basis', ''), 'read') else expiry_basis end,
             pack_size      = coalesce(v_pack_size, pack_size),
             pack_basis     = coalesce(v_pack->>'basis', pack_basis)
       where id = v_line.id
      returning * into v_line;
    end if;
    v_touched := v_touched || v_line.id;

    -- 100: righe dei lotti successivi e parte fuori ordine (ADR 006: un lotto è una riga del ricevimento).
    if v_l ? 'lots' or v_l ? 'extra' then
      v_kept := '{}';
      for v_part in select value from jsonb_array_elements(v_plan) loop
        if coalesce((v_part->>'inherit')::boolean, false) then
          -- La parte fuori ordine è la stessa merce: stesso lotto e stessa scadenza della riga (un lotto solo).
          v_lot := jsonb_strip_nulls(jsonb_build_object('quantity', v_part->'quantity', 'lot', v_line.lot_number, 'expiry', v_line.expiry_date,
                                                        'lot_basis', v_line.lot_basis, 'expiry_basis', v_line.expiry_basis));
        else
          v_lot := v_part;
        end if;
        -- Stessi prefissi di prima per «#lotto-N» e «#fuori-ordine» (225); il suffisso doppio ne lascia di più (≤ 240).
        v_child_key := left(v_key, case when v_part->>'suffix' like '#lotto-%#fuori-ordine' then 215 else 225 end) || (v_part->>'suffix');
        v_kept := v_kept || v_child_key;
        v_child := null;
        select * into v_child from purchase_receipt_lines
         where receipt_id = v_receipt.id and document_key = v_child_key for update;
        if v_child.id is not null and v_child.qty_posted > 0 then
          raise exception 'Per «%» una parte è già caricata: i lotti non cambiano da qui.', v_desc using errcode = 'P0290', detail = 'line';
        end if;
        if v_child.id is null then
          insert into purchase_receipt_lines (
            receipt_id, product_id, raw_product_name, sku, qty_received, unit, line_status, sort_order,
            order_line_item_id, document_key, document_position, part_of, off_order, received_basis,
            lot_number, expiry_date, lot_basis, expiry_basis)
          values (
            v_receipt.id, v_product, v_desc, v_code, round((v_lot->>'quantity')::numeric * v_factor, 4), v_target, 'matched', v_line.sort_order,
            case when not (v_part->>'off')::boolean then v_line.order_line_item_id end, v_child_key, v_line.document_position, v_line.id, (v_part->>'off')::boolean,
            coalesce(v_l->>'basis', 'as_document'),
            nullif(btrim(coalesce(v_lot->>'lot', '')), ''), nullif(v_lot->>'expiry', '')::date,
            case when nullif(btrim(coalesce(v_lot->>'lot', '')), '') is not null then coalesce(nullif(v_lot->>'lot_basis', ''), 'confirmed') end,
            case when nullif(v_lot->>'expiry', '') is not null then coalesce(nullif(v_lot->>'expiry_basis', ''), 'confirmed') end)
          returning * into v_child;
        else
          update purchase_receipt_lines
             set product_id = v_product, unit = v_target, qty_received = round((v_lot->>'quantity')::numeric * v_factor, 4),
                 lot_number = nullif(btrim(coalesce(v_lot->>'lot', '')), ''), expiry_date = nullif(v_lot->>'expiry', '')::date,
                 lot_basis = case when nullif(btrim(coalesce(v_lot->>'lot', '')), '') is not null then coalesce(nullif(v_lot->>'lot_basis', ''), 'confirmed') end,
                 expiry_basis = case when nullif(v_lot->>'expiry', '') is not null then coalesce(nullif(v_lot->>'expiry_basis', ''), 'confirmed') end
           where id = v_child.id
          returning * into v_child;
        end if;
        v_touched := v_touched || v_child.id;
      end loop;
      -- Lotti tolti nel frattempo (riepilogo rifatto con meno lotti): spariscono solo se non caricati.
      delete from purchase_receipt_lines
       where part_of = v_line.id and qty_posted = 0 and not (document_key = any(v_kept));
    end if;

    -- 100: formato della confezione ricordato per l'articolo di questo fornitore (solo se chi opera lo chiede).
    if v_pack is not null and coalesce((v_pack->>'remember')::boolean, false) and v_product is not null and v_supplier is not null
       and coalesce(v_l->>'link_key', '') ~ '^(code|name):.{1,220}$' then
      perform public.supplier_item_link_upsert(v_org, v_supplier, v_l->>'link_key', v_code, v_desc, v_product);
      update supplier_item_links
         set pack_unit = nullif(btrim(coalesce(v_l->>'doc_unit', '')), ''), pack_size = v_pack_size,
             pack_content_unit = v_target, pack_set_at = now(), pack_set_by = v_user, updated_at = now()
       where organization_id = v_org and supplier_id = v_supplier and item_key = v_l->>'link_key';
    end if;

    -- 100: la riga del documento archiviato (stessa posizione sul foglio) punta alla riga del ricevimento.
    if v_document is not null and v_pos is not null then
      update document_line_items set receipt_line_id = v_line.id
       where document_id = v_document and position = v_pos and receipt_line_id is distinct from v_line.id;
    end if;
  end loop;

  -- ── Carico: l'unico write-path, nella stessa transazione ───────────────────
  if v_mode = 'receive' then
    -- 100: con un documento la conferma carica SOLO le righe di quel documento: quelle del comando e quelle che le
    -- righe del documento archiviato puntano (collegamenti persistenti), con le loro parti (lotti, fuori ordine).
    -- Le bozze di un altro DDT della stessa sessione restano bozze. Senza documento: tutto il ricevimento (094).
    if v_document is not null then
      select coalesce(array_agg(l.id), '{}') into v_scope
        from purchase_receipt_lines l
       where l.receipt_id = v_receipt.id
         and (l.id = any(v_touched) or l.part_of = any(v_touched)
              or l.id in (select d.receipt_line_id from document_line_items d where d.document_id = v_document and d.receipt_line_id is not null)
              or l.part_of in (select d.receipt_line_id from document_line_items d where d.document_id = v_document and d.receipt_line_id is not null));
    end if;
    select exists (select 1 from purchase_receipt_lines where receipt_id = v_receipt.id and qty_received > qty_posted
                     and (v_scope is null or id = any(v_scope)))
      into v_to_post;
    select coalesce(jsonb_agg(jsonb_build_object(
             'line_id', l.id, 'key', l.document_key, 'product_id', l.product_id, 'name', p.name,
             'quantity', l.qty_received - l.qty_posted, 'unit', l.unit, 'basis', l.received_basis,
             'lot', l.lot_number, 'expiry', l.expiry_date, 'off_order', l.off_order, 'part_of', l.part_of)
             -- nell'ordine del DDT: la riga, poi lotto 2, 3, … (numerico), la parte fuori ordine dopo il suo lotto
             order by l.sort_order, l.part_of is not null, coalesce(substring(l.document_key from '#lotto-(\d+)')::int, 1),
                      l.document_key like '%#fuori-ordine', l.created_at), '[]'::jsonb)
      into v_posted
      from purchase_receipt_lines l
      join ingredient_products p on p.id = l.product_id
     where l.receipt_id = v_receipt.id and (v_scope is null or l.id = any(v_scope))
       and l.qty_received > l.qty_posted and not v_draft;
    if v_to_post and not v_draft then
      v_status := public.post_receipt_lines(v_receipt.id, v_scope);
    else
      v_status := v_receipt.status;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
             'line_id', l.id, 'key', l.document_key, 'description', l.raw_product_name, 'reason', l.open_reason)
             order by l.sort_order, l.created_at), '[]'::jsonb)
      into v_open
      from purchase_receipt_lines l
     where l.receipt_id = v_receipt.id and l.open_reason is not null;
    -- Una riga del documento rimasta aperta, o una lettura che può aver perso righe
    -- (`incomplete`), non lasciano il ricevimento «completato».
    if v_status = 'completed' and (jsonb_array_length(v_open) > 0 or v_incomplete) then
      update purchase_receipts set status = 'partial', completed_at = null, updated_at = now() where id = v_receipt.id;
      v_status := 'partial';
    end if;
  end if;

  v_result := jsonb_build_object(
    'mode', v_mode, 'receipt_id', v_receipt.id, 'status', v_status,
    'created', v_created, 'reused', v_reused, 'linked', v_linked,
    'posted', v_posted, 'open', v_open, 'replayed', false, 'document_id', v_document, 'draft', v_draft);
  perform public.command_store(v_org, p_request_key, 'receipts.delivery_note', v_hash, v_result);
  return v_result;
end;
$$;
revoke all on function public.receive_delivery_note(jsonb, uuid) from public, anon;
grant execute on function public.receive_delivery_note(jsonb, uuid) to authenticated;
comment on function public.receive_delivery_note(jsonb, uuid) is
  'v2 (100): come la 094, più pratica senza fornitore (identità = documento archiviato), lotti con somma = ricevuto (P0293), parte fuori ordine, confezione ricordata, stato visto per riga (P0290).';

-- ── 6) Fornitore della pratica ────────────────────────────────────────────────
create or replace function public.set_receipt_supplier(p_receipt_id uuid, p_supplier_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org     uuid := public.current_organization_id();
  v_receipt purchase_receipts%rowtype;
  v_name    text;
  v_twin    uuid;
begin
  perform public.assert_org_writer('set_receipt_supplier');
  select * into v_receipt from purchase_receipts where id = p_receipt_id and organization_id = v_org for update;
  if not found then
    raise exception 'Ricevimento non trovato.' using errcode = 'P0044';
  end if;
  select name into v_name from suppliers where id = p_supplier_id and organization_id = v_org and is_active;
  if v_name is null then
    raise exception 'Fornitore non trovato in questa organizzazione.' using errcode = 'P0044';
  end if;
  if v_receipt.supplier_id = p_supplier_id then
    return jsonb_build_object('receipt_id', v_receipt.id, 'supplier_id', p_supplier_id, 'supplier_name', v_name, 'changed', false);
  end if;
  if v_receipt.supplier_id is not null then
    select name into v_name from suppliers where id = v_receipt.supplier_id;
    raise exception 'Nel frattempo la pratica è stata collegata al fornitore «%».', v_name
      using errcode = 'P0290', detail = 'supplier';
  end if;
  if v_receipt.status not in ('draft', 'expected', 'partial') then
    raise exception 'Il ricevimento è già chiuso: il fornitore non cambia da qui.' using errcode = 'P0040';
  end if;
  if exists (select 1 from purchase_receipt_lines where receipt_id = v_receipt.id and qty_posted > 0) then
    raise exception 'Il ricevimento ha già merce caricata: il fornitore non cambia da qui.' using errcode = 'P0290', detail = 'posted';
  end if;
  -- Lo stesso DDT (fornitore, numero, data) già su un altro ricevimento: non nasce un doppione.
  if v_receipt.ddt_number is not null and v_receipt.ddt_date is not null then
    select r.id into v_twin from purchase_receipts r
     where r.organization_id = v_org and r.id <> v_receipt.id and r.supplier_id = p_supplier_id and r.status <> 'cancelled'
       and lower(btrim(r.ddt_number)) = lower(btrim(v_receipt.ddt_number)) and r.ddt_date = v_receipt.ddt_date
     limit 1;
    if v_twin is not null then
      raise exception 'Per questo fornitore il DDT n. % del % è già su un altro ricevimento.', v_receipt.ddt_number, to_char(v_receipt.ddt_date, 'DD/MM/YYYY')
        using errcode = 'P0290', detail = 'receipt';
    end if;
  end if;
  update purchase_receipts set supplier_id = p_supplier_id, updated_at = now() where id = v_receipt.id;
  if v_receipt.source_document_id is not null then
    update commercial_documents set supplier_id = p_supplier_id
     where id = v_receipt.source_document_id and organization_id = v_org and supplier_id is null;
  end if;
  return jsonb_build_object('receipt_id', v_receipt.id, 'supplier_id', p_supplier_id, 'supplier_name', v_name, 'changed', true);
end;
$$;
revoke all on function public.set_receipt_supplier(uuid, uuid) from public, anon;
grant execute on function public.set_receipt_supplier(uuid, uuid) to authenticated;
comment on function public.set_receipt_supplier(uuid, uuid) is
  'Collega la pratica di un DDT a un fornitore esistente, sotto lock; chi arriva secondo con un altro fornitore riceve P0290 (100).';

-- Dall'app (sessione della persona): crea il fornitore, o riusa quello con lo stesso nome, e lo collega alla pratica.
-- SECURITY INVOKER: l'insert passa da grant, RLS e trigger come l'insert diretto di «Nuovo fornitore».
create or replace function public.add_practice_supplier(
  p_receipt_id uuid, p_name text, p_email text, p_phone text, p_notes text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_org     uuid := public.current_organization_id();
  v_current uuid;
  v_found   uuid;
  v_created boolean := false;
  v_linked  jsonb;
begin
  perform public.assert_org_writer('add_practice_supplier');
  if nullif(btrim(coalesce(p_name, '')), '') is null then
    raise exception 'Il nome del fornitore è obbligatorio.' using errcode = 'P0001';
  end if;
  -- La pratica si blocca: due persone che aggiungono lo stesso fornitore si mettono in fila qui.
  select supplier_id into v_current from purchase_receipts
   where id = p_receipt_id and organization_id = v_org for update;
  if not found then
    raise exception 'Ricevimento non trovato.' using errcode = 'P0044';
  end if;
  if v_current is not null then
    return jsonb_build_object('supplier_id', v_current, 'created', false, 'already_linked', true);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('supplier_name:' || v_org::text || ':' || lower(btrim(p_name)), 0));
  select id into v_found from suppliers
   where organization_id = v_org and is_active and lower(btrim(name)) = lower(btrim(p_name))
   order by created_at limit 1;
  if v_found is null then
    insert into suppliers (organization_id, name, email, phone, notes)
    values (v_org, btrim(p_name), lower(btrim(p_email)), nullif(btrim(coalesce(p_phone, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''))
    returning id into v_found;
    v_created := true;
  end if;
  v_linked := public.set_receipt_supplier(p_receipt_id, v_found);
  return jsonb_build_object('supplier_id', v_found, 'created', v_created, 'already_linked', false);
end;
$$;
revoke all on function public.add_practice_supplier(uuid, text, text, text, text) from public, anon;
grant execute on function public.add_practice_supplier(uuid, text, text, text, text) to authenticated;
comment on function public.add_practice_supplier(uuid, text, text, text, text) is
  'Dall''app: crea (o riusa per nome) il fornitore e lo collega alla pratica del DDT, in fila sulla pratica (100). Dal canale P0260.';

notify pgrst, 'reload schema';
