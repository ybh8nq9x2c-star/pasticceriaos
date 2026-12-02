-- =============================================================================
-- 085_sales_orders_roles_plan_guards.sql — ANALISI_CLAUDE D1 e D8
--
-- Guardia da avere PRIMA del primo viewer o baker invitato (oggi in produzione
-- tutti i membri sono owner: nessuna esposizione attuale).
--
-- 1. RUOLO negli 8 writer di vendite e ordini che non lo controllavano:
--    ingest_sale, reverse_sale, relink_sale_lines (050), set_order_status,
--    create_purchase_order (048), mark_order_sent (047),
--    place_marketplace_order (051), connect_supplier_by_key_hash (057).
--    Ogni corpo è la versione IN VIGORE copiata dalla catena con UNA riga in più
--    dopo `begin`: perform public.assert_org_writer(...) (080: P0001 non
--    autenticato, P0043 senza organizzazione, P0050 viewer).
-- 2. TENANT DELLA RICETTA in ingest_sale e relink_sale_lines: una ricetta di
--    un'altra organizzazione è rifiutata (P0045) prima di ogni scrittura. Prima
--    passava e scriveva un movimento del banco con organization_id proprio e
--    recipe_id altrui.
-- 3. SCRITTURE DIRETTE (PostgREST) su purchase_orders, order_line_items, sales e
--    sale_lines: la RLS lì controlla solo l'organizzazione, quindi il ruolo
--    nelle RPC era aggirabile con una PATCH. Un trigger rifiuta al solo viewer
--    le scritture dirette (P0050). Owner e baker passano: l'app (patchOrder,
--    righe d'ordine) non cambia. Decisione dell'utente del 02/12/2026.
-- 4. PIANO DI PRODUZIONE, scritture dirette del client sulla testata:
--    a) DELETE negato se almeno una riga ha infornate già registrate (P0051).
--       Perché la 080 non bastava: la sua guardia sulle righe scatta solo per le
--       scritture dirette del client, ma le cancellazioni a cascata della FK
--       girano con l'identità del proprietario della tabella (current_user =
--       postgres), quindi `is_direct_client_write()` è falso e la riga con
--       infornate veniva cancellata insieme al piano, lasciando i movimenti.
--    b) UPDATE verso status = 'completed' negato (P0051): il completamento passa
--       solo dalla RPC complete_production_plan / quick_produce, che registrano i
--       consumi. `cancelled` resta scrivibile dal client: l'annullamento dell'app
--       (cancelPlan) è un UPDATE diretto. Decisione dell'utente del 02/12/2026;
--       residuo dichiarato nel report.
-- Nessun tocco a viste, grant, policy RLS; nessun backfill.
-- =============================================================================

-- ── 3. viewer escluso dalle scritture dirette su ordini e vendite ────────────
create or replace function public.fn_viewer_direct_write_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_direct_client_write()
     and coalesce(public.current_org_role()::text, 'viewer') = 'viewer' then
    raise exception 'Non hai i permessi per questa operazione (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.fn_viewer_direct_write_guard() from public, anon, authenticated;

drop trigger if exists trg_purchase_orders_viewer_guard on purchase_orders;
create trigger trg_purchase_orders_viewer_guard
  before insert or update or delete on purchase_orders
  for each row execute function public.fn_viewer_direct_write_guard();
drop trigger if exists trg_order_line_items_viewer_guard on order_line_items;
create trigger trg_order_line_items_viewer_guard
  before insert or update or delete on order_line_items
  for each row execute function public.fn_viewer_direct_write_guard();
drop trigger if exists trg_sales_viewer_guard on sales;
create trigger trg_sales_viewer_guard
  before insert or update or delete on sales
  for each row execute function public.fn_viewer_direct_write_guard();
drop trigger if exists trg_sale_lines_viewer_guard on sale_lines;
create trigger trg_sale_lines_viewer_guard
  before insert or update or delete on sale_lines
  for each row execute function public.fn_viewer_direct_write_guard();

