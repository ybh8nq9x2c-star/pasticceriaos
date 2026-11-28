-- =============================================================================
-- notifications_dedup.test.sql — Chiusura P0, P7 (migration 079).
--   1. stessa (org, dedup_key) due volte: la seconda non inserisce (ON CONFLICT DO NOTHING);
--   2. un'altra org con la stessa chiave inserisce;
--   3. le notifiche senza chiave non sono deduplicate (NULL distinti).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;
insert into organizations (id, name, slug, account_type) values
  ('79000000-0000-0000-0000-00000000000a', 'P7 A', 'p7-a', 'customer'),
  ('79000000-0000-0000-0000-00000000000b', 'P7 B', 'p7-b', 'customer');
do $$
declare n int;
begin
  insert into notifications (organization_id, title, dedup_key) values ('79000000-0000-0000-0000-00000000000a', 'Scadenze', 'expiry-alerts:2026-11-28')
  on conflict (organization_id, dedup_key) do nothing;
  insert into notifications (organization_id, title, dedup_key) values ('79000000-0000-0000-0000-00000000000a', 'Scadenze bis', 'expiry-alerts:2026-11-28')
  on conflict (organization_id, dedup_key) do nothing;
  get diagnostics n = row_count;
  assert n = 0, '079-1 la seconda notifica dello stesso giorno non deve inserirsi';
  insert into notifications (organization_id, title, dedup_key) values ('79000000-0000-0000-0000-00000000000b', 'Scadenze', 'expiry-alerts:2026-11-28')
  on conflict (organization_id, dedup_key) do nothing;
  get diagnostics n = row_count;
  assert n = 1, '079-2 un''altra org inserisce';
  insert into notifications (organization_id, title) values ('79000000-0000-0000-0000-00000000000a', 'Info 1'), ('79000000-0000-0000-0000-00000000000a', 'Info 2');
  select count(*) into n from notifications where organization_id = '79000000-0000-0000-0000-00000000000a';
  assert n = 3, '079-3 notifiche senza chiave non deduplicate, trovate ' || n;
end $$;
select '079 notifications_dedup: OK' as result;
rollback;
