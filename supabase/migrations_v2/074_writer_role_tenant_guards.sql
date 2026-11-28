-- =============================================================================
-- 074_writer_role_tenant_guards.sql — Chiusura P0, P1 (PRE_PUSH_REVIEW.md, rilievi 1, 2 e 6)
--
-- 1. Ruolo DENTRO i writer SECURITY DEFINER definiti o ridefiniti sul branch
--    che non lo controllavano (viewer = sola lettura, P0050):
--      complete_purchase_receipt (068), complete_production_plan (063),
--      save_production_plan (063 e 067), create_customer_order (063 e 067),
--      begin_order_dispatch (063), record_order_dispatch (063),
--      receive_marketplace_order (069), discard_work_draft (073).
--    Ogni corpo è la versione IN VIGORE copiata dalla catena, con UNA riga in
--    più subito dopo `begin`: perform public.assert_org_writer(...). Nessun'altra
--    modifica, salvo il controllo di tenant della ricetta nel completamento (2).
-- 2. Produzione: la ricetta di una riga di piano deve essere dell'organizzazione
--    del piano (trigger, P0044) e il completamento lo riverifica prima del motore.
-- 3. Ricevimenti: le policy RLS ammettevano UPDATE diretti (PostgREST) di stato e
--    quantità già contabilizzata a qualunque membro, viewer compreso. Un
--    `qty_posted` riportato a 0 faceva ricaricare il magazzino al complete
--    successivo. Guardia sulle scritture dirette del client: viewer escluso,
--    colonne interne immutabili, stato solo verso «annullato» da bozza/atteso,
--    nessuna modifica a ricevimenti chiusi. Le modifiche legittime della bozza
--    (quantità ricevuta, lotto, scadenza, motivo, prodotto, atteso, DDT, note,
--    ultima riga V7) restano ammesse. Le RPC (current_user ≠ authenticated) non
--    passano dalla guardia.
-- Writer pre-branch senza ruolo (047/048/050: ordini e vendite) restano fuori:
-- segnalati nel report come aperti.
-- Errori: P0050 viewer · P0044 oggetto/relazione di un'altra organizzazione ·
-- P0051 colonna interna o transizione non ammessa da scrittura diretta.
-- =============================================================================

