-- =============================================================================
-- 101_web_agent_channel.sql — l'agente del sito è un canale dello stesso motore.
--
-- «Chiedi all'agente» nel sito apre una conversazione con lo stesso motore di Telegram e WhatsApp
-- (`modules/whatsapp/engine.ts`): stessi interpreti, stesso registro, stessa conferma (`settle.ts`).
-- Per il motore una conversazione è un collegamento (`whatsapp_links`): quello del sito ha il canale
-- `web`, nasce dal server con la sessione della persona (nessun codice, nessun numero) e la sua identità
-- è l'utente stesso (`web:<user_id>`). Così eventi, proposte, deduplica, recupero e revoca alla rimozione
-- del membro (trigger della 095) valgono identici, senza tabelle nuove.
--
--   1) `whatsapp_links.channel` ammette `web`; l'identità di un collegamento `web` è solo `web:<user_id>`.
--      Le RPC del collegamento con codice (`channel_link_start / _claim / _revoke`) continuano ad accettare
--      solo `whatsapp` e `telegram`, e un collegamento `web` ha sempre la sua identità (mai «in attesa» senza):
--      non si apre né si prende con un codice.
--   2) Bucket privato `agent-media` per foto, PDF e vocali mandati all'agente dal sito. Nessuna policy:
--      lo legge e lo scrive solo il server (service role), dopo aver verificato sessione e contenuto.
--      Percorso: <organization_id>/<user_id>/<uuid>.<ext>.
--
-- Additiva: nessuna riga esistente cambia. Ritorno: 101_web_agent_channel_down.sql.
-- Ordine di rilascio: questa migrazione PRIMA del codice che apre la chat nel sito.
-- =============================================================================

alter table public.whatsapp_links drop constraint if exists whatsapp_links_channel_check;
alter table public.whatsapp_links add constraint whatsapp_links_channel_check
  check (channel in ('whatsapp', 'telegram', 'web'));

alter table public.whatsapp_links drop constraint if exists whatsapp_links_channel_identity;
alter table public.whatsapp_links add constraint whatsapp_links_channel_identity check (
  (channel = 'telegram' and wa_phone is null and (wa_user_id is null or wa_user_id ~ '^telegram:[1-9][0-9]*$'))
  or (channel = 'whatsapp' and (wa_user_id is null or (wa_user_id !~ '^telegram:' and wa_user_id !~ '^web:')))
  or (channel = 'web' and wa_phone is null and wa_user_id is not null and wa_user_id = 'web:' || user_id::text)
);

comment on column public.whatsapp_links.channel is
  'Canale del collegamento: whatsapp, telegram (095) o web (101: la chat dell''agente nel sito, aperta dal server con la sessione della persona). Una persona, un collegamento aperto per canale.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'agent-media',
  'agent-media',
  false,
  10485760, -- 10MB, come i documenti commerciali (031)
  array['application/pdf','image/jpeg','image/png','image/webp','audio/ogg']
)
on conflict (id) do nothing;