-- ── 4. testata del piano: DELETE con infornate e chiusura da UPDATE ──────────
create or replace function public.fn_plan_header_client_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Solo scritture dirette del client: le RPC (definer) e la cascata
  -- dall'organizzazione non passano di qui.
  if not public.is_direct_client_write() then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if exists (
      select 1 from production_plan_items i
      where i.production_plan_id = old.id and i.posted_batch_count > 0
    ) then
      raise exception 'Questo piano ha infornate già registrate a magazzino: non si elimina. Annullalo, i movimenti restano.'
        using errcode = 'P0051';
    end if;
    return old;
  end if;
  if new.status = 'completed' and old.status is distinct from 'completed' then
    raise exception 'Il piano si completa solo con «Segna come completato»: il completamento registra anche i consumi a magazzino.'
      using errcode = 'P0051';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_plan_header_client_guard() from public, anon, authenticated;

drop trigger if exists trg_plan_header_client_guard on production_plans;
create trigger trg_plan_header_client_guard
  before update or delete on production_plans
  for each row execute function public.fn_plan_header_client_guard();

-- ── 1./2. writer con il controllo di ruolo (e il tenant della ricetta) ───────

-- ── ingest_sale: versione in vigore da 050_finished_goods_domain.sql, invariata salvo le righe marcate «085» ──
create or replace function public.ingest_sale(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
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
    organization_id, external_sale_id, source, sold_at, status,
    total_amount, customer_id, notes, created_by
  )
  values (
    v_org,
    p_payload->>'external_sale_id',
    p_payload->>'source',
    (p_payload->>'sold_at')::timestamptz,
    coalesce((p_payload->>'status')::sale_status, 'processed'),
    nullif(p_payload->>'total_amount', '')::numeric,
    nullif(p_payload->>'customer_id', '')::uuid,
    nullif(p_payload->>'notes', ''),
    v_user
  )
  on conflict (organization_id, source, external_sale_id) do nothing
  returning id into v_sale;

  if v_sale is null then
    select id into v_sale from sales
    where organization_id = v_org
      and source = p_payload->>'source'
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