-- ── helper ───────────────────────────────────────────────────────────────────
-- Non autenticato o senza organizzazione: ritorna, e il writer solleva il suo
-- errore originale (P0001 / P0043). Ruolo assente o viewer: P0050.
create or replace function public.assert_org_writer(p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.current_organization_id() is null then
    return;
  end if;
  if coalesce(public.current_org_role()::text, 'viewer') = 'viewer' then
    raise exception 'Non hai i permessi per questa operazione (ruolo in sola lettura).'
      using errcode = 'P0050', detail = p_action;
  end if;
end;
$$;
revoke all on function public.assert_org_writer(text) from public, anon;
grant execute on function public.assert_org_writer(text) to authenticated;

-- ── 2. legame piano–ricetta nello stesso tenant ──────────────────────────────
create or replace function public.fn_plan_item_recipe_tenant_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (
    select 1
    from production_plans p
    join recipes r on r.id = new.recipe_id and r.organization_id = p.organization_id
    where p.id = new.production_plan_id
  ) then
    raise exception 'La ricetta non appartiene all''organizzazione del piano.' using errcode = 'P0044';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_plan_item_recipe_tenant_guard() from public, anon, authenticated;

drop trigger if exists trg_plan_item_recipe_tenant_guard on production_plan_items;
create trigger trg_plan_item_recipe_tenant_guard
  before insert or update of recipe_id, production_plan_id on production_plan_items
  for each row execute function public.fn_plan_item_recipe_tenant_guard();

do $$
declare n int;
begin
  select count(*) into n
  from production_plan_items i
  join production_plans p on p.id = i.production_plan_id
  join recipes r on r.id = i.recipe_id
  where r.organization_id is distinct from p.organization_id;
  if n > 0 then
    raise warning '074: % righe di piano storiche con ricetta di un''altra organizzazione (il completamento le rifiuta)', n;
  end if;
end $$;

-- ── 3. ricevimenti: scritture dirette del client ─────────────────────────────
create or replace function public.fn_receipt_client_write_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_status receipt_status;
begin
  if not public.is_direct_client_write() then
    return coalesce(new, old);
  end if;
  if coalesce(public.current_org_role()::text, 'viewer') = 'viewer' then
    raise exception 'Non hai i permessi per modificare i ricevimenti (ruolo in sola lettura).' using errcode = 'P0050';
  end if;

  if tg_table_name = 'purchase_receipts' then
    if tg_op = 'INSERT' then
      if new.status not in ('draft', 'expected') or new.completed_at is not null then
        raise exception 'Un ricevimento nasce in bozza: la chiusura passa dalla conferma.' using errcode = 'P0051';
      end if;
      if new.created_by is distinct from auth.uid() then
        raise exception 'Il ricevimento va aperto a proprio nome.' using errcode = 'P0051';
      end if;
      return new;
    end if;
    -- UPDATE
    if old.status in ('completed', 'cancelled') then
      raise exception 'Il ricevimento è chiuso: non si modifica più.' using errcode = 'P0051';
    end if;
    if new.organization_id is distinct from old.organization_id
       or new.mode is distinct from old.mode
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at
       or new.purchase_order_id is distinct from old.purchase_order_id
       or new.completed_at is distinct from old.completed_at then
      raise exception 'Campo interno del ricevimento: si modifica solo dalla conferma.' using errcode = 'P0051';
    end if;
    if new.status is distinct from old.status
       and not (new.status = 'cancelled' and old.status in ('draft', 'expected')) then
      raise exception 'Lo stato del ricevimento cambia solo con la conferma (o annullando una bozza).' using errcode = 'P0051';
    end if;
    return new;
  end if;

  -- purchase_receipt_lines
  select r.status into v_status
  from purchase_receipts r
  where r.id = coalesce(new.receipt_id, old.receipt_id);
  if v_status in ('completed', 'cancelled') then
    raise exception 'Il ricevimento è chiuso: le righe non si modificano più.' using errcode = 'P0051';
  end if;
  if tg_op = 'DELETE' then
    if old.qty_posted > 0 then
      raise exception 'La riga ha già un carico registrato: non si elimina.' using errcode = 'P0051';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.qty_posted <> 0 then
      raise exception 'La quantità contabilizzata la scrive solo la conferma.' using errcode = 'P0051';
    end if;
    return new;
  end if;
  -- UPDATE
  if new.qty_posted is distinct from old.qty_posted or new.receipt_id is distinct from old.receipt_id then
    raise exception 'Campo interno della riga: si modifica solo dalla conferma.' using errcode = 'P0051';
  end if;
  if new.qty_received < old.qty_posted then
    raise exception 'Quantità già contabilizzata a magazzino: per correggere al ribasso usa una rettifica.' using errcode = 'P0051';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_receipt_client_write_guard() from public, anon, authenticated;

drop trigger if exists trg_receipt_client_write_guard on purchase_receipts;
create trigger trg_receipt_client_write_guard
  before insert or update on purchase_receipts
  for each row execute function public.fn_receipt_client_write_guard();
drop trigger if exists trg_receipt_line_client_write_guard on purchase_receipt_lines;
create trigger trg_receipt_line_client_write_guard
  before insert or update or delete on purchase_receipt_lines
  for each row execute function public.fn_receipt_client_write_guard();

-- ── 1. writer con il controllo di ruolo ──────────────────────────────────────

-- ── complete_purchase_receipt (1 argomenti): versione in vigore da 068_receipt_status_per_order_line.sql, invariata salvo il controllo 074 ──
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
  perform public.assert_org_writer('complete_purchase_receipt');  -- 074 (P1): viewer = sola lettura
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

-- ── complete_production_plan (1 argomenti): versione in vigore da 063_daily_use_fixes.sql, invariata salvo il controllo 074 ──
create or replace function public.complete_production_plan(p_plan_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org    uuid;
  v_status plan_status;
  v_user   uuid := auth.uid();
  v_items  jsonb;
  v_report jsonb;
begin
  perform public.assert_org_writer('complete_production_plan');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'complete_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;
  select organization_id, status into v_org, v_status
  from production_plans where id = p_plan_id for update;
  if v_org is null then
    raise exception 'complete_production_plan: piano non trovato' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'complete_production_plan: piano di un''altra organizzazione' using errcode = 'P0043';
  end if;
  if v_status = 'completed' then
    raise exception 'complete_production_plan: piano già completato' using errcode = 'P0040';
  end if;
  if v_status = 'cancelled' then
    raise exception 'complete_production_plan: piano cancellato' using errcode = 'P0040';
  end if;

  perform 1 from production_plan_items where production_plan_id = p_plan_id for update;
  -- 074 (P1): ogni ricetta del piano deve essere della stessa organizzazione del piano.
  if exists (
    select 1 from production_plan_items i
    join recipes r on r.id = i.recipe_id
    where i.production_plan_id = p_plan_id and r.organization_id is distinct from v_org
  ) then
    raise exception 'Il piano contiene una ricetta di un''altra organizzazione.' using errcode = 'P0044';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', recipe_id, 'batches', batch_count - posted_batch_count)), '[]'::jsonb)
    into v_items
  from production_plan_items
  where production_plan_id = p_plan_id and batch_count > posted_batch_count;

  v_report := public.post_production_items(v_org, p_plan_id, v_user, v_items);

  update production_plan_items set posted_batch_count = batch_count
  where production_plan_id = p_plan_id;
  update production_plans
  set status = 'completed', completed_at = now(), completion_report = v_report
  where id = p_plan_id;
  return v_report;
end;
$$;

-- ── save_production_plan (4 argomenti): versione in vigore da 063_daily_use_fixes.sql, invariata salvo il controllo 074 ──
create or replace function public.save_production_plan(
  p_plan_id   uuid,       -- null = nuovo piano (draft)
  p_plan_date date,
  p_notes     text,
  p_items     jsonb       -- null = non toccare le righe (solo testata)
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid := public.current_organization_id();
  v_role   org_role;
  v_id     uuid := p_plan_id;
  v_status plan_status;
  v_bad    text;
begin
  perform public.assert_org_writer('save_production_plan');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'save_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per modificare la produzione (ruolo in sola lettura).' using errcode = 'P0050';
  end if;

  if p_items is not null then
    select r_id::text into v_bad
    from (select (e ->> 'recipe_id')::uuid as r_id from jsonb_array_elements(p_items) e) x
    where not exists (select 1 from recipes where id = x.r_id and organization_id = v_org)
    limit 1;
    if v_bad is not null then
      raise exception 'Ricetta non trovata in questa organizzazione.' using errcode = 'P0045';
    end if;
  end if;

  if v_id is null then
    insert into production_plans (organization_id, plan_date, status, notes, created_by)
    values (v_org, p_plan_date, 'draft', nullif(trim(p_notes), ''), v_user)
    returning id into v_id;
  else
    select status into v_status from production_plans
    where id = v_id and organization_id = v_org for update;
    if v_status is null then
      raise exception 'Piano di produzione non trovato.' using errcode = 'P0044';
    end if;
    if v_status in ('completed', 'cancelled') then
      raise exception 'Non è possibile modificare un piano in stato %.', v_status using errcode = 'P0040';
    end if;
    update production_plans
    set plan_date = coalesce(p_plan_date, plan_date), notes = nullif(trim(p_notes), ''), updated_at = now()
    where id = v_id;
  end if;

  if p_items is not null then
    if v_status is not null and v_status <> 'draft' then
      raise exception 'Le righe si modificano solo su piani in bozza.' using errcode = 'P0040';
    end if;
    -- infornate già postate (produzione rapida) non si possono togliere
    if exists (
      select 1 from production_plan_items ppi
      where ppi.production_plan_id = v_id and ppi.posted_batch_count > 0
        and ppi.posted_batch_count > coalesce((
          select (e ->> 'batch_count')::integer from jsonb_array_elements(p_items) e
          where (e ->> 'recipe_id')::uuid = ppi.recipe_id limit 1), 0)
    ) then
      raise exception 'Alcune infornate sono già state registrate a magazzino (produzione rapida): non puoi scendere sotto quella quantità.'
        using errcode = 'P0047';
    end if;

    create temp table if not exists _plan_posted (recipe_id uuid, posted integer) on commit drop;
    truncate _plan_posted;
    insert into _plan_posted select recipe_id, posted_batch_count from production_plan_items where production_plan_id = v_id;
    delete from production_plan_items where production_plan_id = v_id;
    insert into production_plan_items (production_plan_id, recipe_id, batch_count, posted_batch_count, notes, sort_order)
    select v_id, (e ->> 'recipe_id')::uuid, (e ->> 'batch_count')::integer,
           coalesce((select posted from _plan_posted p where p.recipe_id = (e ->> 'recipe_id')::uuid), 0),
           nullif(trim(e ->> 'notes'), ''),
           coalesce((e ->> 'sort_order')::integer, (ord - 1)::integer)
    from jsonb_array_elements(p_items) with ordinality as t(e, ord);
  end if;

  return v_id;
end;
$$;

-- ── save_production_plan (5 argomenti): versione in vigore da 067_request_key_plan_booking.sql, invariata salvo il controllo 074 ──
create or replace function public.save_production_plan(
  p_plan_id     uuid,
  p_plan_date   date,
  p_notes       text,
  p_items       jsonb,
  p_request_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org      uuid := public.current_organization_id();
  v_existing uuid;
  v_status   plan_status;
  v_id       uuid;
begin
  perform public.assert_org_writer('save_production_plan');  -- 074 (P1): viewer = sola lettura
  if auth.uid() is null then
    raise exception 'save_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;

  -- la chiave conta solo per la CREAZIONE (p_plan_id nullo): la modifica di un
  -- piano esistente è già ripetibile (sostituisce testata e righe).
  if p_plan_id is null and p_request_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('plan_req:' || coalesce(v_org::text, '') || ':' || p_request_key::text, 0));
    select id, status into v_existing, v_status
    from production_plans
    where organization_id = v_org and request_key = p_request_key;
    if v_existing is not null then
      -- ritentativo: nessun nuovo piano. In bozza = modifica di quel piano
      -- (regole 063, P0047 compreso); altrimenti non si tocca.
      if v_status = 'draft' then
        perform public.save_production_plan(v_existing, p_plan_date, p_notes, p_items);
      end if;
      return jsonb_build_object('id', v_existing, 'replayed', true, 'status', v_status);
    end if;
  end if;

  v_id := public.save_production_plan(p_plan_id, p_plan_date, p_notes, p_items);
  if p_plan_id is null and p_request_key is not null then
    update production_plans set request_key = p_request_key where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'replayed', false);
end;
$$;

-- ── create_customer_order (8 argomenti): versione in vigore da 063_daily_use_fixes.sql, invariata salvo il controllo 074 ──
create or replace function public.create_customer_order(
  p_customer_name  text,
  p_customer_phone text,
  p_customer_email text,
  p_pickup_date    date,
  p_pickup_time    time,
  p_notes          text,
  p_deposit_paid   numeric,
  p_items          jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_org   uuid := public.current_organization_id();
  v_role  org_role;
  v_id    uuid;
  v_total numeric;
begin
  perform public.assert_org_writer('create_customer_order');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'create_customer_order: utente non autenticato' using errcode = 'P0001';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per registrare prenotazioni (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then
    raise exception 'Aggiungi almeno un prodotto alla prenotazione.' using errcode = 'P0042';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where nullif(e ->> 'recipe_id', '') is not null
      and not exists (select 1 from recipes where id = (e ->> 'recipe_id')::uuid and organization_id = v_org)
  ) then
    raise exception 'Prodotto non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;

  -- totale solo se TUTTE le righe hanno un prezzo (come prima, lato app)
  select case when bool_and(nullif(e ->> 'unit_price', '') is not null)
              then sum((e ->> 'quantity')::numeric * (e ->> 'unit_price')::numeric) end
    into v_total
  from jsonb_array_elements(p_items) e;

  insert into customer_orders (
    organization_id, customer_name, customer_phone, customer_email, pickup_date, pickup_time,
    notes, total_amount, deposit_paid, created_by
  ) values (
    v_org, p_customer_name, nullif(trim(p_customer_phone), ''), nullif(trim(p_customer_email), ''),
    p_pickup_date, p_pickup_time, nullif(trim(p_notes), ''), v_total, p_deposit_paid, v_user
  )
  returning id into v_id;

  insert into customer_order_items (customer_order_id, recipe_id, description, quantity, unit_price, notes, sort_order)
  select v_id, nullif(e ->> 'recipe_id', '')::uuid, e ->> 'description', (e ->> 'quantity')::integer,
         nullif(e ->> 'unit_price', '')::numeric, nullif(trim(e ->> 'notes'), ''), (ord - 1)::integer
  from jsonb_array_elements(p_items) with ordinality as t(e, ord);

  return v_id;
end;
$$;

-- ── create_customer_order (9 argomenti): versione in vigore da 067_request_key_plan_booking.sql, invariata salvo il controllo 074 ──
create or replace function public.create_customer_order(
  p_customer_name  text,
  p_customer_phone text,
  p_customer_email text,
  p_pickup_date    date,
  p_pickup_time    time,
  p_notes          text,
  p_deposit_paid   numeric,
  p_items          jsonb,
  p_request_key    uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org      uuid := public.current_organization_id();
  v_existing uuid;
  v_id       uuid;
begin
  perform public.assert_org_writer('create_customer_order');  -- 074 (P1): viewer = sola lettura
  if auth.uid() is null then
    raise exception 'create_customer_order: utente non autenticato' using errcode = 'P0001';
  end if;

  if p_request_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('booking_req:' || coalesce(v_org::text, '') || ':' || p_request_key::text, 0));
    select id into v_existing
    from customer_orders
    where organization_id = v_org and request_key = p_request_key;
    if v_existing is not null then
      -- ritentativo: la prenotazione esiste già, NON si modifica (può essere avanzata).
      return jsonb_build_object('id', v_existing, 'replayed', true);
    end if;
  end if;

  v_id := public.create_customer_order(
    p_customer_name, p_customer_phone, p_customer_email, p_pickup_date, p_pickup_time,
    p_notes, p_deposit_paid, p_items);
  if p_request_key is not null then
    update customer_orders set request_key = p_request_key where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'replayed', false);
end;
$$;

-- ── begin_order_dispatch (2 argomenti): versione in vigore da 063_daily_use_fixes.sql, invariata salvo il controllo 074 ──
create or replace function public.begin_order_dispatch(p_order_id uuid, p_note text default null)
returns table (dispatch_id uuid, should_dispatch boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user    uuid := auth.uid();
  v_org     uuid;
  v_status  order_status;
  v_disp    uuid;
begin
  perform public.assert_org_writer('begin_order_dispatch');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'begin_order_dispatch: utente non autenticato' using errcode = 'P0001';
  end if;
  select po.organization_id, po.status, po.dispatch_id into v_org, v_status, v_disp
  from purchase_orders po where po.id = p_order_id for update;
  if v_org is null or v_org is distinct from current_organization_id() then
    raise exception 'Ordine non trovato.' using errcode = 'P0044';
  end if;

  if v_status = 'draft' then
    v_disp := gen_random_uuid();
    update purchase_orders
    set status = 'sent', sent_at = now(), dispatch_outcome = 'pending', dispatch_id = v_disp
    where id = p_order_id;
    insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
    values (p_order_id, 'draft', 'sent', v_user, p_note);
    return query select v_disp, true;
    return;
  end if;

  if v_status = 'sent' then
    -- già inviato (o invio in corso): NESSUNA seconda email
    return query select v_disp, false;
    return;
  end if;

  raise exception 'Transizione non consentita % -> sent', v_status using errcode = 'P0040';
end;
$$;

-- ── record_order_dispatch (4 argomenti): versione in vigore da 063_daily_use_fixes.sql, invariata salvo il controllo 074 ──
create or replace function public.record_order_dispatch(
  p_order_id uuid, p_dispatch_id uuid, p_outcome text, p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid;
begin
  perform public.assert_org_writer('record_order_dispatch');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'record_order_dispatch: utente non autenticato' using errcode = 'P0001';
  end if;
  if p_outcome not in ('delivered', 'manual', 'failed') then
    raise exception 'Esito di invio non valido: %', p_outcome using errcode = 'P0042';
  end if;
  select organization_id into v_org from purchase_orders where id = p_order_id for update;
  if v_org is null or v_org is distinct from current_organization_id() then
    raise exception 'Ordine non trovato.' using errcode = 'P0044';
  end if;

  update purchase_orders
  set dispatch_outcome = p_outcome
  where id = p_order_id and dispatch_id = p_dispatch_id and dispatch_outcome = 'pending';
  if found and p_note is not null then
    insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
    values (p_order_id, 'sent', 'sent', v_user, p_note);
  end if;
end;
$$;

-- ── receive_marketplace_order (1 argomenti): versione in vigore da 069_ingredient_price_events.sql, invariata salvo il controllo 074 ──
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
  perform public.assert_org_writer('receive_marketplace_order');  -- 074 (P1): viewer = sola lettura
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

-- ── discard_work_draft (2 argomenti): versione in vigore da 073_work_drafts_last_line.sql, invariata salvo il controllo 074 ──
create or replace function public.discard_work_draft(p_kind text, p_scope text default '')
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid := public.current_organization_id();
  n int;
begin
  perform public.assert_org_writer('discard_work_draft');  -- 074 (P1): viewer = sola lettura
  if v_user is null or v_org is null then
    raise exception 'discard_work_draft: utente non autenticato' using errcode = 'P0001';
  end if;
  delete from work_drafts
  where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = coalesce(p_scope, '');
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

