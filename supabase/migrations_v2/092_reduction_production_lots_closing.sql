-- =============================================================================
-- 092_reduction_production_lots_closing.sql — Reduction System, fase R4 (ADR 015).
--
--   1) PRODUZIONE. `post_production_items` v8: ogni riga può portare l'OTTENUTO
--      EFFETTIVO. I finiti caricati sono l'ottenuto dichiarato (o infornate × resa
--      se non dichiarato); il consumo degli ingredienti resta infornate × ricetta
--      ed è dichiarato come CALCOLO (`consumption_basis = 'recipe'`). Nessuna
--      riduzione proporzionale degli ingredienti quando la resa è diversa.
--      L'esito porta, per ricetta, previsto, ottenuto, fonte della resa e impronta
--      della ricetta applicata.
--   2) `quick_produce` con chiave di comando (089), ottenuto effettivo e impronta
--      attesa della ricetta: lo stesso invio ripetuto non consuma due volte, la
--      stessa chiave con dati diversi è rifiutata (P0270), una ricetta cambiata
--      dopo la proposta ferma la conferma (P0274).
--   3) `complete_production_plan` con chiave e ottenuti per ricetta: il reinvio
--      restituisce l'esito già registrato invece di «piano già completato».
--   4) LOTTI. Scarto e reso al fornitore di una materia prima scalano anche i
--      lotti (`inventory_movement_lots`): prima il registro scendeva e i lotti no.
--      `record_stock_exit` (chiave, lotto esplicito, esito con lotti e quota senza
--      attribuzione); `record_inventory_movement` (059) usa la stessa attribuzione.
--      `v_inventory_lot_coverage`: quantità senza lotto, lotti oltre il registro,
--      quota in lotti scaduti. Nessuna compensazione: la differenza si mostra.
--   5) CHIUSURA DEL BANCO. `counter_counts`: per ogni riga contato, scartato,
--      conservato (contato − scartato) e differenza sul saldo. `close_counter_batch`
--      v3 accetta righe {counted, waste}: la differenza fra contato e registrato è
--      una RETTIFICA DI CONTEGGIO (né vendita né scarto), lo scarto non può
--      superare il contato (P0058). Le righe {quantity} della 077 restano valide.
--   6) `record_finished_goods_waste` con chiave e controllo sotto lock: non si
--      scarta più di quanto risulta a banco (P0059).
--
-- Additiva sui dati: nessuna riga esistente viene riscritta. Cambiano firma
-- (parametri in coda con default) quick_produce, complete_production_plan e
-- record_finished_goods_waste: le chiamate esistenti restano valide.
-- =============================================================================

