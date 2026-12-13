-- =============================================================================
-- receipt_lot_lines.test.sql — ADR 006 (migration 068): stato del ricevimento
-- calcolato PER RIGA D'ORDINE quando più righe di lotto evadono la stessa riga
-- d'ordine (stesso order_line_item_id).
--   1) due lotti in UNA conferma (atteso non ridistribuito) ⇒ completed, righe received;
--   2) due lotti in DUE conferme separate (4 su 10, poi 6 su un altro lotto,
--      atteso ridistribuito come fa l'app) ⇒ completed e ordine received
--      — il caso dell'ADR: con la 061 il ricevimento restava 'partial';
--   3) eccedenza sul secondo lotto ⇒ P0046, nessuna scrittura;
--   4) riconferma senza delta ⇒ nessun doppio movimento (qty_posted invariato);
--   5) righe senza ordine invariate (riga per riga), anche dentro un ricevimento d'ordine;
--   6) isolamento org: un'altra org non completa né tocca il ricevimento.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '6a000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'lot-a@test.local'),
  ('00000000-0000-0000-0000-000000000000', '6a000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated', 'lot-b@test.local');
insert into organizations (id, name, slug, account_type) values
  ('6a000000-0000-0000-0000-00000000000a', 'Lot Org A', 'lot-org-a', 'customer'),
  ('6a000000-0000-0000-0000-00000000000b', 'Lot Org B', 'lot-org-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000000a1', 'owner'),
  ('6a000000-0000-0000-0000-00000000000b', '6a000000-0000-0000-0000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('6a000000-0000-0000-0000-0000000005a1', '6a000000-0000-0000-0000-00000000000a', 'Sup Lot', 'lots@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('6a000000-0000-0000-0000-0000000001a1', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'Farina Lot', 'kg'),
  ('6a000000-0000-0000-0000-0000000001a2', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'Panna Lot', 'l');

-- tre ordini da 10 kg di farina (uno per caso 1, 2, 3–4)
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('6a000000-0000-0000-0000-0000000009a1', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'confirmed', current_date, now(), '6a000000-0000-0000-0000-0000000000a1'),
  ('6a000000-0000-0000-0000-0000000009a2', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'confirmed', current_date, now(), '6a000000-0000-0000-0000-0000000000a1'),
  ('6a000000-0000-0000-0000-0000000009a3', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'confirmed', current_date, now(), '6a000000-0000-0000-0000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('6a000000-0000-0000-0000-000000000e01', '6a000000-0000-0000-0000-0000000009a1', '6a000000-0000-0000-0000-0000000001a1', 10, 0, 'kg'),
  ('6a000000-0000-0000-0000-000000000e02', '6a000000-0000-0000-0000-0000000009a2', '6a000000-0000-0000-0000-0000000001a1', 10, 0, 'kg'),
  ('6a000000-0000-0000-0000-000000000e03', '6a000000-0000-0000-0000-0000000009a3', '6a000000-0000-0000-0000-0000000001a1', 10, 0, 'kg');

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

select pg_temp.act_as('6a000000-0000-0000-0000-0000000000a1');

create temp table lr as
select 1 as k, public.open_receipt_for_order('6a000000-0000-0000-0000-0000000009a1') as rid
union all
select 2, public.open_receipt_for_order('6a000000-0000-0000-0000-0000000009a2')
union all
select 3, public.open_receipt_for_order('6a000000-0000-0000-0000-0000000009a3');

-- ═══ 1) due lotti in UNA conferma, atteso NON ridistribuito ══════════════════
-- riga principale: atteso 10, lotto A, ricevuti 4; riga di lotto B (stessa riga
-- d'ordine, atteso null): ricevuti 6. Riga per riga la principale sarebbe 4/10.
update purchase_receipt_lines set qty_received = 4, lot_number = 'A'
where receipt_id = (select rid from lr where k = 1);
insert into purchase_receipt_lines (receipt_id, product_id, order_line_item_id, raw_product_name, qty_received, unit, lot_number, line_status, sort_order)
values ((select rid from lr where k = 1), '6a000000-0000-0000-0000-0000000001a1', '6a000000-0000-0000-0000-000000000e01',
        'Farina Lot (lotto B)', 6, 'kg', 'B', 'matched', 1);
do $$ declare s text; n_rec int; v_po text; begin
  s := public.complete_purchase_receipt((select rid from lr where k = 1))::text;
  select count(*) filter (where line_status = 'received') into n_rec
  from purchase_receipt_lines where receipt_id = (select rid from lr where k = 1);
  select status::text into v_po from purchase_orders where id = '6a000000-0000-0000-0000-0000000009a1';
  assert s = 'completed', 'LOT-1: due lotti in una conferma ⇒ completed, ottenuto ' || s;
  assert n_rec = 2, 'LOT-1: entrambe le righe di lotto received, trovate ' || n_rec;
  assert v_po = 'received', 'LOT-1: ordine received, trovato ' || v_po;
end $$;

-- ═══ 2) due lotti in DUE conferme separate (caso dell'ADR) ═══════════════════
-- conferma 1: 4 su 10 sul lotto A ⇒ partial
update purchase_receipt_lines set qty_received = 4, lot_number = 'A'
where receipt_id = (select rid from lr where k = 2);
do $$ declare s text; ls text; v_po text; begin
  s := public.complete_purchase_receipt((select rid from lr where k = 2))::text;
  select line_status::text into ls from purchase_receipt_lines where receipt_id = (select rid from lr where k = 2);
  select status::text into v_po from purchase_orders where id = '6a000000-0000-0000-0000-0000000009a2';
  assert s = 'partial', 'LOT-2a: 4 su 10 ⇒ partial, ottenuto ' || s;
  assert ls = 'partial', 'LOT-2a: riga principale partial, trovata ' || ls;
  assert v_po = 'partial', 'LOT-2a: ordine partial, trovato ' || v_po;
end $$;
-- conferma 2: il resto (6) arriva sul lotto B; l'app ridistribuisce l'atteso
-- (rebalanceGroupExpected): principale 4, lotto B 6. La principale NON ha delta.
insert into purchase_receipt_lines (receipt_id, product_id, order_line_item_id, raw_product_name, qty_expected, qty_received, unit, lot_number, line_status, sort_order)
values ((select rid from lr where k = 2), '6a000000-0000-0000-0000-0000000001a1', '6a000000-0000-0000-0000-000000000e02',
        'Farina Lot (lotto B)', 6, 6, 'kg', 'B', 'matched', 1);
update purchase_receipt_lines set qty_expected = 4
where receipt_id = (select rid from lr where k = 2) and sort_order = 0;
do $$ declare s text; ls_main text; ls_b text; v_po text; v_lvl numeric; v_sum numeric; v_posted numeric; begin
  s := public.complete_purchase_receipt((select rid from lr where k = 2))::text;
  select line_status::text, qty_posted into ls_main, v_posted from purchase_receipt_lines
  where receipt_id = (select rid from lr where k = 2) and sort_order = 0;
  select line_status::text into ls_b from purchase_receipt_lines
  where receipt_id = (select rid from lr where k = 2) and sort_order = 1;
  select status::text into v_po from purchase_orders where id = '6a000000-0000-0000-0000-0000000009a2';
  select sum(quantity_delta) into v_sum from inventory_movements where reference_id = (select rid from lr where k = 2);
  assert s = 'completed', 'LOT-2b: secondo lotto in una seconda conferma ⇒ completed, ottenuto ' || s;
  assert ls_main = 'received', 'LOT-2b: la riga principale (senza nuovo delta) torna received, trovata ' || ls_main;
  assert ls_b = 'received', 'LOT-2b: riga lotto B received, trovata ' || ls_b;
  assert v_posted = 4, 'LOT-2b: qty_posted della principale invariato (4), trovato ' || v_posted;
  assert v_po = 'received', 'LOT-2b: ordine received, trovato ' || v_po;
  assert v_sum = 10, 'LOT-2b: movimenti del ricevimento = 10 kg, trovato ' || v_sum;
end $$;

-- ═══ 3) eccedenza sul secondo lotto ⇒ P0046, nessuna scrittura ═══════════════
update purchase_receipt_lines set qty_received = 4, lot_number = 'A'
where receipt_id = (select rid from lr where k = 3);
select public.complete_purchase_receipt((select rid from lr where k = 3));
insert into purchase_receipt_lines (receipt_id, product_id, order_line_item_id, raw_product_name, qty_expected, qty_received, unit, lot_number, line_status, sort_order)
values ((select rid from lr where k = 3), '6a000000-0000-0000-0000-0000000001a1', '6a000000-0000-0000-0000-000000000e03',
        'Farina Lot (lotto B)', 6, 7, 'kg', 'B', 'matched', 1);
select pg_temp.expect_error(
  $q$select public.complete_purchase_receipt((select rid from lr where k = 3))$q$, 'P0046', 'LOT-3 eccedenza 4 + 7 su 10');
do $$ declare n int; q numeric; p numeric; s text; begin
  select count(*) into n from inventory_movements where reference_id = (select rid from lr where k = 3);
  select quantity_received into q from order_line_items where id = '6a000000-0000-0000-0000-000000000e03';
  select qty_posted into p from purchase_receipt_lines where receipt_id = (select rid from lr where k = 3) and sort_order = 1;
  select status::text into s from purchase_receipts where id = (select rid from lr where k = 3);
  assert n = 1, 'LOT-3: solo il movimento della prima conferma, trovati ' || n;
  assert q = 4, 'LOT-3: riga d''ordine ferma a 4, trovato ' || q;
  assert p = 0, 'LOT-3: lotto B non contabilizzato, qty_posted ' || p;
  assert s = 'partial', 'LOT-3: ricevimento ancora partial, trovato ' || s;
end $$;

-- ═══ 4) riconferma senza delta ⇒ nessun doppio movimento ═════════════════════
update purchase_receipt_lines set qty_received = 0, qty_expected = null
where receipt_id = (select rid from lr where k = 3) and sort_order = 1;
do $$ declare s text; n int; p numeric; begin
  s := public.complete_purchase_receipt((select rid from lr where k = 3))::text;
  select count(*) into n from inventory_movements where reference_id = (select rid from lr where k = 3);
  select qty_posted into p from purchase_receipt_lines where receipt_id = (select rid from lr where k = 3) and sort_order = 0;
  assert s = 'partial', 'LOT-4: 4 su 10 resta partial, ottenuto ' || s;
  assert n = 1, 'LOT-4: nessun movimento nuovo, trovati ' || n;
  assert p = 4, 'LOT-4: qty_posted invariato (4), trovato ' || p;
