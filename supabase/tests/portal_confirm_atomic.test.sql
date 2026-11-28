-- =============================================================================
-- portal_confirm_atomic.test.sql — Chiusura P0, P6 (migration 078).
--   1. prima conferma: sent → confirmed, UNO storico, UNA notifica;
--   2. seconda conferma (doppio tap / gara): P0040, nessuno storico né notifica in più;
--   3. ordine di un'altra pasticceria o di un altro fornitore: P0044, nessuna scrittura;
--   4. authenticated e anon non possono chiamarla (solo service role).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '78000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'p6-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('78000000-0000-0000-0000-00000000000a', 'P6 Org', 'p6-org', 'customer'),
  ('78000000-0000-0000-0000-00000000000b', 'P6 Altra', 'p6-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000000a1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('78000000-0000-0000-0000-0000000005a1', '78000000-0000-0000-0000-00000000000a', 'Molino P6', 'p6@test.local'),
  ('78000000-0000-0000-0000-0000000005a2', '78000000-0000-0000-0000-00000000000a', 'Latteria P6', 'p6b@test.local');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('78000000-0000-0000-0000-0000000009a1', '78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000005a1', 'sent', current_date, now(), '78000000-0000-0000-0000-0000000000a1');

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

set local role service_role;
-- 3. altra pasticceria / altro fornitore
select pg_temp.expect_error($q$select public.portal_confirm_order('78000000-0000-0000-0000-00000000000b', '78000000-0000-0000-0000-0000000005a1', '78000000-0000-0000-0000-0000000009a1', 'X')$q$, array['P0044'], '078-3a altra pasticceria');
select pg_temp.expect_error($q$select public.portal_confirm_order('78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000005a2', '78000000-0000-0000-0000-0000000009a1', 'X')$q$, array['P0044'], '078-3b altro fornitore');
-- 1. prima conferma
select public.portal_confirm_order('78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000005a1', '78000000-0000-0000-0000-0000000009a1', 'Molino P6');
-- 2. seconda conferma
select pg_temp.expect_error($q$select public.portal_confirm_order('78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000005a1', '78000000-0000-0000-0000-0000000009a1', 'Molino P6')$q$, array['P0040'], '078-2 doppia conferma');
reset role;

do $$ begin
  if (select status from purchase_orders where id = '78000000-0000-0000-0000-0000000009a1') <> 'confirmed' then
    raise exception '[078-1a] stato non confermato';
  end if;
  if (select count(*) from order_status_history where purchase_order_id = '78000000-0000-0000-0000-0000000009a1' and to_status = 'confirmed') <> 1 then
    raise exception '[078-1b] storico duplicato o assente';
  end if;
  if (select count(*) from notifications where organization_id = '78000000-0000-0000-0000-00000000000a' and href = '/orders/78000000-0000-0000-0000-0000000009a1') <> 1 then
    raise exception '[078-1c] notifica duplicata o assente';
  end if;
end $$;

-- 4. solo service role
set local role authenticated;
select pg_temp.expect_error($q$select public.portal_confirm_order('78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000005a1', '78000000-0000-0000-0000-0000000009a1', 'X')$q$, array['42501'], '078-4a authenticated');
reset role;
set local role anon;
select pg_temp.expect_error($q$select public.portal_confirm_order('78000000-0000-0000-0000-00000000000a', '78000000-0000-0000-0000-0000000005a1', '78000000-0000-0000-0000-0000000009a1', 'X')$q$, array['42501'], '078-4b anon');
reset role;

select '078 portal_confirm_atomic: OK' as result;
rollback;
