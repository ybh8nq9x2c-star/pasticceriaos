-- =============================================================================
-- dispatch_retry_nightly_check.test.sql — regressione migration 065.
--   A) retry_order_dispatch: solo sent+failed riparte (nuovo id, pending, history);
--      pending non rispedisce; delivered/manual/draft → P0040; viewer → 42501;
--      altra org → P0044; il nuovo esito si chiude con record_order_dispatch.
--   B) last_reconciliation_check: ultima run, anomalie della SOLA org corrente.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'e5000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'u65-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'e5000000-0000-0000-0000-0000000000a2', 'authenticated', 'authenticated', 'u65-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'e5000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated', 'u65-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('e5000000-0000-0000-0000-00000000000a', 'U65 Org',   'u65-org',   'customer'),
  ('e5000000-0000-0000-0000-00000000000b', 'U65 Altra', 'u65-other', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000000a1', 'owner'),
  ('e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000000a2', 'viewer'),
  ('e5000000-0000-0000-0000-00000000000b', 'e5000000-0000-0000-0000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('e5000000-0000-0000-0000-0000000005a1', 'e5000000-0000-0000-0000-00000000000a', 'Sup U65', 'u65s@test.local');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, created_by, dispatch_outcome, dispatch_id, sent_at) values
  ('e5000000-0000-0000-0000-0000000009f1', 'e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000005a1',
   'sent', current_date, 'e5000000-0000-0000-0000-0000000000a1', 'failed',    'e5000000-0000-0000-0000-00000000d001', now()),
  ('e5000000-0000-0000-0000-0000000009f2', 'e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000005a1',
   'sent', current_date, 'e5000000-0000-0000-0000-0000000000a1', 'pending',   'e5000000-0000-0000-0000-00000000d002', now()),
  ('e5000000-0000-0000-0000-0000000009f3', 'e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000005a1',
   'sent', current_date, 'e5000000-0000-0000-0000-0000000000a1', 'delivered', 'e5000000-0000-0000-0000-00000000d003', now()),
  ('e5000000-0000-0000-0000-0000000009f4', 'e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000005a1',
   'sent', current_date, 'e5000000-0000-0000-0000-0000000000a1', 'manual',    null, now()),
  ('e5000000-0000-0000-0000-0000000009f5', 'e5000000-0000-0000-0000-00000000000a', 'e5000000-0000-0000-0000-0000000005a1',
   'draft', current_date, 'e5000000-0000-0000-0000-0000000000a1', null, null, null);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;
create or replace function pg_temp.expect_error(p_sql text, p_state text, p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = p_state then return; end if;
    raise exception '[%] atteso SQLSTATE %, ottenuto % (%)', p_label, p_state, sqlstate, sqlerrm;
  end;
  raise exception '[%] lo statement doveva fallire con % ma è passato', p_label, p_state;
end; $$;

-- ═══ A) retry_order_dispatch ═════════════════════════════════════════════════
select pg_temp.act_as('e5000000-0000-0000-0000-0000000000a2');  -- viewer
select pg_temp.expect_error(
  $q$select * from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f1')$q$,
  '42501', '065-A1 viewer non può ripetere l''invio');

select pg_temp.act_as('e5000000-0000-0000-0000-0000000000b1');  -- owner di un'altra org
select pg_temp.expect_error(
  $q$select * from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f1')$q$,
  'P0044', '065-A2 ordine di un''altra org');

select pg_temp.act_as('e5000000-0000-0000-0000-0000000000a1');  -- owner
do $$ declare r record; v_out text; v_id uuid; n int; begin
  select * into r from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f1');
  assert r.should_dispatch = true, '065-A3: failed → si rispedisce';
  assert r.dispatch_id <> 'e5000000-0000-0000-0000-00000000d001', '065-A3: nuovo dispatch_id';
  select dispatch_outcome, dispatch_id into v_out, v_id from purchase_orders where id = 'e5000000-0000-0000-0000-0000000009f1';
  assert v_out = 'pending' and v_id = r.dispatch_id, '065-A3: pending con il nuovo id, trovato ' || v_out;
  select count(*) into n from order_status_history
  where purchase_order_id = 'e5000000-0000-0000-0000-0000000009f1' and notes = 'Nuovo tentativo di invio';
  assert n = 1, '065-A3: history del nuovo tentativo, trovate ' || n;

  -- doppio tap: ora è pending → nessuna seconda email, stesso id
  select * into r from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f1');
  assert r.should_dispatch = false and r.dispatch_id = v_id, '065-A4: il doppio tap non rispedisce';

  -- l'esito si chiude con il percorso 063, solo con il nuovo id
  perform public.record_order_dispatch('e5000000-0000-0000-0000-0000000009f1', 'e5000000-0000-0000-0000-00000000d001', 'delivered');
  select dispatch_outcome into v_out from purchase_orders where id = 'e5000000-0000-0000-0000-0000000009f1';
  assert v_out = 'pending', '065-A5: il vecchio id non chiude il nuovo invio, trovato ' || v_out;
  perform public.record_order_dispatch('e5000000-0000-0000-0000-0000000009f1', v_id, 'delivered', 'ok');
  select dispatch_outcome into v_out from purchase_orders where id = 'e5000000-0000-0000-0000-0000000009f1';
  assert v_out = 'delivered', '065-A5: esito del nuovo invio registrato, trovato ' || v_out;
end $$;

do $$ declare r record; begin
  select * into r from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f2');
  assert r.should_dispatch = false and r.dispatch_id = 'e5000000-0000-0000-0000-00000000d002',
    '065-A6: pending non rispedisce e mantiene l''id';
end $$;
select pg_temp.expect_error(
  $q$select * from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f3')$q$,
  'P0040', '065-A7 delivered non si ripete');
select pg_temp.expect_error(
  $q$select * from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f4')$q$,
  'P0040', '065-A7 manual resta «invialo tu»');
select pg_temp.expect_error(
  $q$select * from public.retry_order_dispatch('e5000000-0000-0000-0000-0000000009f5')$q$,
  'P0040', '065-A7 bozza: si usa l''invio normale');

-- ═══ B) last_reconciliation_check ════════════════════════════════════════════
reset role;
delete from reconciliation_runs;
select pg_temp.act_as('e5000000-0000-0000-0000-0000000000a1');
do $$ declare n int; begin
  select count(*) into n from public.last_reconciliation_check();
  assert n = 0, '065-B1: nessuna run → nessuna riga';
end $$;
-- il tenant non legge direttamente reconciliation_runs
do $$ declare n int; begin
  select count(*) into n from reconciliation_runs;
  assert n = 0, '065-B2: reconciliation_runs non leggibile dal tenant';
exception when insufficient_privilege then null;
end $$;

reset role;
insert into reconciliation_runs (ran_at, anomalies, findings) values
  (now() - interval '2 days', 9, '{"raw_ledger_drift":{"e5000000-0000-0000-0000-00000000000a":9}}'::jsonb),
  (now() - interval '3 hours', 7, jsonb_build_object(
    'raw_ledger_drift',       jsonb_build_object('e5000000-0000-0000-0000-00000000000a', 2, 'e5000000-0000-0000-0000-00000000000b', 5),
    'finished_goods_drift',   '{}'::jsonb,
    'movement_unit_mismatch', jsonb_build_object('e5000000-0000-0000-0000-00000000000a', 1),
    'level_unit_mismatch',    '{}'::jsonb,
    'multi_org_users',        0));

select pg_temp.act_as('e5000000-0000-0000-0000-0000000000a1');
do $$ declare r record; begin
  select * into r from public.last_reconciliation_check();
  assert r.ran_at > now() - interval '4 hours', '065-B3: è l''ultima run';
  assert r.org_anomalies = 3, '065-B3: 2+1 anomalie della sola org corrente, trovate ' || r.org_anomalies;
end $$;
select pg_temp.act_as('e5000000-0000-0000-0000-0000000000b1');
do $$ declare r record; begin
  select * into r from public.last_reconciliation_check();
  assert r.org_anomalies = 5, '065-B4: l''altra org vede solo le sue 5, trovate ' || r.org_anomalies;
end $$;

reset role;
do $$ begin raise notice 'dispatch_retry_nightly_check: OK'; end $$;
rollback;
