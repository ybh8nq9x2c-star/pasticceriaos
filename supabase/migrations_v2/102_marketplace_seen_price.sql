-- =============================================================================
-- 102_marketplace_seen_price.sql — Il prezzo che la pasticceria ha visto.
--
-- Problema: place_marketplace_order fotografa il prezzo dal catalogo al momento
-- dell'invio (trigger 064). Se il fornitore cambia il prezzo mentre il carrello
-- è aperto, l'ordine nasce al prezzo nuovo e il cliente ha visto il totale vecchio.
--
-- Regola: ogni riga di p_lines può portare `expected_unit_price` (numero o null
-- = «prezzo non indicato»), il prezzo mostrato nel carrello. Dopo l'inserimento
-- delle righe (snapshot già scritto dal trigger 064, quindi il valore che
-- l'ordine conserva davvero) si confronta: se anche una riga differisce, P0307
-- e rollback completo (nessun ordine, chiave d'idempotenza non consumata).
-- Il messaggio elenca «nome: visto → attuale» per l'app.
--
-- Compatibilità: una riga SENZA la chiave non è controllata (app precedente,
-- canale). Firma, permessi e resto del corpo identici alla 085.
-- Ripristino: 102_marketplace_seen_price_down.sql (corpo 085), sicuro con
-- l'app nuova: la chiave viene ignorata e si torna al comportamento di prima.
-- =============================================================================

-- ── place_marketplace_order: versione in vigore da 085, invariata salvo le righe marcate «102» ──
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
  v_changed  jsonb;  -- 102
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

  -- ── 102: il prezzo visto nel carrello è quello che l'ordine conserva ─────────
  -- Confronto sullo snapshot già scritto (trigger 064): nessuna finestra fra
  -- controllo e inserimento. Solo le righe che portano la chiave.
  select jsonb_agg(jsonb_build_object(
           'name', ml.name_snapshot,
           'unit', ml.unit,
           'seen', l.value -> 'expected_unit_price',
           'current', to_jsonb(ml.unit_price_snapshot))
         order by ml.sort_order)
    into v_changed
  from jsonb_array_elements(p_lines) with ordinality as l(value, ordinality)
  join marketplace_order_lines ml
    on ml.order_id = v_order_id and ml.sort_order = l.ordinality - 1
  where l.value ? 'expected_unit_price'
    and (case when jsonb_typeof(l.value -> 'expected_unit_price') = 'number'
              then (l.value ->> 'expected_unit_price')::numeric end)
        is distinct from ml.unit_price_snapshot;
  if v_changed is not null then
    raise exception 'place_marketplace_order: il fornitore ha cambiato % prezzi', jsonb_array_length(v_changed)
      using errcode = 'P0307', detail = v_changed::text;
  end if;

  -- ── Submit nella STESSA transazione ────────────────────────────────────────
  -- Il trigger guard rivalida transizione+parte e stampa submitted_at; il
  -- trigger history scrive draft e draft->submitted. Se fallisce, rollback
  -- totale: nessun draft superstite, key non consumata.
  update marketplace_orders set status = 'submitted' where id = v_order_id;

  return v_order_id;
end;
$$;