-- ── 1) Impronta della ricetta applicabile ────────────────────────────────────
create or replace function public.recipe_fingerprint_for(p_org uuid, p_recipe_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select md5(
    coalesce(r.yield_quantity::text, '-') || '|' || r.base_portions::text || '|' ||
    coalesce((
      select string_agg(ri.ingredient_product_id::text || ':' || trim_scale(ri.quantity)::text || ':' || ri.unit::text,
                        ',' order by ri.ingredient_product_id, ri.id)
      from recipe_ingredients ri where ri.recipe_id = r.id), ''))
  from recipes r
  where r.id = p_recipe_id and r.organization_id = p_org;
$$;
revoke all on function public.recipe_fingerprint_for(uuid, uuid) from public, anon, authenticated;

create or replace function public.recipe_production_fingerprint(p_recipe_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.recipe_fingerprint_for(public.current_organization_id(), p_recipe_id);
$$;
revoke all on function public.recipe_production_fingerprint(uuid) from public, anon;
grant execute on function public.recipe_production_fingerprint(uuid) to authenticated;
comment on function public.recipe_production_fingerprint(uuid) is
  'Impronta di resa e dosi della ricetta (092): la proposta di produzione la porta con sé, la conferma la confronta in transazione (P0274).';

-- ── 2) Corpo unico di contabilizzazione: v8 con ottenuto effettivo ───────────
create or replace function public.post_production_items(
  p_org uuid, p_plan_id uuid, p_user uuid, p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req      record;
  v_batch    record;
  v_before   numeric(12,4);
  v_mov      uuid;
  v_need     numeric;
  v_bfactor  numeric;
  v_take     numeric;
  v_lots     jsonb;
  v_expired  jsonb;
  v_today    date := (now() at time zone 'Europe/Rome')::date;
  v_consumed jsonb := '[]'::jsonb;
  v_skipped  jsonb;
  v_output   jsonb;
begin
  create temp table if not exists _pp_items8 (recipe_id uuid, batches integer, actual numeric) on commit drop;
  truncate _pp_items8;
  -- Una riga per ricetta: infornate sommate; ottenuto sommato solo se dichiarato su tutte.
  insert into _pp_items8
  select (e ->> 'recipe_id')::uuid,
         sum((e ->> 'batches')::integer)::integer,
         case when bool_and(e ? 'actual_output' and e ->> 'actual_output' is not null)
              then sum((e ->> 'actual_output')::numeric) end
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e
  where (e ->> 'batches')::integer > 0
  group by (e ->> 'recipe_id')::uuid;

  if exists (select 1 from _pp_items8 where actual is not null and (actual = 'NaN'::numeric or actual < 0 or actual > 1000000)) then
    raise exception 'L''ottenuto effettivo non può essere negativo.' using errcode = 'P0042';
  end if;

  -- righe NON scaricabili: saltate e DICHIARATE (060)
  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', r.id, 'recipe_name', r.name,
           'ingredient_product_id', ip.id, 'ingredient_name', ip.name,
           'quantity', ri.quantity * it.batches,
           'recipe_unit', ri.unit, 'stock_unit', ip.unit,
           'reason', case when ip.organization_id is distinct from p_org
                          then 'ingredient_other_org' else 'unit_incompatible' end
         ) order by r.name, ip.name), '[]'::jsonb)
    into v_skipped
  from _pp_items8 it
  join recipes             r  on r.id = it.recipe_id
  join recipe_ingredients  ri on ri.recipe_id = it.recipe_id
  join ingredient_products ip on ip.id = ri.ingredient_product_id
  where unit_conversion_factor(ri.unit, ip.unit) is null
     or ip.organization_id is distinct from p_org;

  -- Consumo: SEMPRE infornate × ricetta (calcolo). L'ottenuto non lo cambia.
  for v_req in
    select ip.id as ingredient_product_id, ip.name, ip.unit,
           sum(ri.quantity * it.batches * unit_conversion_factor(ri.unit, ip.unit)) as qty
    from _pp_items8 it
    join recipe_ingredients  ri on ri.recipe_id = it.recipe_id
    join ingredient_products ip on ip.id = ri.ingredient_product_id
    where ip.organization_id = p_org
      and unit_conversion_factor(ri.unit, ip.unit) is not null
    group by ip.id, ip.name, ip.unit
    having sum(ri.quantity * it.batches * unit_conversion_factor(ri.unit, ip.unit)) > 0
    order by ip.name
  loop
    select current_quantity into v_before
    from inventory_levels
    where organization_id = p_org and ingredient_product_id = v_req.ingredient_product_id
    for update;
    v_before := coalesce(v_before, 0);

    insert into inventory_movements (
      organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
      reference_type, reference_id, performed_by, qty_before, qty_after
    ) values (
      p_org, v_req.ingredient_product_id, 'production_usage', -v_req.qty, v_req.unit,
      'production_plan', p_plan_id, p_user, v_before, v_before - v_req.qty
    )
    returning id into v_mov;

    v_need := v_req.qty;
    v_lots := '[]'::jsonb;
    for v_batch in
      select id, lot_number, expiry_date, quantity_remaining, unit
      from ingredient_batches
      where organization_id = p_org
        and ingredient_product_id = v_req.ingredient_product_id
        and is_active and quantity_remaining > 0
        -- 066: un lotto SCADUTO (giorno Europe/Rome) non si consuma in automatico.
        and expiry_date >= v_today
      order by expiry_date asc, received_at asc, id
      for update
    loop
      exit when v_need <= 0;
      v_bfactor := unit_conversion_factor(v_req.unit, v_batch.unit);
      continue when v_bfactor is null;
      v_take := least(v_batch.quantity_remaining, v_need * v_bfactor);
      continue when v_take <= 0;
      update ingredient_batches set quantity_remaining = quantity_remaining - v_take where id = v_batch.id;
      insert into production_batch_ingredients (
        organization_id, production_plan_id, ingredient_batch_id,
        ingredient_product_id, quantity_used, unit, inventory_movement_id
      ) values (p_org, p_plan_id, v_batch.id, v_req.ingredient_product_id, v_take, v_batch.unit, v_mov);
      v_lots := v_lots || jsonb_build_object(
        'batch_id', v_batch.id, 'lot_number', v_batch.lot_number,
        'expiry_date', v_batch.expiry_date, 'quantity', v_take, 'unit', v_batch.unit);
      v_need := v_need - v_take / v_bfactor;
    end loop;

    select coalesce(jsonb_agg(jsonb_build_object(
             'batch_id', b.id, 'lot_number', b.lot_number, 'expiry_date', b.expiry_date,
             'quantity_remaining', b.quantity_remaining, 'unit', b.unit)
             order by b.expiry_date, b.id), '[]'::jsonb)
      into v_expired
    from ingredient_batches b
    where b.organization_id = p_org
      and b.ingredient_product_id = v_req.ingredient_product_id
      and b.is_active and b.quantity_remaining > 0
      and b.expiry_date < v_today;

    v_consumed := v_consumed || jsonb_build_object(
      'ingredient_product_id', v_req.ingredient_product_id, 'ingredient_name', v_req.name,
      'quantity', v_req.qty, 'unit', v_req.unit, 'movement_id', v_mov,
      'lots', v_lots, 'untracked_quantity', greatest(v_need, 0),
      'expired_lots_skipped', v_expired);
  end loop;

  -- Finiti: l'ottenuto dichiarato, altrimenti infornate × resa della ricetta.
  insert into finished_goods_movements (
    organization_id, recipe_id, movement_type, quantity_delta,
    reference_type, reference_id, performed_by, notes
  )
  select p_org, it.recipe_id, 'production_output',
         coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric),
         'production_plan', p_plan_id, p_user,
         nullif(concat_ws(' · ',
           case when exists (select 1 from jsonb_array_elements(v_skipped) s
                             where (s ->> 'recipe_id')::uuid = it.recipe_id)
                then 'consumo ingredienti INCOMPLETO: righe saltate (vedi esito del piano)' end,
           case when it.actual is not null
                 and it.actual <> (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric
                then format('ottenuto %s su %s previsti (dichiarato); consumo ingredienti calcolato dalla ricetta',
                            trim_scale(it.actual), it.batches * coalesce(r.yield_quantity, r.base_portions)) end), '')
  from _pp_items8 it
  join recipes r on r.id = it.recipe_id
  where coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric) > 0;

  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', it.recipe_id, 'recipe_name', r.name,
           'batches', it.batches,
           'quantity', coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric),
           'expected_quantity', (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric,
           'yield_source', case when it.actual is not null then 'declared' else 'recipe' end,
           'recipe_fingerprint', public.recipe_fingerprint_for(p_org, it.recipe_id),
           'ingredients_complete', not exists (
             select 1 from jsonb_array_elements(v_skipped) s where (s ->> 'recipe_id')::uuid = it.recipe_id)
         ) order by r.name), '[]'::jsonb)
    into v_output
  from _pp_items8 it
  join recipes r on r.id = it.recipe_id
  where it.actual is not null or (it.batches * coalesce(r.yield_quantity, r.base_portions)) > 0;

  return jsonb_build_object('version', 8, 'plan_id', p_plan_id, 'posted_at', now(),
                            'consumption_basis', 'recipe',
                            'consumed', v_consumed, 'skipped', v_skipped, 'output', v_output);
