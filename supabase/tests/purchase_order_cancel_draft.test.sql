-- =============================================================================
-- purchase_order_cancel_draft.test.sql — migration 086 (D12).
--   1) bozza → cancelled dalla RPC dell'app: ammessa, sent_at resta NULL, storico scritto;
--   2) ordine inviato → cancelled: ammesso, sent_at conservato;
--   3) draft → sent senza sent_at: rifiutato (23514), come prima;
--   4) draft con sent_at valorizzato: rifiutato (23514), come prima;
--   5) controfattuale: con il vincolo della 007 l'annullamento della bozza fallisce;
--   6) conversione: le due chiamate di «Crea ordine condiviso» (place_marketplace_order,
--      poi set_order_status sulla bozza d'origine) lasciano la bozza 'cancelled'.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '86000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'd12-owner@test.local');
insert into organizations (id, name, slug, account_type) values ('86000000-1111-4000-8000-00000000000a', 'D12 Org', 'd12-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('86000000-1111-4000-8000-00000000000a', '86000000-0000-4000-8000-0000000000a1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('86000000-2222-4000-8000-0000000000a1', '86000000-1111-4000-8000-00000000000a', 'Molino D12', 'd12@test.local');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('86000000-5555-4000-8000-0000000000a1', '86000000-1111-4000-8000-00000000000a', '86000000-2222-4000-8000-0000000000a1', 'draft', current_date, null,  '86000000-0000-4000-8000-0000000000a1'),
  ('86000000-5555-4000-8000-0000000000a2', '86000000-1111-4000-8000-00000000000a', '86000000-2222-4000-8000-0000000000a1', 'sent',  current_date, now(), '86000000-0000-4000-8000-0000000000a1'),
  ('86000000-5555-4000-8000-0000000000a3', '86000000-1111-4000-8000-00000000000a', '86000000-2222-4000-8000-0000000000a1', 'draft', current_date, null,  '86000000-0000-4000-8000-0000000000a1'),
  ('86000000-5555-4000-8000-0000000000a4', '86000000-1111-4000-8000-00000000000a', '86000000-2222-4000-8000-0000000000a1', 'draft', current_date, null,  '86000000-0000-4000-8000-0000000000a1'),
  ('86000000-5555-4000-8000-0000000000a5', '86000000-1111-4000-8000-00000000000a', '86000000-2222-4000-8000-0000000000a1', 'draft', current_date, null,  '86000000-0000-4000-8000-0000000000a1');

-- Per la conversione: il fornitore è anche un'organizzazione collegata con un catalogo.
insert into organizations (id, name, slug, account_type) values ('86000000-1111-4000-8000-00000000000b', 'D12 Fornitore', 'd12-supp', 'supplier');
insert into supplier_customer_connections (id, customer_org_id, supplier_org_id, status) values
  ('86000000-3333-4000-8000-0000000000a1', '86000000-1111-4000-8000-00000000000a', '86000000-1111-4000-8000-00000000000b', 'active');
insert into supplier_catalog_items (id, supplier_org_id, name, unit, unit_price, is_active) values
  ('86000000-4444-4000-8000-0000000000a1', '86000000-1111-4000-8000-00000000000b', 'Farina 00', 'kg', 1.50, true);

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

-- 1) e 2) dal percorso dell'app (cancelOrder → set_order_status)
select pg_temp.act_as('86000000-0000-4000-8000-0000000000a1');
select public.set_order_status('86000000-5555-4000-8000-0000000000a1', 'cancelled', 'Annullata in bozza');
select public.set_order_status('86000000-5555-4000-8000-0000000000a2', 'cancelled', 'Annullato dopo l''invio');
reset role;
do $$ begin
  assert (select status = 'cancelled' and sent_at is null from purchase_orders where id = '86000000-5555-4000-8000-0000000000a1'),
    '086-1a la bozza annullata resta senza sent_at';
  assert (select count(*) from order_status_history where purchase_order_id = '86000000-5555-4000-8000-0000000000a1'
          and from_status = 'draft' and to_status = 'cancelled') = 1, '086-1b storico draft → cancelled';
  assert (select status = 'cancelled' and sent_at is not null from purchase_orders where id = '86000000-5555-4000-8000-0000000000a2'),
    '086-2 l''ordine inviato e poi annullato conserva sent_at';
end $$;

-- 3) e 4) il resto del vincolo regge
select pg_temp.expect_error($q$update purchase_orders set status = 'sent' where id = '86000000-5555-4000-8000-0000000000a3'$q$, array['23514'], '086-3 sent senza sent_at');
select pg_temp.expect_error($q$update purchase_orders set status = 'confirmed' where id = '86000000-5555-4000-8000-0000000000a3'$q$, array['23514'], '086-3b confirmed senza sent_at');
select pg_temp.expect_error($q$update purchase_orders set sent_at = now() where id = '86000000-5555-4000-8000-0000000000a3'$q$, array['23514'], '086-4 bozza con sent_at');

-- 5) controfattuale: con il vincolo della 007 la bozza non si annulla
savepoint cf;
alter table purchase_orders drop constraint purchase_orders_sent_at_status_check;
alter table purchase_orders add constraint purchase_orders_sent_at_status_check check (
  (sent_at is null and status = 'draft')
  or (sent_at is not null and status in ('sent', 'confirmed', 'received', 'partial', 'cancelled'))
) not valid;
select pg_temp.act_as('86000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($q$select public.set_order_status('86000000-5555-4000-8000-0000000000a4', 'cancelled', null)$q$, array['23514'], '086-5 con il vincolo 007 l''annullamento della bozza doveva fallire');
rollback to savepoint cf;
select pg_temp.act_as('86000000-0000-4000-8000-0000000000a1');
select public.set_order_status('86000000-5555-4000-8000-0000000000a4', 'cancelled', null);
reset role;

-- 6) conversione bozza → ordine condiviso: stessa sequenza di placeOrderAction
select pg_temp.act_as('86000000-0000-4000-8000-0000000000a1');
do $$
declare v_mkt uuid;
begin
  select public.place_marketplace_order(
    '86000000-3333-4000-8000-0000000000a1',
    '[{"catalog_item_id":"86000000-4444-4000-8000-0000000000a1","quantity":10}]'::jsonb,
    null, 'd12-conv-1'
  ) into v_mkt;
  perform public.set_order_status('86000000-5555-4000-8000-0000000000a5', 'cancelled',
    'Convertita in ordine condiviso ' || left(v_mkt::text, 8) || '.');
  assert (select status = 'submitted' from marketplace_orders where id = v_mkt), '086-6a ordine condiviso creato';
end $$;
reset role;
do $$ begin
  assert (select status = 'cancelled' and sent_at is null from purchase_orders where id = '86000000-5555-4000-8000-0000000000a5'),
    '086-6b dopo la conversione la bozza d''origine è cancelled';
  assert (select count(*) from order_status_history where purchase_order_id = '86000000-5555-4000-8000-0000000000a5'
          and to_status = 'cancelled' and notes like 'Convertita in ordine condiviso%') = 1, '086-6c nota tracciabile nello storico';
end $$;

select '086 purchase_order_cancel_draft: OK' as result;
rollback;
