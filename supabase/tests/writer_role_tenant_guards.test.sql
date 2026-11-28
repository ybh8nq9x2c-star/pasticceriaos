-- =============================================================================
-- writer_role_tenant_guards.test.sql — Chiusura P0, P1 (migration 074).
--   A) ogni writer SECURITY DEFINER della coda rifiuta il viewer (P0050);
--   B) oggetti di un'altra organizzazione: errore, nessuna scrittura;
--   C) relazioni tenant: ricetta/prodotto di un'altra org rifiutati (piano, prenotazione,
--      riga di piano, riga di ricevimento) e completamento di un piano con riga estranea;
--   D) ricevimenti, scritture dirette del client: viewer escluso; qty_posted, stato e campi
--      interni immutabili; nessuna modifica a ricevimenti chiusi; le modifiche legittime
--      della bozza passano.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '74000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'p1-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '74000000-0000-0000-0000-0000000000a2', 'authenticated', 'authenticated', 'p1-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '74000000-0000-0000-0000-0000000000a3', 'authenticated', 'authenticated', 'p1-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '74000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated', 'p1-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('74000000-0000-0000-0000-00000000000a', 'P1 Org A', 'p1-org-a', 'customer'),
  ('74000000-0000-0000-0000-00000000000b', 'P1 Org B', 'p1-org-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('74000000-0000-0000-0000-00000000000a', '74000000-0000-0000-0000-0000000000a1', 'owner'),
  ('74000000-0000-0000-0000-00000000000a', '74000000-0000-0000-0000-0000000000a2', 'viewer'),
  ('74000000-0000-0000-0000-00000000000a', '74000000-0000-0000-0000-0000000000a3', 'baker'),
  ('74000000-0000-0000-0000-00000000000b', '74000000-0000-0000-0000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('74000000-0000-0000-0000-0000000005a1', '74000000-0000-0000-0000-00000000000a', 'Sup A', 'p1a@test.local'),
  ('74000000-0000-0000-0000-0000000005b1', '74000000-0000-0000-0000-00000000000b', 'Sup B', 'p1b@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('74000000-0000-0000-0000-0000000001a1', '74000000-0000-0000-0000-00000000000a', '74000000-0000-0000-0000-0000000005a1', 'Farina A', 'kg'),
  ('74000000-0000-0000-0000-0000000001b1', '74000000-0000-0000-0000-00000000000b', '74000000-0000-0000-0000-0000000005b1', 'Farina B', 'kg');
insert into recipes (id, organization_id, name, base_portions) values
  ('74000000-0000-0000-0000-0000000007a1', '74000000-0000-0000-0000-00000000000a', 'Torta A', 8),
  ('74000000-0000-0000-0000-0000000007b1', '74000000-0000-0000-0000-00000000000b', 'Torta B', 8);

-- oggetti dell'org B (scritti come postgres: la guardia client non si applica)
insert into purchase_receipts (id, organization_id, mode, supplier_id, status, created_by) values
  ('74000000-0000-0000-0000-0000000008b1', '74000000-0000-0000-0000-00000000000b', 'bakery', '74000000-0000-0000-0000-0000000005b1', 'draft', '74000000-0000-0000-0000-0000000000b1');
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('74000000-0000-0000-0000-0000000006b1', '74000000-0000-0000-0000-00000000000b', current_date + 30, 'draft', '74000000-0000-0000-0000-0000000000b1');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, created_by) values
  ('74000000-0000-0000-0000-0000000009b1', '74000000-0000-0000-0000-00000000000b', '74000000-0000-0000-0000-0000000005b1', 'draft', current_date, '74000000-0000-0000-0000-0000000000b1');
-- piano dell'org A (per la relazione tenant)
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('74000000-0000-0000-0000-0000000006a1', '74000000-0000-0000-0000-00000000000a', current_date + 31, 'draft', '74000000-0000-0000-0000-0000000000a1');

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

-- ═══ A) viewer: ogni writer → P0050 ══════════════════════════════════════════
select pg_temp.act_as('74000000-0000-0000-0000-0000000000a2');
select pg_temp.expect_error($q$select public.complete_purchase_receipt('74000000-0000-0000-0000-0000000008a9')$q$, array['P0050'], '074-A1 complete_purchase_receipt');
select pg_temp.expect_error($q$select public.complete_production_plan('74000000-0000-0000-0000-0000000006a1')$q$, array['P0050'], '074-A2 complete_production_plan');
select pg_temp.expect_error($q$select public.save_production_plan(null, current_date + 40, null, '[{"recipe_id":"74000000-0000-0000-0000-0000000007a1","batch_count":1}]'::jsonb)$q$, array['P0050'], '074-A3 save_production_plan (063)');
select pg_temp.expect_error($q$select public.save_production_plan(null, current_date + 41, null, '[{"recipe_id":"74000000-0000-0000-0000-0000000007a1","batch_count":1}]'::jsonb, gen_random_uuid())$q$, array['P0050'], '074-A4 save_production_plan (067)');
select pg_temp.expect_error($q$select public.create_customer_order('Cliente', null, null, current_date + 2, null, null, 0, '[{"recipe_id":"74000000-0000-0000-0000-0000000007a1","quantity":1}]'::jsonb)$q$, array['P0050'], '074-A5 create_customer_order (063)');
select pg_temp.expect_error($q$select public.create_customer_order('Cliente', null, null, current_date + 2, null, null, 0, '[{"recipe_id":"74000000-0000-0000-0000-0000000007a1","quantity":1}]'::jsonb, gen_random_uuid())$q$, array['P0050'], '074-A6 create_customer_order (067)');
select pg_temp.expect_error($q$select * from public.begin_order_dispatch('74000000-0000-0000-0000-0000000009b1', 'email')$q$, array['P0050'], '074-A7 begin_order_dispatch');
select pg_temp.expect_error($q$select public.record_order_dispatch('74000000-0000-0000-0000-0000000009b1', gen_random_uuid(), 'delivered', null)$q$, array['P0050'], '074-A8 record_order_dispatch');
select pg_temp.expect_error($q$select public.receive_marketplace_order(gen_random_uuid())$q$, array['P0050'], '074-A9 receive_marketplace_order');
select pg_temp.expect_error($q$select public.discard_work_draft('production_plan', '')$q$, array['P0050'], '074-A10 discard_work_draft (rilievo 6)');
-- già protetti prima della 074: restano protetti
-- firma effettiva (059): (uuid, numeric, text). Solo P0050: una firma sbagliata (42883) non prova il ruolo.
select pg_temp.expect_error($q$select public.record_finished_goods_waste('74000000-0000-0000-0000-0000000007a1', 1, null)$q$, array['P0050'], '074-A11 record_finished_goods_waste');
reset role;

-- un ruolo operativo (baker) non è bloccato dal controllo: arriva al proprio errore di dominio
select pg_temp.act_as('74000000-0000-0000-0000-0000000000a3');
select pg_temp.expect_error($q$select public.complete_purchase_receipt('74000000-0000-0000-0000-0000000008a9')$q$, array['P0044'], '074-A12 baker non bloccato dal ruolo');
reset role;

-- ═══ B) oggetti di un'altra organizzazione ═══════════════════════════════════
select pg_temp.act_as('74000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error($q$select public.complete_purchase_receipt('74000000-0000-0000-0000-0000000008b1')$q$, array['P0043'], '074-B1 ricevimento di B');
select pg_temp.expect_error($q$select public.complete_production_plan('74000000-0000-0000-0000-0000000006b1')$q$, array['P0043'], '074-B2 piano di B');
select pg_temp.expect_error($q$select public.save_production_plan('74000000-0000-0000-0000-0000000006b1', current_date + 30, 'x', null)$q$, array['P0044'], '074-B3 modifica piano di B');
select pg_temp.expect_error($q$select * from public.begin_order_dispatch('74000000-0000-0000-0000-0000000009b1', 'email')$q$, array['P0044'], '074-B4 invio ordine di B');
select pg_temp.expect_error($q$select public.record_order_dispatch('74000000-0000-0000-0000-0000000009b1', gen_random_uuid(), 'delivered', null)$q$, array['P0044'], '074-B5 esito invio ordine di B');
select pg_temp.expect_error($q$select public.receive_marketplace_order(gen_random_uuid())$q$, array['P0044'], '074-B6 ordine marketplace inesistente');

-- ═══ C) relazioni tenant ═════════════════════════════════════════════════════
select pg_temp.expect_error($q$select public.save_production_plan(null, current_date + 42, null, '[{"recipe_id":"74000000-0000-0000-0000-0000000007b1","batch_count":1}]'::jsonb, gen_random_uuid())$q$, array['P0045'], '074-C1 piano con ricetta di B');
select pg_temp.expect_error($q$select public.create_customer_order('Cliente', null, null, current_date + 2, null, null, 0, '[{"recipe_id":"74000000-0000-0000-0000-0000000007b1","quantity":1}]'::jsonb, gen_random_uuid())$q$, array['P0045'], '074-C2 prenotazione con ricetta di B');
reset role;

