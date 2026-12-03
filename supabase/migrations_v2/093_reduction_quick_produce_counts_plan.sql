-- ═════════════════════════════════════════════════════════════════════════════
-- 093 — Reduction System · R5: «ho sfornato» conta fra le infornate del piano
-- ═════════════════════════════════════════════════════════════════════════════
-- Difetto riprodotto dalla giornata simulata (cambio turno): piano del giorno con 2 infornate
-- di Brioche; al mattino «ho sfornato 20 brioche» (1 infornata); la sera «completa il piano».
-- Dalla 063 la rapida SOMMAVA sempre le sue infornate alla riga del piano (2 → 3, 1 registrata):
-- il completamento ne scaricava altre 2. Risultato: 3 infornate di ingredienti e 60 pezzi a
-- banco per 2 infornate fatte. Lo stesso fatto contato due volte, senza che nessuno lo ridica.
--
-- Da qui: le infornate dette contano PRIMA fra quelle previste dal piano e non ancora
-- registrate; solo l'eccedenza allunga il piano. Senza righe previste (o a piano completato)
-- il comportamento è quello di prima. Il rapporto dichiara come è stato contato (`plan_line`).
-- Firma, permessi, chiave di comando, ottenuto e impronta: invariati rispetto alla 092.
-- Solo CREATE OR REPLACE di una funzione: nessun dato toccato, rieseguibile.
-- Rollback: rieseguire la definizione di `quick_produce` della 092.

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
  v_planned integer;   -- infornate della ricetta sul piano PRIMA di questo gesto
  v_posted  integer;   -- di cui già registrate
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

  -- Riga della ricetta. 093: le infornate dette contano PRIMA fra quelle che il piano prevede e
  -- non sono ancora registrate; solo l'eccedenza allunga il piano. Prima (063) si sommavano
  -- sempre: piano da 2, «ho sfornato» 1, completamento = 3 infornate scaricate per 2 fatte.
  select batch_count, posted_batch_count into v_planned, v_posted
  from production_plan_items
  where production_plan_id = v_plan and recipe_id = p_recipe_id
  for update;
  v_planned := coalesce(v_planned, 0);
  v_posted  := coalesce(v_posted, 0);

  insert into production_plan_items (production_plan_id, recipe_id, batch_count, posted_batch_count, notes)
  values (v_plan, p_recipe_id, p_batch_count, p_batch_count, 'Produzione rapida')
  on conflict (production_plan_id, recipe_id) do update
    set posted_batch_count = production_plan_items.posted_batch_count + excluded.batch_count,
        batch_count        = greatest(production_plan_items.batch_count,
                                      production_plan_items.posted_batch_count + excluded.batch_count);

  v_report := public.post_production_items(
    v_org, v_plan, v_user,
    jsonb_build_array(jsonb_build_object(
      'recipe_id', p_recipe_id, 'batches', p_batch_count, 'actual_output', p_actual_output)));
  -- Come è stato contato rispetto al piano: lo dichiarano la ricevuta e il sito.
  v_report := v_report || jsonb_build_object(
    'plan_status', v_status,
    'plan_line', jsonb_build_object(
      'planned_before', v_planned,
      'posted_before',  v_posted,
      'from_plan',      least(p_batch_count, greatest(v_planned - v_posted, 0)),
      'extra',          greatest(p_batch_count - greatest(v_planned - v_posted, 0), 0),
      'remaining',      greatest(v_planned - v_posted - p_batch_count, 0)));
  perform public.command_store(v_org, p_request_key, 'production.quick', v_hash, v_report);
  return v_report;
end;
$$;
revoke all on function public.quick_produce(uuid, integer, date, uuid, numeric, text) from public, anon;
grant execute on function public.quick_produce(uuid, integer, date, uuid, numeric, text) to authenticated;
comment on function public.quick_produce(uuid, integer, date, uuid, numeric, text) is
  'Produzione effettiva sul piano del giorno (063 → 092 → 093): chiave di comando (replay, P0270), ottenuto effettivo, impronta attesa della ricetta (P0274). 093: le infornate contano prima fra quelle previste e non ancora registrate (plan_line nel rapporto); solo l''eccedenza allunga il piano. Il completamento del piano non le riscarica.';