end $$;
-- e il resto arriva davvero sul lotto B: completed, totale esatto
update purchase_receipt_lines set qty_received = 6, qty_expected = 6
where receipt_id = (select rid from lr where k = 3) and sort_order = 1;
update purchase_receipt_lines set qty_expected = 4
where receipt_id = (select rid from lr where k = 3) and sort_order = 0;
do $$ declare s text; v_sum numeric; begin
  s := public.complete_purchase_receipt((select rid from lr where k = 3))::text;
  select sum(quantity_delta) into v_sum from inventory_movements where reference_id = (select rid from lr where k = 3);
  assert s = 'completed', 'LOT-4b: completato col lotto B, ottenuto ' || s;
  assert v_sum = 10, 'LOT-4b: movimenti = 10 kg, trovato ' || v_sum;
end $$;

-- ═══ 5) righe senza ordine: riga per riga, come prima ════════════════════════
-- 5a) ricevimento libero: 4 su 10 ⇒ partial (nessun gruppo)
reset role;
insert into purchase_receipts (id, organization_id, mode, supplier_id, status, created_by) values
  ('6a000000-0000-0000-0000-0000000007a1', '6a000000-0000-0000-0000-00000000000a', 'bakery', '6a000000-0000-0000-0000-0000000005a1', 'expected', '6a000000-0000-0000-0000-0000000000a1');
