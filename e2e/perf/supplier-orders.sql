-- =============================================================================
-- e2e/perf/supplier-orders.sql — ordini marketplace SINTETICI per le misure del fornitore (solo stack locale).
-- Aggiunge :n ordini fra il fornitore :sup e la pasticceria :cust (collegamento attivo del seed), 3 righe
-- ciascuno, stati a rotazione (1 su 5 «in attesa»), date scalate di un minuto. Tag nelle note: «perf ordini».
-- L'ultimo inserito (il più vecchio) ha la nota «perf ordini ultimo»: serve a cercarlo in fondo all'elenco.
--   psql -v sup=<uuid> -v cust=<uuid> -v n=1200 -f supplier-orders.sql
-- =============================================================================
\set ON_ERROR_STOP on
begin;
delete from marketplace_orders where supplier_org_id = :'sup' and notes like 'perf ordini%';
with o as (
  insert into marketplace_orders (customer_org_id, supplier_org_id, connection_id, status, notes, submitted_at, created_at)
  select :'cust', :'sup',
         (select id from supplier_customer_connections where supplier_org_id = :'sup' and customer_org_id = :'cust' limit 1),
         (array['submitted','accepted','in_preparation','delivered','cancelled'])[1 + g % 5]::marketplace_order_status,
         case when g = :n then 'perf ordini ultimo' else 'perf ordini' end,
         now() - make_interval(mins => g), now() - make_interval(mins => g)
  from generate_series(1, :n) g returning id)
insert into marketplace_order_lines (order_id, name_snapshot, unit, quantity, unit_price_snapshot, sort_order)
select o.id, format('Voce perf %s', k), 'kg', 2 + k, 3.5, k from o cross join generate_series(0, 2) k;
commit;
