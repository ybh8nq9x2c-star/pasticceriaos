-- =============================================================================
-- 066_fefo_skip_expired_lots.sql  (V5 — remediation UX, UX_REMEDIATION_REPORT.md)
--
-- L'allocazione FEFO del consumo di produzione (post_production_items, 063)
-- prendeva anche i lotti GIÀ SCADUTI: il primo in ordine di scadenza era proprio
-- quello da buttare, e la tracciabilità diceva «usato il lotto scaduto».
--
-- Ridefinisce SOLO post_production_items (stessa firma, stesso corpo della 063):
--   * i lotti con expiry_date < oggi (giorno Europe/Rome) sono esclusi
--     dall'allocazione automatica; scade oggi = ancora usabile;
--   * l'esito di ogni ingrediente dichiara i lotti scaduti con residuo che NON
--     sono stati usati (expired_lots_skipped) — versione esito 7;
--   * il movimento production_usage resta l'intera quantità (il registro è la
--     fonte di verità dello stock, invariato): la quota non coperta da lotti
--     validi resta in untracked_quantity, come già per lo stock senza lotto.
-- Nessun cambio di firma, nessun grant nuovo: complete_production_plan e
-- quick_produce (063) la chiamano invariati. Il preflight dell'app
-- (modules/production/preflight.ts) applica la stessa regola in lettura.
-- =============================================================================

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
  create temp table if not exists _pp_items (recipe_id uuid, batches integer) on commit drop;
  truncate _pp_items;
  insert into _pp_items
  select (e ->> 'recipe_id')::uuid, (e ->> 'batches')::integer
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e
  where (e ->> 'batches')::integer > 0;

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
  from _pp_items it
  join recipes             r  on r.id = it.recipe_id
  join recipe_ingredients  ri on ri.recipe_id = it.recipe_id
  join ingredient_products ip on ip.id = ri.ingredient_product_id
  where unit_conversion_factor(ri.unit, ip.unit) is null
     or ip.organization_id is distinct from p_org;

  for v_req in
    select ip.id as ingredient_product_id, ip.name, ip.unit,
           sum(ri.quantity * it.batches * unit_conversion_factor(ri.unit, ip.unit)) as qty
    from _pp_items it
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
        -- Scade oggi = ancora usabile. expiry_date è NOT NULL (028).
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

    -- 066: lotti scaduti con residuo, NON usati: dichiarati nell'esito (la quota
    -- corrispondente finisce in untracked_quantity se gli altri lotti non bastano).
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

  insert into finished_goods_movements (
    organization_id, recipe_id, movement_type, quantity_delta,
    reference_type, reference_id, performed_by, notes
  )
  select p_org, it.recipe_id, 'production_output',
         (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric,
         'production_plan', p_plan_id, p_user,
         case when exists (select 1 from jsonb_array_elements(v_skipped) s
                           where (s ->> 'recipe_id')::uuid = it.recipe_id)
              then 'consumo ingredienti INCOMPLETO: righe saltate (vedi esito del piano)' end
  from _pp_items it
  join recipes r on r.id = it.recipe_id
  where (it.batches * coalesce(r.yield_quantity, r.base_portions)) > 0;

  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', it.recipe_id, 'recipe_name', r.name,
           'quantity', (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric,
           'ingredients_complete', not exists (
             select 1 from jsonb_array_elements(v_skipped) s where (s ->> 'recipe_id')::uuid = it.recipe_id)
         ) order by r.name), '[]'::jsonb)
    into v_output
  from _pp_items it
  join recipes r on r.id = it.recipe_id
  where (it.batches * coalesce(r.yield_quantity, r.base_portions)) > 0;

  return jsonb_build_object('version', 7, 'plan_id', p_plan_id, 'posted_at', now(),
                            'consumed', v_consumed, 'skipped', v_skipped, 'output', v_output);
end;
$$;
revoke all on function public.post_production_items(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
comment on function public.post_production_items(uuid, uuid, uuid, jsonb) is
  'Corpo unico di contabilizzazione produzione (063 → 066): FEFO sui soli lotti non scaduti (giorno Europe/Rome), lotti scaduti dichiarati in expired_lots_skipped, righe non scaricabili dichiarate in skipped. Interna (solo RPC definer).';