end;
$$;
revoke all on function public.post_production_items(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
comment on function public.post_production_items(uuid, uuid, uuid, jsonb) is
  'Corpo unico di contabilizzazione produzione (063 → 066 → 092): consumo = infornate × ricetta (calcolo dichiarato), FEFO sui lotti non scaduti, finiti = ottenuto dichiarato o infornate × resa. Esito v8. Interna.';

-- ── 2b) Produzione rapida: chiave, ottenuto, versione della ricetta ──────────
drop function if exists public.quick_produce(uuid, integer, date);
create or replace function public.quick_produce(
  p_recipe_id            uuid,
  p_batch_count          integer,
  p_plan_date            date default null,
  p_request_key          uuid default null,
  p_actual_output        numeric default null,
  p_expected_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid := public.current_organization_id();
  v_role   org_role;
  v_date   date := coalesce(p_plan_date, (now() at time zone 'Europe/Rome')::date);
  v_plan   uuid;
  v_status plan_status;
  v_report jsonb;
  v_hash   text;
  v_fp     text;
begin
  if v_user is null then
    raise exception 'quick_produce: utente non autenticato' using errcode = 'P0001';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per registrare produzione (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_batch_count is null or p_batch_count <= 0 then
    raise exception 'Le infornate devono essere almeno 1.' using errcode = 'P0042';
  end if;
  if p_actual_output is not null and (p_actual_output = 'NaN'::numeric or p_actual_output < 0 or p_actual_output > 1000000) then
    raise exception 'L''ottenuto effettivo non può essere negativo.' using errcode = 'P0042';
  end if;
  if not exists (select 1 from recipes where id = p_recipe_id and organization_id = v_org) then
    raise exception 'Ricetta non trovata in questa organizzazione.' using errcode = 'P0045';
  end if;

  -- Stesso invio ⇒ stesso esito, nessun secondo consumo. Stessa chiave, dati diversi ⇒ P0270.
  v_hash := md5(p_recipe_id::text || '|' || p_batch_count::text || '|' || v_date::text || '|'
                || coalesce(trim_scale(p_actual_output)::text, '-'));
  v_report := public.command_replay(v_org, p_request_key, 'production.quick', v_hash);
  if v_report is not null then
    return v_report;
  end if;

  -- Versione applicabile: la ricetta e le sue dosi restano ferme per la transazione.
  perform 1 from recipes where id = p_recipe_id for share;
  perform 1 from recipe_ingredients where recipe_id = p_recipe_id for share;
  v_fp := public.recipe_fingerprint_for(v_org, p_recipe_id);
  if p_expected_fingerprint is not null and p_expected_fingerprint <> v_fp then
    raise exception 'La ricetta è cambiata dopo la proposta (dosi o resa): ricontrolla il riepilogo e conferma di nuovo.'
      using errcode = 'P0274';
  end if;

  -- find-or-create del piano del giorno, serializzato per org+giorno
  perform pg_advisory_xact_lock(hashtextextended('plan_day:' || v_org::text || ':' || v_date::text, 0));
  select id, status into v_plan, v_status
  from production_plans where organization_id = v_org and plan_date = v_date
  for update;
  if v_plan is null then
    insert into production_plans (organization_id, plan_date, status, notes, created_by)
    values (v_org, v_date, 'draft', 'Produzione rapida', v_user)
    returning id, status into v_plan, v_status;
  end if;
  if v_status = 'cancelled' then
    raise exception 'Il piano di oggi è annullato: riattivalo o crea il piano prima della produzione rapida.'
      using errcode = 'P0040';
  end if;

  -- riga della ricetta: +N infornate, tutte già postate (contabilizzate ora)
  insert into production_plan_items (production_plan_id, recipe_id, batch_count, posted_batch_count, notes)
  values (v_plan, p_recipe_id, p_batch_count, p_batch_count, 'Produzione rapida')
  on conflict (production_plan_id, recipe_id) do update
    set batch_count        = production_plan_items.batch_count + excluded.batch_count,
        posted_batch_count = production_plan_items.posted_batch_count + excluded.batch_count;

  v_report := public.post_production_items(
    v_org, v_plan, v_user,
    jsonb_build_array(jsonb_build_object(
      'recipe_id', p_recipe_id, 'batches', p_batch_count, 'actual_output', p_actual_output)));
  v_report := v_report || jsonb_build_object('plan_status', v_status);
  perform public.command_store(v_org, p_request_key, 'production.quick', v_hash, v_report);
  return v_report;
end;
$$;
revoke all on function public.quick_produce(uuid, integer, date, uuid, numeric, text) from public, anon;
grant execute on function public.quick_produce(uuid, integer, date, uuid, numeric, text) to authenticated;
comment on function public.quick_produce(uuid, integer, date, uuid, numeric, text) is
  'Produzione effettiva sul piano del giorno (063 → 092): chiave di comando (replay, P0270), ottenuto effettivo, impronta attesa della ricetta (P0274). Il completamento del piano non riscarica queste infornate.';

-- ── 3) Completamento del piano: chiave e ottenuti per ricetta ────────────────
drop function if exists public.complete_production_plan(uuid);
create or replace function public.complete_production_plan(
  p_plan_id     uuid,
  p_request_key uuid default null,
  p_actuals     jsonb default null      -- [{ "recipe_id", "actual_output" }]
)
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
  v_hash   text;
  v_bad    text;
begin
  perform public.assert_org_writer('complete_production_plan');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'complete_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;
  if p_actuals is not null and jsonb_typeof(p_actuals) <> 'array' then
    raise exception 'Ottenuti non validi.' using errcode = 'P0042';
  end if;

  -- Reinvio della stessa conferma: l'esito registrato, non «già completato».
  v_hash := md5(p_plan_id::text || '|' || coalesce(p_actuals::text, '-'));
  v_report := public.command_replay(public.current_organization_id(), p_request_key, 'production.complete', v_hash);
  if v_report is not null then
    return v_report;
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

  -- L'ottenuto si dichiara solo per infornate che si registrano ORA.
  select r.name into v_bad
  from jsonb_array_elements(coalesce(p_actuals, '[]'::jsonb)) a
  left join production_plan_items i
    on i.production_plan_id = p_plan_id and i.recipe_id = (a ->> 'recipe_id')::uuid
  left join recipes r on r.id = (a ->> 'recipe_id')::uuid
  where i.id is null or i.batch_count <= i.posted_batch_count
  limit 1;
  if found then
    raise exception 'Per % non ci sono infornate da registrare adesso: l''ottenuto si dichiara quando si registra la produzione.',
      coalesce(v_bad, 'una ricetta') using errcode = 'P0042';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', i.recipe_id, 'batches', i.batch_count - i.posted_batch_count,
           'actual_output', (select (a ->> 'actual_output')::numeric
                             from jsonb_array_elements(coalesce(p_actuals, '[]'::jsonb)) a
                             where (a ->> 'recipe_id')::uuid = i.recipe_id limit 1))), '[]'::jsonb)
    into v_items
  from production_plan_items i
  where i.production_plan_id = p_plan_id and i.batch_count > i.posted_batch_count;

  v_report := public.post_production_items(v_org, p_plan_id, v_user, v_items);

  update production_plan_items set posted_batch_count = batch_count
  where production_plan_id = p_plan_id;
  update production_plans
  set status = 'completed', completed_at = now(), completion_report = v_report
  where id = p_plan_id;
  perform public.command_store(v_org, p_request_key, 'production.complete', v_hash, v_report);
  return v_report;
