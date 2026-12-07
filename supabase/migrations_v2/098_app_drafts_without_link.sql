-- =============================================================================
-- 098_app_drafts_without_link.sql — bozze nate nell'app (turno del forno, punto 3).
--
-- Una proposta del registro (`whatsapp_proposals`, 088) ha già proprietario, organizzazione, revisione,
-- scadenza ed esito: è la bozza che app e chat condividono. Finora nasceva solo in una chat (`link_id`
-- obbligatorio): una simulazione aperta nell'app non aveva riga e non si poteva riprendere in Telegram.
-- Qui `link_id` diventa facoltativo, SOLO per le proposte di scrittura (una scelta o una domanda vivono
-- solo in una chat).
--
-- Accesso invariato: la tabella resta del service role (088). Il sito legge e scrive dal server con il
-- controllo esplicito di persona e organizzazione (`modules/whatsapp/site*.ts`); la chat lega una bozza
-- senza chat della stessa persona e organizzazione con «riprendi». La chiusura di un collegamento
-- (`whatsapp_close_links`, 095) revoca le proposte legate a quel collegamento, non le bozze ancora senza chat:
-- chi lavora nell'app senza Telegram non perde nulla.
-- Additiva: tutte le righe esistenti hanno un collegamento. Ritorno: 098_app_drafts_without_link_down.sql.
-- =============================================================================

alter table public.whatsapp_proposals alter column link_id drop not null;

alter table public.whatsapp_proposals drop constraint if exists whatsapp_proposals_app_draft_write;
alter table public.whatsapp_proposals add constraint whatsapp_proposals_app_draft_write
  check (link_id is not null or kind = 'write');

-- Le bozze di una persona ancora senza chat: «riprendi» e la coda del sito le cercano così.
create index if not exists whatsapp_proposals_app_drafts
  on public.whatsapp_proposals (user_id, organization_id, created_at desc)
  where link_id is null;

comment on column public.whatsapp_proposals.link_id is
  'Chat in cui vive la proposta (088). NULL = bozza nata nell''app (098): solo scritture; «riprendi» la lega alla chat di chi l''ha aperta.';