select pg_temp.act_as('6a000000-0000-0000-0000-0000000000a1');
insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_expected, qty_received, unit, line_status, sort_order) values
  ('6a000000-0000-0000-0000-0000000007a1', '6a000000-0000-0000-0000-0000000001a1', 'Farina libera', 10, 4, 'kg', 'matched', 0),
  ('6a000000-0000-0000-0000-0000000007a1', '6a000000-0000-0000-0000-0000000001a1', 'Farina libera (altro lotto)', null, 6, 'kg', 'matched', 1);
do $$ declare s text; ls text; confirmation text; begin
  -- 126: questo carico libero ha lo stesso fornitore e gli stessi 10 kg
  -- degli ordini appena ricevuti. Si deve dichiarare la consegna distinta.
  begin
    perform public.complete_purchase_receipt('6a000000-0000-0000-0000-0000000007a1');
    raise exception 'LOT-5a: mancata verifica del carico libero identico a quello su ordine';
  exception when sqlstate 'P0295' then get stacked diagnostics confirmation = pg_exception_detail;
  end;
  s := public.complete_distinct_receipt('6a000000-0000-0000-0000-0000000007a1',confirmation)::text;
  select line_status::text into ls from purchase_receipt_lines where receipt_id = '6a000000-0000-0000-0000-0000000007a1' and sort_order = 0;
  assert s = 'partial', 'LOT-5a: righe senza ordine NON si sommano: 4 su 10 ⇒ partial, ottenuto ' || s;
  assert ls = 'partial', 'LOT-5a: riga 4/10 partial, trovata ' || ls;
end $$;

