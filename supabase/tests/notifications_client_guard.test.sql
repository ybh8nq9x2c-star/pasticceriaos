-- =============================================================================
-- notifications_client_guard.test.sql — Chiusura P0 · round 2, P7 (migration 082).
-- A ruolo `authenticated` (lo stesso confine di PostgREST):
--   1. «segna come letto» (markAllActivityRead) resta possibile;
--   2. dedup_key, titolo, testo, tipo e organizzazione non si cambiano (42501 per il
--      grant di colonna, P0219 dalla guardia), nemmeno con il grant di tabella riaperto;
--   3. nessun INSERT da client;
--   4. il job (service role) inserisce con la chiave e la deduplica tiene;
--   5. controfattuale: senza grant di colonna e guardia, la chiave cambiava.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '82000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'p7r2-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('82000000-0000-0000-0000-00000000000a', 'P7r2 A', 'p7r2-a', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('82000000-0000-0000-0000-00000000000a', '82000000-0000-0000-0000-0000000000a1', 'owner');
insert into notifications (id, organization_id, title, dedup_key) values
  ('82000000-0000-0000-0000-0000000000f1', '82000000-0000-0000-0000-00000000000a', 'Scadenze', 'expiry-alerts:2026-11-28'),
  ('82000000-0000-0000-0000-0000000000f2', '82000000-0000-0000-0000-00000000000a', 'Info', null);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;
create or replace function pg_temp.expect_error(p_sql text, p_states text[], p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = any(p_states) then return; end if;
    raise exception '[%] atteso SQLSTATE %, ottenuto % (%)', p_label, p_states, sqlstate, sqlerrm;
  end;
  raise exception '[%] lo statement doveva fallire con % ma è passato', p_label, p_states;
end; $$;

select pg_temp.act_as('82000000-0000-0000-0000-0000000000a1');
-- 1. segna come letto: stessa query di markAllActivityRead
update notifications set read = true where organization_id = '82000000-0000-0000-0000-00000000000a' and read = false;
-- 2. colonne del sistema
select pg_temp.expect_error($q$update notifications set dedup_key = 'x' where id = '82000000-0000-0000-0000-0000000000f1'$q$, array['42501','P0219'], '082-2a dedup_key da client');
select pg_temp.expect_error($q$update notifications set dedup_key = null where id = '82000000-0000-0000-0000-0000000000f1'$q$, array['42501','P0219'], '082-2b azzerare la chiave');
select pg_temp.expect_error($q$update notifications set title = 'Falso' where id = '82000000-0000-0000-0000-0000000000f2'$q$, array['42501','P0219'], '082-2c titolo da client');
select pg_temp.expect_error($q$update notifications set read = false, message = 'x' where id = '82000000-0000-0000-0000-0000000000f2'$q$, array['42501','P0219'], '082-2d read insieme ad altro');
-- 3. niente insert
select pg_temp.expect_error($q$insert into notifications (organization_id, title, dedup_key) values ('82000000-0000-0000-0000-00000000000a', 'X', 'expiry-alerts:2026-11-29')$q$, array['42501','P0219'], '082-3 insert da client');
reset role;
do $$ begin
  if (select count(*) from notifications where organization_id = '82000000-0000-0000-0000-00000000000a' and read) <> 2 then
    raise exception '[082-1] «segna come letto» non applicato';
  end if;
  if (select dedup_key from notifications where id = '82000000-0000-0000-0000-0000000000f1') is distinct from 'expiry-alerts:2026-11-28' then
    raise exception '[082-2] la chiave è cambiata';
  end if;
end $$;

-- la guardia tiene anche se il grant di tabella venisse riaperto
grant update on table notifications to authenticated;
select pg_temp.act_as('82000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error($q$update notifications set dedup_key = 'x' where id = '82000000-0000-0000-0000-0000000000f1'$q$, array['P0219'], '082-2e guardia con grant di tabella');
update notifications set read = false where id = '82000000-0000-0000-0000-0000000000f2';
reset role;

-- 4. il job (service role): insert-first con la chiave, la deduplica tiene
set local role service_role;
do $$ declare n int; begin
  insert into notifications (organization_id, title, dedup_key) values ('82000000-0000-0000-0000-00000000000a', 'Scadenze bis', 'expiry-alerts:2026-11-28')
  on conflict (organization_id, dedup_key) do nothing;
  get diagnostics n = row_count;
  assert n = 0, '082-4 il job non deve duplicare la notifica del giorno';
end $$;
reset role;

-- 5. controfattuale: senza la guardia (e con il grant di tabella) la chiave si cambiava, e il job duplicava
alter table notifications disable trigger trg_notifications_client_guard;
select pg_temp.act_as('82000000-0000-0000-0000-0000000000a1');
update notifications set dedup_key = 'manomessa' where id = '82000000-0000-0000-0000-0000000000f1';
reset role;
do $$ declare n int; begin
  insert into notifications (organization_id, title, dedup_key) values ('82000000-0000-0000-0000-00000000000a', 'Scadenze ter', 'expiry-alerts:2026-11-28')
  on conflict (organization_id, dedup_key) do nothing;
  get diagnostics n = row_count;
  assert n = 1, '082-5 controfattuale: senza guardia la deduplica doveva rompersi';
end $$;
alter table notifications enable trigger trg_notifications_client_guard;

select '082 notifications_client_guard: OK' as result;
rollback;
