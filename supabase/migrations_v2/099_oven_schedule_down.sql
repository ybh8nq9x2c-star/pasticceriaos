-- =============================================================================
-- 099_oven_schedule_down.sql — ritorno della 099. Mai in avanti.
-- Elimina funzione e tabelle dei dati del forno (profili per ricetta, forno, occupazioni): sono dati di
-- configurazione del laboratorio, nessun fatto di magazzino o di vendita. Il codice che li legge va tolto PRIMA.
-- =============================================================================

drop function if exists public.save_oven_profile(uuid, jsonb);
drop table if exists public.resource_occupations;
drop table if exists public.recipe_oven_profiles;
drop table if exists public.production_resources;