-- 5b) dentro un ricevimento d'ordine: riga d'ordine completa, ma una riga non
-- ordinata (panna) con atteso 5 e ricevuti 3 resta partial riga per riga.
reset role;
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('6a000000-0000-0000-0000-0000000009a4', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'confirmed', current_date, now(), '6a000000-0000-0000-0000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('6a000000-0000-0000-0000-000000000e04', '6a000000-0000-0000-0000-0000000009a4', '6a000000-0000-0000-0000-0000000001a1', 2, 0, 'kg');
select pg_temp.act_as('6a000000-0000-0000-0000-0000000000a1');
insert into lr select 5, public.open_receipt_for_order('6a000000-0000-0000-0000-0000000009a4');
update purchase_receipt_lines set qty_received = 2 where receipt_id = (select rid from lr where k = 5);
insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_expected, qty_received, unit, line_status, sort_order)
values ((select rid from lr where k = 5), '6a000000-0000-0000-0000-0000000001a2', 'Panna non ordinata', 5, 3, 'l', 'matched', 9);
do $$ declare s text; ls text; v_po text; begin
  s := public.complete_purchase_receipt((select rid from lr where k = 5))::text;
  select line_status::text into ls from purchase_receipt_lines where receipt_id = (select rid from lr where k = 5) and sort_order = 9;
  select status::text into v_po from purchase_orders where id = '6a000000-0000-0000-0000-0000000009a4';
  assert s = 'partial', 'LOT-5b: la riga non ordinata 3/5 tiene il ricevimento partial, ottenuto ' || s;
  assert ls = 'partial', 'LOT-5b: riga panna partial, trovata ' || ls;
  assert v_po = 'received', 'LOT-5b: l''ordine è evaso dalla farina, trovato ' || v_po;
end $$;

-- ═══ 6) isolamento org ═══════════════════════════════════════════════════════
-- un'altra org (B) non completa il ricevimento di A e non tocca le sue righe.
reset role;
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('6a000000-0000-0000-0000-0000000009a6', '6a000000-0000-0000-0000-00000000000a', '6a000000-0000-0000-0000-0000000005a1', 'confirmed', current_date, now(), '6a000000-0000-0000-0000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('6a000000-0000-0000-0000-000000000e06', '6a000000-0000-0000-0000-0000000009a6', '6a000000-0000-0000-0000-0000000001a1', 10, 0, 'kg');
select pg_temp.act_as('6a000000-0000-0000-0000-0000000000a1');
insert into lr select 6, public.open_receipt_for_order('6a000000-0000-0000-0000-0000000009a6');
update purchase_receipt_lines set qty_received = 4, lot_number = 'A' where receipt_id = (select rid from lr where k = 6);
select public.complete_purchase_receipt((select rid from lr where k = 6));
insert into purchase_receipt_lines (receipt_id, product_id, order_line_item_id, raw_product_name, qty_expected, qty_received, unit, lot_number, line_status, sort_order)
values ((select rid from lr where k = 6), '6a000000-0000-0000-0000-0000000001a1', '6a000000-0000-0000-0000-000000000e06',
        'Farina Lot (lotto B)', 6, 6, 'kg', 'B', 'matched', 1);
update purchase_receipt_lines set qty_expected = 4 where receipt_id = (select rid from lr where k = 6) and sort_order = 0;
create temp table lr6 as select rid from lr where k = 6;
grant select on lr6 to authenticated;

reset role;
select pg_temp.act_as('6a000000-0000-0000-0000-0000000000b1');
select pg_temp.expect_error(
  $q$select public.complete_purchase_receipt((select rid from lr6))$q$, 'P0043', 'LOT-6 org B completa il ricevimento di A');
reset role;
do $$ declare s text; n int; ls text; begin
  select status::text into s from purchase_receipts where id = (select rid from lr6);
  select count(*) into n from inventory_movements where reference_id = (select rid from lr6);
  select line_status::text into ls from purchase_receipt_lines where receipt_id = (select rid from lr6) and sort_order = 0;
  assert s = 'partial', 'LOT-6: il ricevimento di A resta partial, trovato ' || s;
  assert n = 1, 'LOT-6: nessun movimento da org B, trovati ' || n;
  assert ls = 'partial', 'LOT-6: la riga di A non è stata ricalcolata da org B, trovata ' || ls;
end $$;
-- L'organizzazione proprietaria può completarlo. Il totale 4 + 6 adesso
-- coincide con i 10 kg senza ordine di LOT-5a. La seconda conferma deve
-- lasciare intatti i primi 4 kg finché la persona non distingue le consegne.
select pg_temp.act_as('6a000000-0000-0000-0000-0000000000a1');
do $$ declare s text; confirmation text; begin
  begin
    perform public.complete_purchase_receipt((select rid from lr6));
    raise exception 'LOT-6b: mancata verifica dei 10 kg già ricevuti senza ordine';
  exception when sqlstate 'P0295' then get stacked diagnostics confirmation = pg_exception_detail;
  end;
  assert (select sum(quantity_delta)=4 from inventory_movements where reference_id=(select rid from lr6));
  s := public.complete_distinct_receipt((select rid from lr6),confirmation)::text;
  assert (select sum(quantity_delta)=10 from inventory_movements where reference_id=(select rid from lr6));
  assert s = 'completed', 'LOT-6b: org A completa il proprio ricevimento, ottenuto ' || s;
end $$;

reset role;
do $$ begin raise notice 'receipt_lot_lines: OK'; end $$;
rollback;
