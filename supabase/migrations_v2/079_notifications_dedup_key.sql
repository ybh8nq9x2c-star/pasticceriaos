-- =============================================================================
-- 079_notifications_dedup_key.sql — Chiusura P0, P7 (PRE_PUSH_REVIEW, job scadenze: blocca edcce32)
--
-- La Edge Function expiry-alerts deduplicava «una notifica scadenze per org al
-- giorno» leggendo prima di inserire: due avvii contemporanei (ritentativo del
-- gateway, doppio trigger) passavano entrambi il controllo e duplicavano notifica
-- ed email. Ora INSERT-FIRST: `dedup_key` + vincolo univoco (org, chiave); la
-- funzione inserisce con ON CONFLICT DO NOTHING e manda l'email solo se ha
-- inserito lei. Le notifiche senza chiave (tutte le altre) non cambiano: in
-- Postgres i NULL di un vincolo UNIQUE sono distinti.
-- Coordinata con la 071 (target del job in configurazione) e con il
-- CRON_SECRET obbligatorio della funzione (PRODUCTION_ROLLOUT §19).
-- =============================================================================

alter table public.notifications add column if not exists dedup_key text;
alter table public.notifications
  add constraint notifications_dedup_key_len check (dedup_key is null or char_length(dedup_key) <= 100);
alter table public.notifications
  add constraint notifications_org_dedup_key_uq unique (organization_id, dedup_key);

comment on column public.notifications.dedup_key is
  'P7 (079): chiave di deduplica dei job (es. «expiry-alerts:YYYY-MM-DD»). Unica per organizzazione; NULL = notifica normale.';