-- riga di piano con ricetta di un'altra org: rifiutata anche da scrittura privilegiata
select pg_temp.expect_error($q$insert into production_plan_items (production_plan_id, recipe_id, batch_count) values ('74000000-0000-0000-0000-0000000006a1', '74000000-0000-0000-0000-0000000007b1', 1)$q$, array['P0044'], '074-C3 riga piano A con ricetta B');
-- riga di ricevimento con prodotto di un'altra org (guardia 059, invariata)
insert into purchase_receipts (id, organization_id, mode, supplier_id, status, created_by) values
  ('74000000-0000-0000-0000-0000000008a1', '74000000-0000-0000-0000-00000000000a', 'bakery', '74000000-0000-0000-0000-0000000005a1', 'draft', '74000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error($q$insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_received, unit) values ('74000000-0000-0000-0000-0000000008a1', '74000000-0000-0000-0000-0000000001b1', 'Farina B', 1, 'kg')$q$, array['P0045'], '074-C4 riga ricevimento A con prodotto B');

-- una riga estranea entrata prima della 074 (simulata): il completamento la rifiuta
alter table production_plan_items disable trigger trg_plan_item_recipe_tenant_guard;
insert into production_plan_items (production_plan_id, recipe_id, batch_count) values
  ('74000000-0000-0000-0000-0000000006a1', '74000000-0000-0000-0000-0000000007b1', 1);
alter table production_plan_items enable trigger trg_plan_item_recipe_tenant_guard;
select pg_temp.act_as('74000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error($q$select public.complete_production_plan('74000000-0000-0000-0000-0000000006a1')$q$, array['P0044'], '074-C5 completamento con ricetta di B');
reset role;
do $$ begin
  if (select status from production_plans where id = '74000000-0000-0000-0000-0000000006a1') <> 'draft'
     or exists (select 1 from inventory_movements where reference_id = '74000000-0000-0000-0000-0000000006a1') then
    raise exception '[074-C6] il completamento rifiutato ha scritto qualcosa';
  end if;
end $$;

-- ═══ D) ricevimenti: scritture dirette del client ════════════════════════════
insert into purchase_receipt_lines (id, receipt_id, product_id, raw_product_name, qty_expected, qty_received, unit) values
  ('74000000-0000-0000-0000-00000000c0a1', '74000000-0000-0000-0000-0000000008a1', '74000000-0000-0000-0000-0000000001a1', 'Farina A', 10, 0, 'kg');

select pg_temp.act_as('74000000-0000-0000-0000-0000000000a2');  -- viewer
select pg_temp.expect_error($q$insert into purchase_receipts (organization_id, mode, status, created_by) values ('74000000-0000-0000-0000-00000000000a', 'bakery', 'draft', '74000000-0000-0000-0000-0000000000a2')$q$, array['P0050'], '074-D1 viewer apre un ricevimento');
select pg_temp.expect_error($q$update purchase_receipt_lines set qty_received = 4 where id = '74000000-0000-0000-0000-00000000c0a1'$q$, array['P0050'], '074-D2 viewer modifica una riga');
select pg_temp.expect_error($q$update purchase_receipts set notes = 'x' where id = '74000000-0000-0000-0000-0000000008a1'$q$, array['P0050'], '074-D3 viewer modifica la testata');
reset role;

select pg_temp.act_as('74000000-0000-0000-0000-0000000000a1');  -- owner
-- modifiche legittime della bozza
update purchase_receipt_lines set qty_received = 4, lot_number = 'L-1', expiry_date = current_date + 90, line_status = 'matched'
 where id = '74000000-0000-0000-0000-00000000c0a1';
update purchase_receipts set notes = 'nota', ddt_number = 'DDT-1', last_line_id = '74000000-0000-0000-0000-00000000c0a1', last_line_at = now()
 where id = '74000000-0000-0000-0000-0000000008a1';
-- campi interni e transizioni
select pg_temp.expect_error($q$update purchase_receipt_lines set qty_posted = 4 where id = '74000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '074-D4 qty_posted da client');
select pg_temp.expect_error($q$insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_received, qty_posted, unit) values ('74000000-0000-0000-0000-0000000008a1', '74000000-0000-0000-0000-0000000001a1', 'Farina A', 3, 3, 'kg')$q$, array['P0051'], '074-D5 riga con qty_posted');
select pg_temp.expect_error($q$update purchase_receipts set status = 'completed' where id = '74000000-0000-0000-0000-0000000008a1'$q$, array['P0051'], '074-D6 stato completed da client');
select pg_temp.expect_error($q$update purchase_receipts set organization_id = '74000000-0000-0000-0000-00000000000b' where id = '74000000-0000-0000-0000-0000000008a1'$q$, array['P0051','42501'], '074-D7 spostamento di org');
select pg_temp.expect_error($q$insert into purchase_receipts (organization_id, mode, status, created_by) values ('74000000-0000-0000-0000-00000000000a', 'bakery', 'completed', '74000000-0000-0000-0000-0000000000a1')$q$, array['P0051'], '074-D8 ricevimento nato completato');
select pg_temp.expect_error($q$insert into purchase_receipts (organization_id, mode, status, created_by) values ('74000000-0000-0000-0000-00000000000a', 'bakery', 'draft', '74000000-0000-0000-0000-0000000000a3')$q$, array['P0051'], '074-D9 ricevimento a nome di un altro');

-- conferma (RPC): carica 4 kg, poi la riga non torna indietro e la testata chiusa non si tocca
select public.complete_purchase_receipt('74000000-0000-0000-0000-0000000008a1');
reset role;
do $$ begin
  if (select qty_posted from purchase_receipt_lines where id = '74000000-0000-0000-0000-00000000c0a1') <> 4 then
    raise exception '[074-D10] la conferma non ha contabilizzato 4 kg';
  end if;
end $$;
select pg_temp.act_as('74000000-0000-0000-0000-0000000000a1');
do $$ declare s receipt_status; begin
  select status into s from purchase_receipts where id = '74000000-0000-0000-0000-0000000008a1';
  if s in ('completed', 'cancelled') then
    perform pg_temp.expect_error($q$update purchase_receipt_lines set qty_received = 10 where id = '74000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '074-D11 riga di ricevimento chiuso');
    perform pg_temp.expect_error($q$update purchase_receipts set notes = 'dopo' where id = '74000000-0000-0000-0000-0000000008a1'$q$, array['P0051'], '074-D12 testata chiusa');
  else
    -- parziale: si può ancora ricevere, ma mai sotto il già contabilizzato
    perform pg_temp.expect_error($q$update purchase_receipt_lines set qty_received = 2 where id = '74000000-0000-0000-0000-00000000c0a1'$q$, array['P0051'], '074-D11 sotto il contabilizzato');
    -- eliminare la riga contabilizzata: la policy (solo bozze) non la vede, la guardia la rifiuterebbe
    delete from purchase_receipt_lines where id = '74000000-0000-0000-0000-00000000c0a1';
    if not exists (select 1 from purchase_receipt_lines where id = '74000000-0000-0000-0000-00000000c0a1') then
      raise exception '[074-D12] riga contabilizzata eliminata';
    end if;
  end if;
end $$;
-- annullare una bozza resta possibile
insert into purchase_receipts (id, organization_id, mode, supplier_id, status, created_by) values
  ('74000000-0000-0000-0000-0000000008a2', '74000000-0000-0000-0000-00000000000a', 'bakery', '74000000-0000-0000-0000-0000000005a1', 'draft', '74000000-0000-0000-0000-0000000000a1');
update purchase_receipts set status = 'cancelled' where id = '74000000-0000-0000-0000-0000000008a2';
reset role;
do $$ begin
  if (select status from purchase_receipts where id = '74000000-0000-0000-0000-0000000008a2') <> 'cancelled' then
    raise exception '[074-D13] annullamento della bozza non riuscito';
  end if;
end $$;

select '074 writer_role_tenant_guards: OK' as result;
rollback;