-- ── reverse_sale: versione in vigore da 050_finished_goods_domain.sql, invariata salvo le righe marcate «085» ──
create or replace function public.reverse_sale(p_sale_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org    uuid;
  v_status sale_status;
  v_user   uuid := auth.uid();
begin
  perform public.assert_org_writer('reverse_sale');  -- 085 (D1): viewer = sola lettura
  if v_user is null then
    raise exception 'reverse_sale: utente non autenticato' using errcode = 'P0001';
  end if;

  select organization_id, status into v_org, v_status
  from sales where id = p_sale_id for update;

  if v_org is null then
    raise exception 'reverse_sale: vendita non trovata' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'reverse_sale: vendita di un''altra organizzazione' using errcode = 'P0043';
  end if;
  if v_status in ('reversed', 'void') then
    raise exception 'reverse_sale: vendita già stornata' using errcode = 'P0040';
  end if;

  -- Prodotti finiti: movimenti inversi (vendite post-050).
  insert into finished_goods_movements (
    organization_id, recipe_id, movement_type, quantity_delta,
    reference_type, reference_id, performed_by
  )
  select m.organization_id, m.recipe_id, 'sale_reversal', -m.quantity_delta,
         'sale_line', m.reference_id, v_user
  from finished_goods_movements m
  join sale_lines sl on sl.id = m.reference_id
  where sl.sale_id = p_sale_id
    and m.reference_type = 'sale_line'
    and m.movement_type = 'sale_deduction';

  -- LEGACY (vendite pre-050 che avevano scaricato ingredienti): ripristina anche
  -- quelli. Append-only, storicamente corretto per entrambe le ere.
  insert into inventory_movements (
    organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
    reference_type, reference_id, performed_by
  )
  select m.organization_id, m.ingredient_product_id, 'sale_reversal',
         -m.quantity_delta, m.unit, 'sale_line', m.reference_id, v_user
  from inventory_movements m
  join sale_lines sl on sl.id = m.reference_id
  where sl.sale_id = p_sale_id
    and m.reference_type = 'sale_line'
    and m.movement_type = 'sale_deduction';

  update sales set status = 'reversed', updated_at = now() where id = p_sale_id;
  return p_sale_id;
end;
$$;

-- ── relink_sale_lines: versione in vigore da 050_finished_goods_domain.sql, invariata salvo le righe marcate «085» ──
create or replace function public.relink_sale_lines(p_sale_id uuid, p_lines jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org    uuid := current_organization_id();
  v_user   uuid := auth.uid();
  v_status sale_status;
  v_line   jsonb;
  v_id     uuid;
  v_count  integer := 0;
begin
  perform public.assert_org_writer('relink_sale_lines');  -- 085 (D1): viewer = sola lettura
  if v_user is null then
    raise exception 'relink_sale_lines: utente non autenticato' using errcode = 'P0001';
  end if;

  select status into v_status from sales
  where id = p_sale_id and organization_id = v_org
  for update;

  if v_status is null then
    raise exception 'relink_sale_lines: vendita non trovata' using errcode = 'P0044';
  end if;
  if v_status in ('reversed', 'void') then
    raise exception 'relink_sale_lines: vendita stornata, non ricollegabile' using errcode = 'P0040';
  end if;
  -- 085 (D1): ogni ricetta collegata deve essere di QUESTA organizzazione (prima di ogni scrittura).
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) l
    where not exists (select 1 from recipes r where r.id = (l->>'recipe_id')::uuid and r.organization_id = v_org)
  ) then
    raise exception 'Ricetta non trovata in questa organizzazione.' using errcode = 'P0045';
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))
  loop
    -- Guard: solo righe ANCORA scollegate (idempotente su replay ripetuti).
    update sale_lines
    set recipe_id = (v_line->>'recipe_id')::uuid,
        quantity  = (v_line->>'quantity')::numeric,
        status    = 'deducted',
        exception = null
    where id = (v_line->>'sale_line_id')::uuid
      and sale_id = p_sale_id
      and organization_id = v_org
      and recipe_id is null
      and status in ('unlinked', 'no_bom', 'unit_mismatch')
    returning id into v_id;

    if v_id is not null then
      insert into finished_goods_movements (
        organization_id, recipe_id, movement_type, quantity_delta,
        reference_type, reference_id, performed_by
      )
      values (
        v_org, (v_line->>'recipe_id')::uuid, 'sale_deduction',
        -((v_line->>'quantity')::numeric), 'sale_line', v_id, v_user
      );
      v_count := v_count + 1;
      v_id := null;
    end if;
  end loop;

  -- Stato vendita ricalcolato dagli stati riga correnti.
  update sales set
    status = case
      when not exists (select 1 from sale_lines where sale_id = p_sale_id and status <> 'deducted') then 'processed'::sale_status
      when exists (select 1 from sale_lines where sale_id = p_sale_id and status = 'deducted') then 'partially_linked'::sale_status
      else 'unlinked'::sale_status
    end,
    updated_at = now()
  where id = p_sale_id;

  return v_count;
end;
$$;

-- ── set_order_status: versione in vigore da 048_orders_atomic_writes.sql, invariata salvo le righe marcate «085» ──
create or replace function public.set_order_status(
  p_order_id  uuid,
  p_to_status order_status,
  p_note      text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid;
  v_status order_status;
begin
  perform public.assert_org_writer('set_order_status');  -- 085 (D1): viewer = sola lettura
  if v_user is null then
    raise exception 'set_order_status: utente non autenticato' using errcode = 'P0001';
  end if;
  -- SOLO transizioni senza effetti di magazzino. 'sent' ha mark_order_sent;
  -- 'received' passa esclusivamente dal goods receipt engine. 'draft' non è un target.
  if p_to_status not in ('confirmed', 'cancelled') then
    raise exception 'set_order_status: stato % non gestito qui (usa il path dedicato)', p_to_status using errcode = 'P0042';
  end if;

  select organization_id, status into v_org, v_status
  from purchase_orders where id = p_order_id
  for update;

  if v_org is null then
    raise exception 'set_order_status: ordine non trovato' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'set_order_status: ordine di un''altra organizzazione' using errcode = 'P0043';
  end if;

  update purchase_orders set status = p_to_status, updated_at = now() where id = p_order_id;

  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, v_status, p_to_status, v_user, p_note);