end;
$$;
revoke all on function public.complete_production_plan(uuid, uuid, jsonb) from public, anon;
grant execute on function public.complete_production_plan(uuid, uuid, jsonb) to authenticated;
comment on function public.complete_production_plan(uuid, uuid, jsonb) is
  'v7 (092): posta solo batch_count − posted_batch_count; chiave di comando (il reinvio restituisce l''esito), ottenuto effettivo per ricetta. Atomica, non ricompletabile.';

-- ── 4) Lotti: scarto e reso scalano anche i lotti ────────────────────────────
create table if not exists public.inventory_movement_lots (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id) on delete cascade,
  inventory_movement_id uuid not null references public.inventory_movements(id) on delete cascade,
  ingredient_batch_id   uuid not null references public.ingredient_batches(id) on delete restrict,
  quantity              numeric(12,4) not null check (quantity > 0),
  unit                  unit_of_measure not null,
  created_at            timestamptz not null default now()
);
create index if not exists idx_inventory_movement_lots_movement on public.inventory_movement_lots (inventory_movement_id);
create index if not exists idx_inventory_movement_lots_batch on public.inventory_movement_lots (ingredient_batch_id);
alter table public.inventory_movement_lots enable row level security;
drop policy if exists inventory_movement_lots_select on public.inventory_movement_lots;
create policy inventory_movement_lots_select on public.inventory_movement_lots
  for select to authenticated using (organization_id = public.current_organization_id());
revoke insert, update, delete on public.inventory_movement_lots from anon, authenticated;
grant select on public.inventory_movement_lots to authenticated;
comment on table public.inventory_movement_lots is
  'Lotti toccati da un''uscita di magazzino diversa dalla produzione (scarto, reso al fornitore): 092. Scritta solo dalle RPC.';

