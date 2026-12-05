-- =============================================================================
-- 097 — Riepiloghi di Analytics e del dettaglio della giornata calcolati nel DB
--
-- Prima (app): Analytics e il riepilogo (dashboard/dettaglio, contatore WhatsApp) scaricavano le
-- righe di v_inventory_stock_full, v_open_orders e v_low_stock_alerts e le contavano o sommavano
-- in JavaScript. PostgREST restituisce al massimo max_rows (1000) righe e tace il resto: con 1001
-- ordini da €10 il totale risultava €10.000 e «1000 ordini».
--
-- Ora: due funzioni restituiscono gli aggregati sull'intero insieme, con le stesse regole delle
-- viste e dell'app. Sono due e non una perché le fonti restano indipendenti come prima: se le
-- scorte non si leggono, gli ordini di Analytics restano disponibili, e viceversa.
--   reporting_stock_overview(org)  → scorte, primi per valore, avvisi;
--   reporting_orders_overview(org) → ordini aperti.
--   - scorte: totale delle righe, senza prezzo (unit_price nullo), valore delle righe con prezzo
--     (saldo × prezzo, saldi negativi compresi), valore positivo, «da riordinare» con la regola di
--     lib/inventory-row-state.ts (saldo ≥ 0, soglia > 0, stato ≠ ok), conteggi per stock_status
--     e i 5 ingredienti di valore positivo più alto (ordine: valore desc, id);
--   - ordini aperti (stessi stati di v_open_orders): conteggio, somma degli importi noti, quanti
--     senza importo, conteggi per stato;
--   - avvisi di scorta (v_low_stock_alerts): esauriti e sotto soglia.
-- SECURITY INVOKER: le viste sono security_invoker e valgono le policy RLS di chi chiama (solo la
-- propria pasticceria; un id di un'altra pasticceria dà insiemi vuoti, mai i suoi dati). Sola
-- lettura, nessun privilegio aggiunto. anon senza execute.
-- Rollback: 097_reporting_overview_down.sql (l'app ricade sulle letture complete a pagine).
-- =============================================================================

create or replace function public.reporting_stock_overview(p_organization_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with s as (
    select ingredient_product_id, ingredient_name, supplier_name, unit, current_quantity, min_threshold,
           stock_status, unit_price,
           case when unit_price is null then null else current_quantity * unit_price end as stock_value
    from   v_inventory_stock_full
    where  organization_id = p_organization_id
  ),
  a as (
    select alert_level from v_low_stock_alerts where organization_id = p_organization_id
  )
  select jsonb_build_object(
    'stock', (select jsonb_build_object(
        'total',          count(*),
        'unpriced',       count(*) filter (where stock_value is null),
        'value_known',    coalesce(sum(stock_value), 0),
        'value_positive', coalesce(sum(stock_value) filter (where stock_value > 0), 0),
        'to_order',       count(*) filter (where current_quantity >= 0 and min_threshold > 0 and stock_status <> 'ok'),
        'by_status',      jsonb_build_object(
                            'ok',           count(*) filter (where stock_status = 'ok'),
                            'low',          count(*) filter (where stock_status = 'low'),
                            'critical',     count(*) filter (where stock_status = 'critical'),
                            'out_of_stock', count(*) filter (where stock_status = 'out_of_stock'))
      ) from s),
    'top_value', (select coalesce(jsonb_agg(jsonb_build_object(
          'ingredient_product_id', t.ingredient_product_id,
          'ingredient_name',       t.ingredient_name,
          'supplier_name',         t.supplier_name,
          'unit',                  t.unit,
          'current_quantity',      t.current_quantity,
          'stock_value',           t.stock_value) order by t.stock_value desc, t.ingredient_product_id), '[]'::jsonb)
      from (select * from s where stock_value > 0 order by stock_value desc, ingredient_product_id limit 5) t),
    'alerts', (select jsonb_build_object(
        'out_of_stock', count(*) filter (where alert_level = 'out_of_stock'),
        'low',          count(*) filter (where alert_level <> 'out_of_stock')
      ) from a)
  );
$$;

create or replace function public.reporting_orders_overview(p_organization_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object('orders', jsonb_build_object(
    'count',         count(*),
    'total_known',   coalesce(sum(total_amount), 0),
    'without_total', count(*) filter (where total_amount is null),
    'by_status',     jsonb_build_object(
                       'draft',     count(*) filter (where status = 'draft'),
                       'sent',      count(*) filter (where status = 'sent'),
                       'confirmed', count(*) filter (where status = 'confirmed'),
                       'partial',   count(*) filter (where status = 'partial'))))
  from v_open_orders
  where organization_id = p_organization_id;
$$;

revoke all on function public.reporting_stock_overview(uuid) from public, anon;
revoke all on function public.reporting_orders_overview(uuid) from public, anon;
grant execute on function public.reporting_stock_overview(uuid) to authenticated;
grant execute on function public.reporting_orders_overview(uuid) to authenticated;
