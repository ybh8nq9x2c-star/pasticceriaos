-- =============================================================================
-- 068_receipt_status_per_order_line.sql  (ADR 006 — approvato il 2026-11-27)
-- Stato del ricevimento calcolato PER RIGA D'ORDINE quando più righe di lotto
-- evadono la stessa riga d'ordine (stesso order_line_item_id, V2 / UX-13).
--
-- Problema (061): line_status si ricalcolava solo sulle righe con delta > 0 e lo
-- stato del ricevimento riga per riga. Con due conferme separate sulla stessa
-- riga d'ordine e lotti diversi (4 su 10, poi 6 su un altro lotto) la riga
-- principale restava 'partial' (nessun nuovo delta) e il ricevimento «Parziale»
-- anche con la riga d'ordine completa e l'ordine 'received'.
--
-- Ridefinisce SOLO complete_purchase_receipt: firma, transazione, ordine dei
-- lock, tenant guard (059: P0043/P0045), unità (054: P0212), eccedenza (061:
-- P0046, ADR 002), avanzamento ordine e idempotenza qty_posted sono il corpo
-- della 061 copiato senza modifiche. Unico cambio (marcato «068»), a fine
-- completamento:
--   * righe con order_line_item_id: per ogni gruppo, ricevuto del gruppo ≥
--     atteso del gruppo (somme nell'unità della riga d'ordine) ⇒ 'received' per
--     tutte le righe del gruppo senza discrepanza;
--   * stato del ricevimento: un gruppo incompleto ⇒ 'partial'; le righe senza
--     ordine (e i gruppi con unità non convertibili) restano riga per riga.
-- Nessun grant nuovo, nessun cambio di schema.
-- =============================================================================

create or replace function public.complete_purchase_receipt(p_receipt_id uuid)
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
    if v_order is not null then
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
           sum(l.qty_received * unit_conversion_factor(l.unit, oli.unit)) as rec,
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
    and l.line_status not in ('discrepancy', 'received');

  with grp as (
    select l.order_line_item_id as oli_id,
           sum(l.qty_received * unit_conversion_factor(l.unit, oli.unit)) as rec,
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
            and coalesce(l.qty_expected, 0) > 0 and l.qty_received < l.qty_expected),
    bool_or(g.oli_id is not null and g.rec < g.expected - c_eps)
    into v_has_discrepancy, v_has_partial, v_has_pending, v_group_open
  from purchase_receipt_lines l
  left join grp g on g.oli_id = l.order_line_item_id
  where l.receipt_id = p_receipt_id;

  v_new_status := case
    when coalesce(v_has_discrepancy, false) then 'discrepancy'::receipt_status
    when coalesce(v_has_partial, false) or coalesce(v_has_pending, false)
         or coalesce(v_group_open, false) then 'partial'::receipt_status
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

revoke all on function public.complete_purchase_receipt(uuid) from public, anon;
grant execute on function public.complete_purchase_receipt(uuid) to authenticated;

comment on function public.complete_purchase_receipt(uuid) is
  'v4 (068, ADR 006): stato per riga d''ordine (righe di lotto con lo stesso order_line_item_id sommate; gruppo completo ⇒ received). Resto invariato dalla v3 (061): righe d''ordine bloccate, residuo sotto lock, eccedenza rifiutata (P0046, ADR 002), avanzamento SOLO della riga target e PRIMA del movimento; tenant guard (059); unità prodotto (054). Idempotente per riga via qty_posted.';
