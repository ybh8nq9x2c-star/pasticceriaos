-- =============================================================================
-- 101_web_agent_channel_down.sql — ritorno della 100. Mai in avanti.
-- Il codice che apre la chat dell'agente nel sito va tolto PRIMA di questo ritorno. I collegamenti `web`
-- si chiudono (le loro proposte aperte vengono revocate da `whatsapp_close_links`, 095) e poi si eliminano
-- con i loro eventi di conversazione (`whatsapp_events.link_id` → null per le righe che restano): sono
-- conversazioni, non fatti. Ciò che è stato confermato resta nei registri di dominio. Il bucket
-- `agent-media` non si elimina da SQL (gli oggetti vanno tolti prima dalla console o dall'API di storage).
-- =============================================================================

select public.whatsapp_close_links(
  array(select id from public.whatsapp_links where channel = 'web' and status = 'active'), 'replaced');
delete from public.whatsapp_events where link_id in (select id from public.whatsapp_links where channel = 'web');
delete from public.whatsapp_links where channel = 'web';

alter table public.whatsapp_links drop constraint if exists whatsapp_links_channel_identity;
alter table public.whatsapp_links add constraint whatsapp_links_channel_identity check (
  (channel = 'telegram' and wa_phone is null and (wa_user_id is null or wa_user_id ~ '^telegram:[1-9][0-9]*$'))
  or (channel = 'whatsapp' and (wa_user_id is null or wa_user_id !~ '^telegram:'))
);
alter table public.whatsapp_links drop constraint if exists whatsapp_links_channel_check;
alter table public.whatsapp_links add constraint whatsapp_links_channel_check
  check (channel in ('whatsapp', 'telegram'));
comment on column public.whatsapp_links.channel is
  'Canale del collegamento (095): whatsapp = prodotto; telegram = banco di prova locale. Una persona, un collegamento aperto per canale.';
