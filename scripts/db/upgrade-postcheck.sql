-- =============================================================================
-- scripts/db/upgrade-postcheck.sql — dopo 058→079 sui dati di upgrade-baseline.sql.
-- Ogni controllo fallisce con un messaggio; nessuna scrittura.
-- =============================================================================
do $$
declare n int; v numeric;
begin
  -- 069/070: backfill e proiezione
  select count(*) into n from ingredient_products where unit_price is not null
    and not exists (select 1 from ingredient_price_events e where e.ingredient_product_id = ingredient_products.id);
  assert n = 0, 'upgrade: prezzi senza evento nel registro: ' || n;
  select unit_price into v from ingredient_products where id = 'b0000000-3333-4000-8000-0000000000a1';
  assert v = 0.92, 'upgrade: proiezione del prezzo cambiata: ' || v;
  assert (select count(*) from ingredient_price_events where source = 'unknown'
          and organization_id = 'b0000000-1111-4000-8000-00000000000a') = 3, 'upgrade: backfill unknown atteso 3';
  -- 061/068/074: ricevimento parziale e righe contabilizzate intatte
  assert (select qty_posted from purchase_receipt_lines where id = 'b0000000-8888-4000-8000-0000000000a1') = 20,
    'upgrade: qty_posted alterato';
  assert (select status from purchase_receipts where id = 'b0000000-7777-4000-8000-0000000000a1') = 'partial',
    'upgrade: stato del ricevimento alterato';
  -- 073: colonne nuove nulle
  assert (select count(*) from purchase_receipts where last_line_id is not null) = 0, 'upgrade: last_line_id non nullo';
  -- 071: target del job dal comando della 034
  assert (select count(*) from scheduled_job_targets where job_name = 'expiry-alerts-daily') = 1, 'upgrade: target del job assente';
  assert (select count(*) from cron.job where jobname = 'expiry-alerts-daily' and command not ilike '%http%') = 1,
    'upgrade: il job contiene ancora un URL';
  -- 074: la riga storica estranea è ancora lì (segnalata in WARNING), non cancellata
  assert (select count(*) from production_plan_items where production_plan_id = 'b0000000-9999-4000-8000-0000000000a2') = 1,
    'upgrade: la riga storica estranea è sparita';
  -- 076/079: vincoli nuovi validati
  select count(*) into n from pg_constraint
   where conname in ('ingredient_price_events_price_not_nan', 'ingredient_products_price_not_nan',
                     'document_line_items_price_not_nan', 'notifications_org_dedup_key_uq') and convalidated;
  assert n = 4, 'upgrade: vincoli 076/079 non validati: ' || n;
  assert (select count(*) from notifications where dedup_key is null) >= 1, 'upgrade: notifiche storiche perse';
  -- 080: la riga storica contabilizzata resta com'è (prodotto e unità), la guardia vale per i cambi futuri
  assert (select count(*) from pg_trigger where tgname in ('trg_receipt_line_posted_identity_guard',
          'trg_plan_item_client_write_guard', 'trg_plan_client_write_guard')) = 3, 'upgrade: guardie 080 assenti';
  -- 081: le bozze esistenti (se ci sono) restano, senza scrittore né sequenza
  assert (select count(*) from work_drafts where writer_id is not null or seq is not null) = 0, 'upgrade: ordine bozze inventato';
  assert not has_table_privilege('authenticated', 'public.work_draft_discards', 'select'), 'upgrade: lapidi leggibili dal client';
  -- 082: dal client solo «letta» sulle notifiche
  assert has_column_privilege('authenticated', 'public.notifications', 'read', 'update')
     and not has_column_privilege('authenticated', 'public.notifications', 'dedup_key', 'update')
     and not has_table_privilege('authenticated', 'public.notifications', 'insert'), 'upgrade: grant 082 non applicate';
  -- 083: la vista della chiusura vede lo stesso saldo della proiezione
  assert (select balance from v_counter_close_snapshot where sellable_product_id = 'b0000000-4444-4000-8000-0000000000a1'
          and business_date = (now() at time zone 'Europe/Rome')::date) = 40, 'upgrade: saldo della vista 083 diverso';
  -- banco: proiezione invariata
  assert (select current_quantity from finished_goods_levels where recipe_id = 'b0000000-4444-4000-8000-0000000000a1') = 40,
    'upgrade: saldo banco cambiato';
end $$;
select 'UPGRADE POSTCHECK OK' as result;