end;
$$;

-- ── mark_order_sent: versione in vigore da 047_orders_honest_sent.sql, invariata salvo le righe marcate «085» ──
create or replace function public.mark_order_sent(
  p_order_id uuid,
  p_outcome  text,
  p_note     text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org    uuid;
  v_status order_status;
  v_user   uuid := auth.uid();
begin
  perform public.assert_org_writer('mark_order_sent');  -- 085 (D1): viewer = sola lettura
  if v_user is null then
    raise exception 'mark_order_sent: utente non autenticato' using errcode = 'P0001';
  end if;
  if p_outcome not in ('delivered', 'manual', 'failed') then
    raise exception 'mark_order_sent: esito invio non valido (%)', p_outcome using errcode = 'P0042';
  end if;

  -- Row-lock dell'ordine: serializza i doppi submit (no doppio invio/history).
  select organization_id, status into v_org, v_status
  from purchase_orders where id = p_order_id
  for update;

  if v_org is null then
    raise exception 'mark_order_sent: ordine non trovato' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'mark_order_sent: ordine di un''altra organizzazione' using errcode = 'P0043';
  end if;
  if v_status <> 'draft' then
    raise exception 'mark_order_sent: transizione non consentita % -> sent', v_status using errcode = 'P0040';
  end if;

  update purchase_orders
  set status           = 'sent',
      sent_at          = now(),
      dispatch_outcome = p_outcome,
      updated_at       = now()
  where id = p_order_id;

  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, v_status, 'sent', v_user, p_note);
end;
$$;

-- ── create_purchase_order: versione in vigore da 048_orders_atomic_writes.sql, invariata salvo le righe marcate «085» ──
create or replace function public.create_purchase_order(
  p_organization_id uuid,
  p_supplier_id     uuid,
  p_order_date      date,
  p_expected_date   date,
  p_notes           text,
  p_lines           jsonb,
  p_history_note    text default 'Ordine creato'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_order_id uuid;
  v_count    int;
begin
  perform public.assert_org_writer('create_purchase_order');  -- 085 (D1): viewer = sola lettura
  if v_user is null then
    raise exception 'create_purchase_order: utente non autenticato' using errcode = 'P0001';
  end if;
  if p_organization_id is distinct from current_organization_id() then
    raise exception 'create_purchase_order: organizzazione non corrispondente' using errcode = 'P0043';
  end if;

  select count(*) into v_count from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb));
  if v_count = 0 then
    raise exception 'create_purchase_order: nessuna riga ordine' using errcode = 'P0042';
  end if;

  insert into purchase_orders (
    organization_id, supplier_id, status, order_date, expected_date, notes, created_by
  ) values (
    p_organization_id, p_supplier_id, 'draft', p_order_date, p_expected_date, p_notes, v_user
  )
  returning id into v_order_id;

  insert into order_line_items (
    purchase_order_id, ingredient_product_id, quantity_ordered, unit, unit_price_snapshot
  )
  select
    v_order_id,
    (x ->> 'ingredient_product_id')::uuid,
    (x ->> 'quantity_ordered')::numeric,
    (x ->> 'unit')::unit_of_measure,
    nullif(x ->> 'unit_price_snapshot', '')::numeric
  from jsonb_array_elements(p_lines) as x;

  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (v_order_id, null, 'draft', v_user, p_history_note);

  return v_order_id;
end;
$$;

