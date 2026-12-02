-- =============================================================================
-- 088_whatsapp_channel_down.sql — rollback MANUALE della 088 (mai in avanti:
-- '!exclude' in CHAIN). Toglie trigger, RPC e tabelle del canale WhatsApp.
-- Nessun dato di dominio dipende da questi oggetti: piani, ordini, ricevimenti
-- e movimenti creati dal canale restano dove sono, come se fossero nati dal sito.
-- Prima di eseguirlo: spegnere il canale nell'app (variabili WHATSAPP_* assenti).
-- =============================================================================
begin;

drop function if exists public.whatsapp_link_claim(text, text, text, text, text);
drop function if exists public.whatsapp_link_status();
drop function if exists public.whatsapp_link_revoke();
drop function if exists public.whatsapp_link_start(text);

drop table if exists public.whatsapp_proposals;
drop table if exists public.whatsapp_ai_calls;
drop table if exists public.whatsapp_events;
drop table if exists public.whatsapp_links;

drop trigger if exists trg_whatsapp_forbid_threshold on public.inventory_levels;
drop trigger if exists trg_whatsapp_forbid_suppliers on public.suppliers;
do $$
declare t text;
begin
  foreach t in array array[
    'organizations', 'org_members', 'pos_configs', 'product_mappings',
    'supplier_connection_keys', 'supplier_customer_connections',
    'production_template_items', 'supplier_price_list', 'scheduled_job_targets'
  ] loop
    execute format('drop trigger if exists trg_whatsapp_forbid_settings on public.%I', t);
  end loop;
end $$;

drop function if exists public.fn_whatsapp_forbid_threshold();
drop function if exists public.fn_whatsapp_forbid_settings();
drop function if exists public.fn_whatsapp_forbid_suppliers();
drop function if exists public.request_channel();

commit;
