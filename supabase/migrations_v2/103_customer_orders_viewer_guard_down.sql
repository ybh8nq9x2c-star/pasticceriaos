-- =============================================================================
-- 103_customer_orders_viewer_guard_down.sql — ripristino della 103.
-- Toglie i due trigger: si torna alle sole policy 029 (il viewer può di nuovo
-- scrivere direttamente le prenotazioni). L'app resta coerente: il servizio e la
-- pagina rifiutano comunque il viewer. Mai in avanti (CHAIN: !exclude).
-- =============================================================================
drop trigger if exists trg_customer_orders_viewer_guard on public.customer_orders;
drop trigger if exists trg_customer_order_items_viewer_guard on public.customer_order_items;