-- ── place_marketplace_order: versione in vigore da 051_marketplace_place_order_atomic.sql, invariata salvo le righe marcate «085» ──
create or replace function public.place_marketplace_order(
  p_connection_id   uuid,
  p_lines           jsonb,
  p_notes           text default null,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_org      uuid := public.current_organization_id();
  v_conn     supplier_customer_connections%rowtype;
  v_existing record;
  v_order_id uuid;
  v_expected int;
  v_inserted int;
begin
  perform public.assert_org_writer('place_marketplace_order');  -- 085 (D1): viewer = sola lettura
  if v_org is null then
    raise exception 'place_marketplace_order: nessuna organizzazione per l''utente corrente' using errcode = 'P0001';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'place_marketplace_order: righe mancanti' using errcode = 'P0306';
  end if;
  v_expected := jsonb_array_length(p_lines);

  -- ── Idempotenza end-to-end (P0-2) ──────────────────────────────────────────
  -- Stessa key = stesso ordine logico: un retry benigno è un SUCCESSO.
  if p_idempotency_key is not null and p_idempotency_key <> '' then
    select id, status, connection_id into v_existing
    from marketplace_orders
    where customer_org_id = v_org and idempotency_key = p_idempotency_key;

    if v_existing.id is not null then
      if v_existing.status <> 'draft' then
        return v_existing.id;  -- già piazzato: retry = successo, nessun duplicato.
      end if;
      -- Draft fantasma lasciato dal vecchio path non atomico: riparalo qui
      -- (righe reinserite da questo payload + submit) invece di restituire
      -- per sempre un ordine rotto. Solo se la connessione coincide: mai
      -- righe di un fornitore su un ordine intestato a un altro. RLS
      -- mol_write consente al cliente di riscrivere le righe finché è draft.
      if v_existing.connection_id <> p_connection_id then
        raise exception 'place_marketplace_order: idempotency key già usata per un altro fornitore' using errcode = 'P0304';
      end if;
      v_order_id := v_existing.id;
      delete from marketplace_order_lines where order_id = v_order_id;
    end if;
  end if;

  -- ── Connessione attiva del chiamante ──────────────────────────────────────
  select * into v_conn
  from supplier_customer_connections
  where id = p_connection_id and customer_org_id = v_org and status = 'active';
  if v_conn.id is null then
    raise exception 'place_marketplace_order: connessione fornitore non valida o revocata' using errcode = 'P0304';
  end if;

  -- ── Header (solo se non stiamo riparando un draft esistente) ───────────────
  if v_order_id is null then
    begin
      insert into marketplace_orders (
        customer_org_id, supplier_org_id, connection_id, status, notes,
        idempotency_key, created_by
      )
      values (
        v_org, v_conn.supplier_org_id, v_conn.id, 'draft', nullif(trim(coalesce(p_notes, '')), ''),
        nullif(trim(coalesce(p_idempotency_key, '')), ''), auth.uid()
      )
      returning id into v_order_id;
    exception when unique_violation then
      -- Gara persa sull'indice (customer_org_id, idempotency_key): l'altro
      -- commit è atomico, quindi l'ordine esistente è completo e piazzato.
      select id into v_order_id
      from marketplace_orders
      where customer_org_id = v_org and idempotency_key = p_idempotency_key;
      if v_order_id is null then raise; end if;
      return v_order_id;
    end;
  end if;

  -- ── Righe: snapshot dal catalogo del fornitore collegato (P0-1) ────────────
  -- Il join valida ogni riga: prodotto esistente, attivo e DEL fornitore della
  -- connessione. Se anche una sola riga è invalida, il conteggio non torna e
  -- l'intera transazione (header compreso) viene annullata.
  insert into marketplace_order_lines (
    order_id, catalog_item_id, name_snapshot, sku_snapshot, unit, quantity,
    unit_price_snapshot, sort_order
  )
  select
    v_order_id, i.id, i.name, i.sku, i.unit,
    (l.value ->> 'quantity')::numeric, i.unit_price, l.ordinality - 1
  from jsonb_array_elements(p_lines) with ordinality as l(value, ordinality)
  join supplier_catalog_items i
    on i.id = (l.value ->> 'catalog_item_id')::uuid
   and i.supplier_org_id = v_conn.supplier_org_id
   and i.is_active;

  get diagnostics v_inserted = row_count;
  if v_inserted <> v_expected then
    raise exception 'place_marketplace_order: % righe su % non valide per questo fornitore', v_expected - v_inserted, v_expected
      using errcode = 'P0305';
  end if;

  -- ── Submit nella STESSA transazione ────────────────────────────────────────
  -- Il trigger guard rivalida transizione+parte e stampa submitted_at; il
  -- trigger history scrive draft e draft->submitted. Se fallisce, rollback
  -- totale: nessun draft superstite, key non consumata.
  update marketplace_orders set status = 'submitted' where id = v_order_id;

  return v_order_id;
end;
$$;

-- ── connect_supplier_by_key_hash: versione in vigore da 057_connect_bridges_anagrafica.sql, invariata salvo le righe marcate «085» ──
create or replace function public.connect_supplier_by_key_hash(p_key_hash text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer_org uuid;
  v_supplier_org uuid;
  v_key_id       uuid;
  v_conn_id      uuid;
begin
  perform public.assert_org_writer('connect_supplier_by_key_hash');  -- 085 (D1): viewer = sola lettura
  if public.current_account_type() is distinct from 'customer' then
    raise exception 'solo un account cliente può collegare un fornitore' using errcode = 'P0300';
  end if;

  v_customer_org := public.current_organization_id();
  if v_customer_org is null then
    raise exception 'organizzazione non trovata' using errcode = 'P0301';
  end if;

  select k.id, k.supplier_org_id into v_key_id, v_supplier_org
  from supplier_connection_keys k
  where k.key_hash = p_key_hash and k.is_active = true
  limit 1;

  if v_key_id is null then
    raise exception 'chiave fornitore non valida o revocata' using errcode = 'P0302';
  end if;
  if v_supplier_org = v_customer_org then
    raise exception 'non puoi collegarti alla tua stessa organizzazione' using errcode = 'P0303';
  end if;

  -- upsert: reconnecting after a revoke reactivates the same canonical row.
  insert into supplier_customer_connections
    (supplier_org_id, customer_org_id, connection_key_id, status, created_by)
  values (v_supplier_org, v_customer_org, v_key_id, 'active', auth.uid())
  on conflict (supplier_org_id, customer_org_id)
  do update set status = 'active',
               connection_key_id = excluded.connection_key_id,
               revoked_at = null,
               revoked_by = null
  returning id into v_conn_id;

  -- Bridge anagrafica: il fornitore collegato diventa subito first-class in
  -- suppliers (canale BakeryOS interno leggibile e ordinabile senza aspettare una
  -- consegna). Idempotente sull'indice parziale uq_suppliers_org_supplier_org.
  insert into suppliers (organization_id, supplier_org_id, name, email, notes)
  select v_customer_org, v_supplier_org,
         coalesce(o.name, 'Fornitore marketplace'),
         coalesce(o.email, 'ordini+' || coalesce(o.slug, 'fornitore') || '@marketplace.local'),
         'Collegato via BakeryOS.'
  from organizations o
  where o.id = v_supplier_org
  on conflict (organization_id, supplier_org_id) where supplier_org_id is not null
  do nothing;

  -- audit on both sides for traceability.
  insert into audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values
    (v_customer_org, auth.uid(), 'connection.created', 'connection', v_conn_id,
       jsonb_build_object('supplier_org_id', v_supplier_org, 'key_id', v_key_id)),
    (v_supplier_org, auth.uid(), 'connection.received', 'connection', v_conn_id,
       jsonb_build_object('customer_org_id', v_customer_org, 'key_id', v_key_id));

  return v_conn_id;
end;
$$;

-- =============================================================================
-- Rollback (manuale): riapplicare le 8 funzioni dalle migration d'origine
--   (050, 048, 047, 051, 057); drop dei trigger trg_*_viewer_guard e
--   trg_plan_header_client_guard; drop function fn_viewer_direct_write_guard(),
--   fn_plan_header_client_guard(). Nessun dato da ripristinare.
-- =============================================================================
