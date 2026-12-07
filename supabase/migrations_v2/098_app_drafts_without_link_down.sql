-- =============================================================================
-- 098_app_drafts_without_link_down.sql — ritorno della 098. Mai in avanti.
-- Le bozze nate nell'app e mai legate a una chat si eliminano (sono bozze, non fatti: il piano salvato
-- resta in production_plans); poi `link_id` torna obbligatorio. Il codice che crea bozze senza chat
-- va tolto PRIMA di questo ritorno.
-- =============================================================================

delete from public.whatsapp_proposals where link_id is null;
drop index if exists public.whatsapp_proposals_app_drafts;
alter table public.whatsapp_proposals drop constraint if exists whatsapp_proposals_app_draft_write;
alter table public.whatsapp_proposals alter column link_id set not null;
comment on column public.whatsapp_proposals.link_id is null;