-- Attribuzione ai lotti di un''uscita già registrata nel ledger. p_qty > 0 nell''unità
-- del prodotto. Con p_batch_id: quel lotto, e deve bastare. Senza: per scadenza (gli
-- scaduti per primi: sono quelli che si buttano). p_require_lot: con più lotti aperti
-- il lotto va indicato (reso al fornitore).
create or replace function public.allocate_stock_exit(
  p_org uuid, p_ingredient uuid, p_movement uuid, p_qty numeric, p_unit unit_of_measure,
  p_batch_id uuid, p_require_lot boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch  record;
  v_factor numeric;
  v_take   numeric;
  v_need   numeric := p_qty;
  v_lots   jsonb := '[]'::jsonb;
  v_open   integer;
begin
  if p_batch_id is not null then
    select id, lot_number, expiry_date, quantity_remaining, unit into v_batch
    from ingredient_batches
    where id = p_batch_id and organization_id = p_org and ingredient_product_id = p_ingredient
    for update;
    if not found then
      raise exception 'Lotto non trovato per questo ingrediente.' using errcode = 'P0045';
    end if;
    v_factor := unit_conversion_factor(p_unit, v_batch.unit);
    if v_factor is null then
      raise exception 'Unità % incompatibile con il lotto (unità %).', p_unit, v_batch.unit using errcode = 'P0212';
    end if;
    v_take := p_qty * v_factor;
    if v_take > v_batch.quantity_remaining then
      raise exception 'Il lotto % ha solo % %: non posso toglierne %.',
        coalesce(v_batch.lot_number, 'senza numero'), trim_scale(v_batch.quantity_remaining), v_batch.unit, trim_scale(v_take)
        using errcode = 'P0054';
    end if;
    update ingredient_batches set quantity_remaining = quantity_remaining - v_take where id = v_batch.id;
    insert into inventory_movement_lots (organization_id, inventory_movement_id, ingredient_batch_id, quantity, unit)
    values (p_org, p_movement, v_batch.id, v_take, v_batch.unit);
    return jsonb_build_object(
      'lots', jsonb_build_array(jsonb_build_object(
        'batch_id', v_batch.id, 'lot_number', v_batch.lot_number, 'expiry_date', v_batch.expiry_date,
        'quantity', v_take, 'unit', v_batch.unit)),
      'untracked_quantity', 0);
  end if;

  if p_require_lot then
    select count(*) into v_open
    from ingredient_batches
    where organization_id = p_org and ingredient_product_id = p_ingredient
      and is_active and quantity_remaining > 0;
    if v_open > 1 then
      raise exception 'Questo ingrediente ha % lotti aperti: indica quale lotto esce.', v_open using errcode = 'P0057';
    end if;
  end if;

  for v_batch in
    select id, lot_number, expiry_date, quantity_remaining, unit
    from ingredient_batches
    where organization_id = p_org and ingredient_product_id = p_ingredient
      and is_active and quantity_remaining > 0
    order by expiry_date asc, received_at asc, id
    for update
  loop
    exit when v_need <= 0;
    v_factor := unit_conversion_factor(p_unit, v_batch.unit);
    continue when v_factor is null;
    v_take := least(v_batch.quantity_remaining, v_need * v_factor);
    continue when v_take <= 0;
    update ingredient_batches set quantity_remaining = quantity_remaining - v_take where id = v_batch.id;
    insert into inventory_movement_lots (organization_id, inventory_movement_id, ingredient_batch_id, quantity, unit)
    values (p_org, p_movement, v_batch.id, v_take, v_batch.unit);
    v_lots := v_lots || jsonb_build_object(
      'batch_id', v_batch.id, 'lot_number', v_batch.lot_number, 'expiry_date', v_batch.expiry_date,
      'quantity', v_take, 'unit', v_batch.unit);
    v_need := v_need - v_take / v_factor;
  end loop;

  return jsonb_build_object('lots', v_lots, 'untracked_quantity', greatest(v_need, 0));
end;
$$;
revoke all on function public.allocate_stock_exit(uuid, uuid, uuid, numeric, unit_of_measure, uuid, boolean) from public, anon, authenticated;

-- Movimento manuale (059): stesso corpo; scarto e reso ora scalano anche i lotti.
create or replace function public.record_inventory_movement(
  p_ingredient_product_id uuid,
  p_movement_type         movement_type,
  p_quantity_delta        numeric,
  p_unit                  unit_of_measure,
  p_notes                 text default null,
  p_reference_type        text default null,
  p_reference_id          uuid default null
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
  v_unit   unit_of_measure;
  v_name   text;
  v_factor numeric;
  v_qty    numeric(12,4);
  v_before numeric(12,4);
  v_id     uuid;
begin
  if v_user is null then
    raise exception 'record_inventory_movement: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'record_inventory_movement: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per modificare il magazzino (ruolo in sola lettura).' using errcode = 'P0050';
  end if;

  if p_movement_type not in ('purchase_receipt', 'waste', 'manual_adjustment', 'initial_stock', 'return_to_supplier') then
    raise exception 'Il movimento % si registra solo dal suo flusso (produzione/vendite), non a mano.', p_movement_type
      using errcode = 'P0051';
  end if;

  select unit, name into v_unit, v_name
  from ingredient_products
  where id = p_ingredient_product_id and organization_id = v_org;
  if v_unit is null then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;

  v_factor := unit_conversion_factor(p_unit, v_unit);
  if v_factor is null then
    raise exception 'Unità % incompatibile con "%" (unità %).', p_unit, v_name, v_unit using errcode = 'P0212';
  end if;
  v_qty := p_quantity_delta * v_factor;
  if v_qty = 0 then
    raise exception 'Quantità nulla: nessun movimento da registrare.' using errcode = 'P0042';
  end if;

  select current_quantity into v_before
  from inventory_levels
  where organization_id = v_org and ingredient_product_id = p_ingredient_product_id
  for update;
  v_before := coalesce(v_before, 0);

  if p_movement_type in ('waste', 'return_to_supplier') and v_before + v_qty < 0 then
    raise exception 'Stock insufficiente per %: disponibili % %, l''operazione ne toglie %. Registra prima un carico o usa la rettifica del magazzino.',
      v_name, v_before, v_unit, abs(v_qty) using errcode = 'P0052';
  end if;

  insert into inventory_movements (
    organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
    reference_type, reference_id, performed_by, qty_before, qty_after, notes
  ) values (
    v_org, p_ingredient_product_id, p_movement_type, v_qty, v_unit,
    case when p_reference_type is not null and p_reference_id is not null then p_reference_type end,
    case when p_reference_type is not null and p_reference_id is not null then p_reference_id end,
    v_user, v_before, v_before + v_qty,
    nullif(concat_ws(' · ', nullif(trim(p_notes), ''),
      case when v_factor <> 1 then format('convertito da %s %s', p_quantity_delta, p_unit) end), '')
  )
  returning id into v_id;

  -- 092: l'uscita scala anche i lotti (per scadenza); la quota senza lotto resta dichiarata
  -- in v_inventory_lot_coverage. Il lotto esplicito passa da record_stock_exit.
  if p_movement_type in ('waste', 'return_to_supplier') and v_qty < 0 then
    perform public.allocate_stock_exit(v_org, p_ingredient_product_id, v_id, abs(v_qty), v_unit, null, false);
  end if;

  return v_id;
end;
$$;
revoke all on function public.record_inventory_movement(uuid, movement_type, numeric, unit_of_measure, text, text, uuid) from public, anon;
grant execute on function public.record_inventory_movement(uuid, movement_type, numeric, unit_of_measure, text, text, uuid) to authenticated;

-- Uscita con chiave, lotto esplicito ed esito dichiarato.
create or replace function public.record_stock_exit(
  p_ingredient_product_id uuid,
  p_kind                  text,                 -- 'waste' | 'return_to_supplier'
  p_quantity              numeric,
  p_unit                  unit_of_measure,
  p_batch_id              uuid default null,
  p_notes                 text default null,
  p_request_key           uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid := public.current_organization_id();
  v_role   org_role;
  v_unit   unit_of_measure;
  v_name   text;
  v_factor numeric;
  v_qty    numeric(12,4);
  v_before numeric(12,4);
  v_id     uuid;
  v_hash   text;
  v_alloc  jsonb;
  v_result jsonb;
begin
  if v_user is null then
    raise exception 'record_stock_exit: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'record_stock_exit: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per modificare il magazzino (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_kind is null or p_kind not in ('waste', 'return_to_supplier') then
    raise exception 'Uscita non valida: scarto o reso al fornitore.' using errcode = 'P0051';
  end if;
  if p_quantity is null or p_quantity = 'NaN'::numeric or p_quantity <= 0 then
    raise exception 'La quantità deve essere positiva.' using errcode = 'P0042';
  end if;

  select unit, name into v_unit, v_name
  from ingredient_products
  where id = p_ingredient_product_id and organization_id = v_org;
  if v_unit is null then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;
  v_factor := unit_conversion_factor(p_unit, v_unit);
  if v_factor is null then
    raise exception 'Unità % incompatibile con "%" (unità %).', p_unit, v_name, v_unit using errcode = 'P0212';
  end if;
  v_qty := p_quantity * v_factor;
  if v_qty <= 0 then
    raise exception 'Quantità nulla: nessun movimento da registrare.' using errcode = 'P0042';
  end if;

  v_hash := md5(p_ingredient_product_id::text || '|' || p_kind || '|' || v_qty::text || '|' || coalesce(p_batch_id::text, '-'));
  v_result := public.command_replay(v_org, p_request_key, 'inventory.exit', v_hash);
  if v_result is not null then
    return v_result;
  end if;

  select current_quantity into v_before
  from inventory_levels
  where organization_id = v_org and ingredient_product_id = p_ingredient_product_id
  for update;
  v_before := coalesce(v_before, 0);
  if v_before - v_qty < 0 then
    raise exception 'Stock insufficiente per %: disponibili % %, l''operazione ne toglie %. Se ne hai di più, registra prima il conteggio.',
      v_name, trim_scale(v_before), v_unit, trim_scale(v_qty) using errcode = 'P0052';
  end if;

  insert into inventory_movements (
    organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
    performed_by, qty_before, qty_after, notes
  ) values (
    v_org, p_ingredient_product_id, p_kind::movement_type, -v_qty, v_unit,
    v_user, v_before, v_before - v_qty,
    nullif(concat_ws(' · ', nullif(trim(p_notes), ''),
      case when v_factor <> 1 then format('convertito da %s %s', p_quantity, p_unit) end), '')
  )
  returning id into v_id;

  v_alloc := public.allocate_stock_exit(v_org, p_ingredient_product_id, v_id, v_qty, v_unit, p_batch_id,
                                        p_kind = 'return_to_supplier');

  v_result := jsonb_build_object(
    'movement_id', v_id, 'kind', p_kind, 'ingredient_product_id', p_ingredient_product_id,
    'quantity', v_qty, 'unit', v_unit, 'qty_before', v_before, 'qty_after', v_before - v_qty,
    'lots', v_alloc -> 'lots', 'untracked_quantity', v_alloc -> 'untracked_quantity');
  perform public.command_store(v_org, p_request_key, 'inventory.exit', v_hash, v_result);
  return v_result;
end;
$$;
revoke all on function public.record_stock_exit(uuid, text, numeric, unit_of_measure, uuid, text, uuid) from public, anon;
grant execute on function public.record_stock_exit(uuid, text, numeric, unit_of_measure, uuid, text, uuid) to authenticated;
comment on function public.record_stock_exit(uuid, text, numeric, unit_of_measure, uuid, text, uuid) is
  'Scarto o reso al fornitore di una materia prima (092): registro e lotti nella stessa transazione, lotto esplicito (P0054 se non basta, P0057 se va indicato), chiave di comando, esito con lotti e quota senza attribuzione.';

-- Registro contro lotti: quello che non torna si vede, non si compensa.
create or replace view public.v_inventory_lot_coverage
with (security_invoker = on) as
select l.organization_id,
       l.ingredient_product_id,
       ip.unit,
       l.current_quantity                                                    as ledger_quantity,
       coalesce(b.lots_quantity, 0)                                          as lots_quantity,
       coalesce(b.expired_quantity, 0)                                       as expired_quantity,
       coalesce(b.open_lots, 0)                                              as open_lots,
       greatest(l.current_quantity - coalesce(b.lots_quantity, 0), 0)        as unattributed_quantity,
       greatest(coalesce(b.lots_quantity, 0) - greatest(l.current_quantity, 0), 0) as lots_excess_quantity
from public.inventory_levels l
join public.ingredient_products ip on ip.id = l.ingredient_product_id
left join lateral (
  select sum(ib.quantity_remaining * public.unit_conversion_factor(ib.unit, ip.unit)) as lots_quantity,
         sum(ib.quantity_remaining * public.unit_conversion_factor(ib.unit, ip.unit))
           filter (where ib.expiry_date < (now() at time zone 'Europe/Rome')::date)    as expired_quantity,
         count(*)::integer                                                              as open_lots
  from public.ingredient_batches ib
  where ib.organization_id = l.organization_id
    and ib.ingredient_product_id = l.ingredient_product_id
    and ib.is_active and ib.quantity_remaining > 0
) b on true;
grant select on public.v_inventory_lot_coverage to authenticated;
comment on view public.v_inventory_lot_coverage is
  'Per ingrediente: registro, somma dei lotti aperti, quota in lotti scaduti, quantità senza lotto e lotti oltre il registro (092).';

-- ── 5) Chiusura del banco: contato, scartato, conservato ─────────────────────
create table if not exists public.counter_counts (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations(id) on delete cascade,
  request_key            uuid not null,
  recipe_id              uuid not null references public.recipes(id) on delete cascade,
  business_date          date not null,
  balance_before         numeric(12,3) not null,
  counted                numeric(12,3) not null check (counted >= 0),
  wasted                 numeric(12,3) not null check (wasted >= 0),
  kept                   numeric(12,3) generated always as (counted - wasted) stored,
  difference             numeric(12,3) not null,
  adjustment_movement_id uuid references public.finished_goods_movements(id) on delete set null,
  waste_movement_id      uuid references public.finished_goods_movements(id) on delete set null,
  performed_by           uuid,
  created_at             timestamptz not null default now(),
  constraint counter_counts_waste_within_count check (wasted <= counted),
  constraint counter_counts_key_uq unique (organization_id, request_key)
);
create index if not exists idx_counter_counts_org_day on public.counter_counts (organization_id, business_date, recipe_id);
alter table public.counter_counts enable row level security;
drop policy if exists counter_counts_select on public.counter_counts;
create policy counter_counts_select on public.counter_counts
  for select to authenticated using (organization_id = public.current_organization_id());
revoke insert, update, delete on public.counter_counts from anon, authenticated;
grant select on public.counter_counts to authenticated;
comment on table public.counter_counts is
  'Rilevazioni del banco (092): contato, scartato, conservato e differenza sul saldo registrato. La differenza è una rettifica di conteggio, non una vendita né uno scarto. Scritta solo da close_counter_batch.';

create or replace function public.close_counter_batch(
  p_lines jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_role     org_role;
  v_line     jsonb;
  v_key      uuid;
  v_recipe   uuid;
  v_qty      numeric;
  v_counted  numeric;
  v_waste    numeric;
  v_diff     numeric;
  v_expected numeric;
  v_balance  numeric;
  v_id       uuid;
  v_adj      uuid;
  v_prev     record;
  v_cc       record;
  v_out      jsonb := '[]'::jsonb;
  v_notes    text := coalesce(nullif(trim(p_notes), ''), 'Chiusura banco');
  v_today    date := (now() at time zone 'Europe/Rome')::date;
begin
  if v_user is null then
    raise exception 'close_counter_batch: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'close_counter_batch: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per registrare l''invenduto (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Nessun prodotto da chiudere.' using errcode = 'P0042';
  end if;
  if jsonb_array_length(p_lines) > 200 then
    raise exception 'Troppi prodotti in una chiusura (massimo 200).' using errcode = 'P0042';
  end if;

  -- ordine stabile dei lock: per prodotto, poi per chiave (077)
  for v_line in
    select value from jsonb_array_elements(p_lines)
    order by value->>'recipe_id', value->>'key'
  loop
    v_key := null; v_recipe := null; v_qty := null; v_expected := null; v_id := null;
    v_counted := null; v_waste := null; v_adj := null;
    begin
      v_key      := (v_line->>'key')::uuid;
      v_recipe   := (v_line->>'recipe_id')::uuid;
      v_expected := (v_line->>'expected_balance')::numeric;

      if v_line ? 'counted' then
        -- ── 092: riga con CONTATO e SCARTATO distinti ─────────────────────────
        v_counted := (v_line->>'counted')::numeric;
        v_waste   := coalesce((v_line->>'waste')::numeric, 0);
        if v_key is null or v_recipe is null or v_counted is null then
          raise exception 'Riga incompleta.' using errcode = 'P0042';
        end if;
        if v_counted = 'NaN'::numeric or v_counted < 0 or v_counted > 100000
           or v_waste = 'NaN'::numeric or v_waste < 0
           or (v_expected is not null and v_expected = 'NaN'::numeric) then
          raise exception 'Conteggio non valido: contato e scartato non possono essere negativi.' using errcode = 'P0042';
        end if;
        if v_waste > v_counted then
          raise exception 'Non puoi scartare % pezzi se ne hai contati %.',
            trim_scale(v_waste), trim_scale(v_counted) using errcode = 'P0058';
        end if;
        if not exists (select 1 from recipes where id = v_recipe and organization_id = v_org) then
          raise exception 'Prodotto non trovato in questa organizzazione.' using errcode = 'P0045';
        end if;

        perform pg_advisory_xact_lock(hashtextextended('counter_close:' || v_org::text || ':' || v_key::text, 0));
        select * into v_cc from counter_counts where organization_id = v_org and request_key = v_key;
        if found then
          if v_cc.recipe_id = v_recipe and v_cc.counted = v_counted and v_cc.wasted = v_waste then
            v_out := v_out || jsonb_build_object(
              'key', v_key, 'recipe_id', v_recipe, 'status', 'replayed', 'movement_id', v_cc.waste_movement_id,
              'counted', v_cc.counted, 'wasted', v_cc.wasted, 'kept', v_cc.kept,
              'difference', v_cc.difference, 'balance_before', v_cc.balance_before);
            continue;
          end if;
          raise exception 'Questa riga è già stata registrata con un conteggio diverso: ricarica la pagina e ricontrolla.'
            using errcode = 'P0052';
        end if;
        if exists (select 1 from finished_goods_movements where organization_id = v_org and request_key = v_key) then
          raise exception 'Questa riga è già stata registrata con un conteggio diverso: ricarica la pagina e ricontrolla.'
            using errcode = 'P0052';
        end if;

        -- Un prodotto senza proiezione non ha una riga da bloccare: si serializza per prodotto.
        perform pg_advisory_xact_lock(hashtextextended('fg_count:' || v_org::text || ':' || v_recipe::text, 0));
        select current_quantity into v_balance
        from finished_goods_levels
        where organization_id = v_org and recipe_id = v_recipe
        for update;
        v_balance := coalesce(v_balance, 0);
        if v_expected is not null and v_balance <> v_expected then
          raise exception 'Il banco di questo prodotto è cambiato dal conteggio (registrato ora: %): ricarica e ricontrolla.',
            trim(to_char(v_balance, 'FM999999990.###'))
            using errcode = 'P0053';
        end if;

        -- Contato ≠ registrato: rettifica di conteggio. Non è una vendita e non è uno scarto.
        v_diff := v_counted - v_balance;
        if v_diff <> 0 then
          insert into finished_goods_movements (
            organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes
          ) values (
            v_org, v_recipe, 'manual_adjustment', v_diff, 'manual', v_user,
            format('Differenza di conteggio a banco: contati %s, registrati %s',
                   trim_scale(v_counted), trim_scale(v_balance))
          )
          returning id into v_adj;
        end if;
        if v_waste > 0 then
          insert into finished_goods_movements (
            organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes, request_key
          ) values (
            v_org, v_recipe, 'waste', -v_waste, 'manual', v_user, v_notes, v_key
          )
          returning id into v_id;
        end if;
        insert into counter_counts (
          organization_id, request_key, recipe_id, business_date, balance_before,
          counted, wasted, difference, adjustment_movement_id, waste_movement_id, performed_by
        ) values (
          v_org, v_key, v_recipe, v_today, v_balance, v_counted, v_waste, v_diff, v_adj, v_id, v_user
        );
        v_out := v_out || jsonb_build_object(
          'key', v_key, 'recipe_id', v_recipe, 'status', 'recorded', 'movement_id', v_id,
          'counted', v_counted, 'wasted', v_waste, 'kept', v_counted - v_waste,
          'difference', v_diff, 'balance_before', v_balance);
        continue;
      end if;

      -- ── 077: riga {quantity} = solo scarto, comportamento invariato ─────────
      v_qty := (v_line->>'quantity')::numeric;
      if v_key is null or v_recipe is null or v_qty is null then
        raise exception 'Riga incompleta.' using errcode = 'P0042';
      end if;
      if v_qty = 'NaN'::numeric or v_qty < 0 or v_qty > 100000
         or (v_expected is not null and v_expected = 'NaN'::numeric) then
        raise exception 'La quantità di invenduto non può essere negativa.' using errcode = 'P0042';
      end if;
      if not exists (select 1 from recipes where id = v_recipe and organization_id = v_org) then
        raise exception 'Prodotto non trovato in questa organizzazione.' using errcode = 'P0045';
      end if;

      perform pg_advisory_xact_lock(hashtextextended('counter_close:' || v_org::text || ':' || v_key::text, 0));
      select id, recipe_id, quantity_delta into v_prev
      from finished_goods_movements
      where organization_id = v_org and request_key = v_key;
      if found then
        if v_prev.recipe_id = v_recipe and -v_prev.quantity_delta = v_qty then
          v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'replayed', 'movement_id', v_prev.id);
          continue;
        end if;
        raise exception 'Questa riga è già stata registrata con un conteggio diverso: ricarica la pagina e ricontrolla.'
          using errcode = 'P0052';
      end if;

      if v_qty = 0 then
        v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'none');
        continue;
      end if;

      select current_quantity into v_balance
      from finished_goods_levels
      where organization_id = v_org and recipe_id = v_recipe
      for update;
      v_balance := coalesce(v_balance, 0);
      if v_expected is not null and v_balance <> v_expected then
        raise exception 'Il banco di questo prodotto è cambiato dal conteggio (registrato ora: %): ricarica e ricontrolla.',
          trim(to_char(v_balance, 'FM999999990.###'))
          using errcode = 'P0053';
      end if;

      insert into finished_goods_movements (
        organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes, request_key
      ) values (
        v_org, v_recipe, 'waste', -v_qty, 'manual', v_user, v_notes, v_key
      )
      returning id into v_id;
      v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'recorded', 'movement_id', v_id);
    exception when others then
      -- la sottotransazione della riga è annullata, le altre restano
      v_out := v_out || jsonb_build_object(
        'key', v_key, 'recipe_id', v_recipe, 'status', 'failed',
        'code', sqlstate,
        'message', case when sqlstate like 'P0%' then sqlerrm else 'Errore nel registrare questa riga.' end
      );
    end;
  end loop;

  return v_out;
end;
$$;
revoke all on function public.close_counter_batch(jsonb, text) from public, anon;
grant execute on function public.close_counter_batch(jsonb, text) to authenticated;
comment on function public.close_counter_batch(jsonb, text) is
  'Fine turno al banco (072 → 077 → 092): una riga per prodotto, ciascuna atomica e ripetibile. Righe {counted, waste}: differenza di conteggio come rettifica, scarto ≤ contato (P0058), conservato = contato − scarto. Righe {quantity}: solo scarto (077).';

-- ── 6) Scarto dei finiti: chiave e quantità scartabile ───────────────────────
drop function if exists public.record_finished_goods_waste(uuid, numeric, text);
create or replace function public.record_finished_goods_waste(
  p_recipe_id   uuid,
  p_quantity    numeric,
  p_notes       text default null,
  p_request_key uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user    uuid := auth.uid();
  v_org     uuid := public.current_organization_id();
  v_role    org_role;
  v_id      uuid;
  v_balance numeric;
  v_name    text;
  v_hash    text;
  v_prev    jsonb;
begin
  if v_user is null then
    raise exception 'record_finished_goods_waste: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'record_finished_goods_waste: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per registrare l''invenduto (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_quantity is null or p_quantity = 'NaN'::numeric or p_quantity <= 0 then
    raise exception 'La quantità di invenduto deve essere positiva.' using errcode = 'P0042';
  end if;
  select name into v_name from recipes where id = p_recipe_id and organization_id = v_org;
  if v_name is null then
    raise exception 'Prodotto non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;

  v_hash := md5(p_recipe_id::text || '|' || trim_scale(p_quantity)::text);
  v_prev := public.command_replay(v_org, p_request_key, 'counter.waste', v_hash);
  if v_prev is not null then
    return (v_prev ->> 'movement_id')::uuid;
  end if;

  -- Quantità scartabile: quello che risulta a banco, letto sotto lock.
  perform pg_advisory_xact_lock(hashtextextended('fg_count:' || v_org::text || ':' || p_recipe_id::text, 0));
  select current_quantity into v_balance
  from finished_goods_levels
  where organization_id = v_org and recipe_id = p_recipe_id
  for update;
  v_balance := coalesce(v_balance, 0);
  if p_quantity > v_balance then
    raise exception 'A banco risultano % pz di %: non posso scartarne %. Se ne hai di più, registra prima quanti ne hai contati.',
      trim_scale(v_balance), v_name, trim_scale(p_quantity) using errcode = 'P0059';
  end if;

  insert into finished_goods_movements (
    organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes
  ) values (
    v_org, p_recipe_id, 'waste', -p_quantity, 'manual', v_user, nullif(trim(p_notes), '')
  )
  returning id into v_id;
  perform public.command_store(v_org, p_request_key, 'counter.waste', v_hash, jsonb_build_object('movement_id', v_id));
  return v_id;
end;
$$;
revoke all on function public.record_finished_goods_waste(uuid, numeric, text, uuid) from public, anon;
grant execute on function public.record_finished_goods_waste(uuid, numeric, text, uuid) to authenticated;
comment on function public.record_finished_goods_waste(uuid, numeric, text, uuid) is
  'Scarto di un prodotto finito (059 → 092): chiave di comando e controllo sotto lock della quantità scartabile (P0059: non più di quanto risulta a banco).';

-- =============================================================================
-- Rollback (manuale): ridefinire post_production_items dalla 066, quick_produce e
-- complete_production_plan dalle 063/074, record_inventory_movement e
-- record_finished_goods_waste dalla 059, close_counter_batch dalla 077 (dopo aver
-- fatto drop delle firme nuove); drop function record_stock_exit, allocate_stock_exit,
-- recipe_production_fingerprint, recipe_fingerprint_for; drop view
-- v_inventory_lot_coverage; drop table counter_counts, inventory_movement_lots
-- (si perdono contato/conservato e l'attribuzione ai lotti di scarti e resi: i
-- movimenti del registro restano).
-- =============================================================================
