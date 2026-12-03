-- =============================================================================
-- reduction_receiving_documents.test.sql — Reduction System R3 (091).
--   1) scansioni di ricevimento: due scansioni fisiche = due incrementi; il retry
--      della stessa (stessa chiave) nessuno; chiave riusata con dati diversi P0281;
--      l'incremento parte dal valore in tabella, non da quello letto dall'app;
--      colli nuovi dello stesso prodotto+lotto finiscono su UNA riga; un lotto
--      diverso da quello della riga attesa apre una riga sua sulla stessa riga
--      d'ordine; viewer P0050, altra org P0044, ricevimento chiuso P0040; il
--      registro delle scansioni non si scrive a mano;
--   2) documenti: stesso file (impronta) nella stessa org = un solo documento;
--      provenienza delle righe con valore chiuso e default; prezzo di riga a 8
--      decimali; nuove anomalie di unità e di ricevuto;
--   3) prezzi da fattura: una fattura più vecchia del prezzo corrente non lo
--      cambia (P0280) e non lascia eventi; con richiesta esplicita sì; stessa data
--      = non tardiva; la data di validità è la data FATTURA per gli eventi
--      invoice e la data ORDINE per gli eventi order_receipt.
-- Transazione + ROLLBACK. La concorrenza vera (due connessioni) è provata dal
-- collaudo d'integrazione 13.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '91000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r3-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '91000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'r3-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '91000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'r3-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('91000000-1111-4000-8000-00000000000a', 'R3 Org', 'r3-org', 'customer'),
  ('91000000-1111-4000-8000-00000000000b', 'R3 Altra', 'r3-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('91000000-1111-4000-8000-00000000000a', '91000000-0000-4000-8000-0000000000a1', 'owner'),
  ('91000000-1111-4000-8000-00000000000a', '91000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('91000000-1111-4000-8000-00000000000b', '91000000-0000-4000-8000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('91000000-5555-4000-8000-0000000000a1', '91000000-1111-4000-8000-00000000000a', 'Molino R3', 'molino-r3@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('91000000-2222-4000-8000-0000000000a1', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'Farina R3', 'kg'),
  ('91000000-2222-4000-8000-0000000000a2', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'Burro R3', 'g'),
  ('91000000-2222-4000-8000-0000000000a3', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'Zucchero R3', 'kg'),
  ('91000000-2222-4000-8000-0000000000a4', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'Lievito R3', 'kg'),
  ('91000000-2222-4000-8000-0000000000b1', '91000000-1111-4000-8000-00000000000b', null, 'Farina Altra', 'kg');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('91000000-9999-4000-8000-0000000000a1', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'confirmed', current_date, now(), '91000000-0000-4000-8000-0000000000a1'),
  ('91000000-9999-4000-8000-0000000000a2', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'confirmed', (now() at time zone 'Europe/Rome')::date - 7, now(), '91000000-0000-4000-8000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('91000000-eeee-4000-8000-0000000000a1', '91000000-9999-4000-8000-0000000000a1', '91000000-2222-4000-8000-0000000000a1', 10, 0, 'kg');

-- «Oggi» come lo intende il registro prezzi: il giorno di Roma, non quello del server.
create or replace function pg_temp.today() returns date language sql stable as $$ select (now() at time zone 'Europe/Rome')::date $$;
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

-- ═════════════ 1. scansioni di ricevimento ═══════════════════════════════════
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a1');
create temp table r3 as select public.open_receipt_for_order('91000000-9999-4000-8000-0000000000a1') as rid;
grant select on r3 to authenticated;
create temp table r3_line as select id as lid from purchase_receipt_lines where receipt_id = (select rid from r3) limit 1;
grant select on r3_line to authenticated;

do $$ declare v jsonb; q numeric; n int; v_rid uuid := (select rid from r3); v_lid uuid := (select lid from r3_line); begin
  -- due scansioni fisiche (due chiavi): due incrementi
  v := public.apply_receipt_scan(v_rid, 'scan-0000-0001', jsonb_build_object('kind', 'increment', 'line_id', v_lid, 'qty', 1, 'barcode', '8001'));
  assert (v->>'replayed')::boolean = false and (v->>'line_id')::uuid = v_lid, '091-1a: prima scansione applicata';
  v := public.apply_receipt_scan(v_rid, 'scan-0000-0002', jsonb_build_object('kind', 'increment', 'line_id', v_lid, 'qty', 1, 'barcode', '8001'));
  select qty_received into q from purchase_receipt_lines where id = v_lid;
  assert q = 2, '091-1b: due scansioni fisiche = due incrementi, trovato ' || q;

  -- retry della stessa scansione (stessa chiave): nessun incremento
  v := public.apply_receipt_scan(v_rid, 'scan-0000-0002', jsonb_build_object('kind', 'increment', 'line_id', v_lid, 'qty', 1, 'barcode', '8001'));
  assert (v->>'replayed')::boolean = true and (v->>'line_id')::uuid = v_lid, '091-1c: il retry è riconosciuto';
  select qty_received into q from purchase_receipt_lines where id = v_lid;
  assert q = 2, '091-1d: il retry non incrementa, trovato ' || q;
  select count(*) into n from purchase_receipt_scans where receipt_id = v_rid;
  assert n = 2, '091-1e: una riga di registro per scansione fisica, trovate ' || n;

  -- l'incremento parte dal valore in tabella: l'app aveva letto 2, qualcun altro ha portato la riga a 5
  reset role;
  update purchase_receipt_lines set qty_received = 5 where id = v_lid;
  perform pg_temp.act_as('91000000-0000-4000-8000-0000000000a1');
  perform public.apply_receipt_scan(v_rid, 'scan-0000-0003', jsonb_build_object('kind', 'increment', 'line_id', v_lid, 'qty', 1, 'barcode', '8001'));
  select qty_received into q from purchase_receipt_lines where id = v_lid;
  assert q = 6, '091-1f: incremento atomico sul valore corrente (5 + 1), trovato ' || q;

  -- senza chiave (chiamante storico) ogni chiamata incrementa: non c'è nulla da riconoscere
  perform public.apply_receipt_scan(v_rid, null, jsonb_build_object('kind', 'increment', 'line_id', v_lid, 'qty', 1));
  select qty_received into q from purchase_receipt_lines where id = v_lid;
  assert q = 7, '091-1g: senza chiave incrementa, trovato ' || q;
end $$;

select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0002', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 3, 'barcode', '8001'))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0281'], '091-1h chiave riusata con quantità diversa');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0002', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 1, 'barcode', '9999'))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0281'], '091-1i chiave riusata con codice diverso');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'corta', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 1))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0001'], '091-1j chiave troppo corta');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0009', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 0))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0001'], '091-1k quantità zero');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0009', jsonb_build_object('kind', 'sql', 'line_id', %L, 'qty', 1))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0001'], '091-1l piano sconosciuto');
select pg_temp.expect_error(
  format($q$insert into public.purchase_receipt_scans (receipt_id, scan_key, qty, link, created_by) values (%L, 'scan-a-mano-1', 1, 'increment', '91000000-0000-4000-8000-0000000000a1')$q$, (select rid from r3)),
  array['42501'], '091-1m il registro delle scansioni non si scrive a mano');

do $$ declare v jsonb; a uuid; b uuid; q numeric; n int; v_rid uuid := (select rid from r3); v_lid uuid := (select lid from r3_line); begin
  -- due colli NUOVI dello stesso prodotto e lotto: la seconda scansione trova la riga della prima
  v := public.apply_receipt_scan(v_rid, 'scan-0000-0010', jsonb_build_object('kind', 'new_line', 'product_id', '91000000-2222-4000-8000-0000000000a3', 'qty', 1, 'unit', 'kg', 'lot', 'Z1', 'raw_name', 'Zucchero R3', 'barcode', '8003'));
  a := (v->>'line_id')::uuid;
  v := public.apply_receipt_scan(v_rid, 'scan-0000-0011', jsonb_build_object('kind', 'new_line', 'product_id', '91000000-2222-4000-8000-0000000000a3', 'qty', 1, 'unit', 'kg', 'lot', 'Z1', 'raw_name', 'Zucchero R3', 'barcode', '8003'));
  b := (v->>'line_id')::uuid;
  assert a = b and v->>'link' = 'increment', '091-1n: stesso prodotto e lotto = una riga sola (' || a || ' / ' || b || ')';
  select qty_received into q from purchase_receipt_lines where id = a;
  assert q = 2, '091-1o: la riga nuova conta entrambi i colli, trovato ' || q;

  -- la riga attesa prende il lotto A; un collo del lotto B apre una riga sua sulla STESSA riga d'ordine
  perform public.apply_receipt_scan(v_rid, 'scan-0000-0020', jsonb_build_object('kind', 'attach_to_expected', 'line_id', v_lid, 'qty', 1, 'lot', 'A'));
  assert (select lot_number from purchase_receipt_lines where id = v_lid) = 'A', '091-1p: lotto annotato sulla riga attesa';
  v := public.apply_receipt_scan(v_rid, 'scan-0000-0021', jsonb_build_object('kind', 'attach_to_expected', 'line_id', v_lid, 'qty', 2, 'lot', 'B'));
  assert (v->>'line_id')::uuid <> v_lid and v->>'link' = 'new_lot_same_line', '091-1q: lotto diverso = riga di lotto nuova';
  select count(*) into n from purchase_receipt_lines
   where receipt_id = v_rid and order_line_item_id = '91000000-eeee-4000-8000-0000000000a1';
  assert n = 2, '091-1r: due righe di lotto sulla stessa riga d''ordine, trovate ' || n;
  assert (select lot_number from purchase_receipt_lines where id = v_lid) = 'A', '091-1s: il lotto A non è stato sovrascritto';
end $$;

-- prodotto di un'altra organizzazione: rifiutato
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0030', jsonb_build_object('kind', 'new_line', 'product_id', '91000000-2222-4000-8000-0000000000b1', 'qty', 1, 'unit', 'kg'))$q$, (select rid from r3)),
  array['P0044'], '091-1t prodotto di un''altra organizzazione');

-- viewer: nessuna scrittura
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0040', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 1))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0050'], '091-1u il viewer non scansiona');
do $$ begin
  assert (select count(*) from purchase_receipt_scans where receipt_id = (select rid from r3)) > 0, '091-1v: il viewer LEGGE il registro delle scansioni della propria organizzazione';
end $$;
-- altra organizzazione: il ricevimento non esiste, il registro è vuoto
select pg_temp.act_as('91000000-0000-4000-8000-0000000000b1');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0041', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 1))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0044'], '091-1w altra organizzazione');
do $$ begin
  assert (select count(*) from purchase_receipt_scans) = 0, '091-1x: un''altra organizzazione non vede le scansioni';
end $$;

-- ricevimento annullato: non più modificabile
reset role;
update purchase_receipts set status = 'cancelled' where id = (select rid from r3);
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(
  format($q$select public.apply_receipt_scan(%L, 'scan-0000-0050', jsonb_build_object('kind', 'increment', 'line_id', %L, 'qty', 1))$q$, (select rid from r3), (select lid from r3_line)),
  array['P0040'], '091-1y ricevimento non più aperto');

-- ═════════════ 2. documenti: identità, provenienza, precisione ═══════════════
reset role;
insert into commercial_documents (id, organization_id, supplier_id, document_type, document_status, document_number, document_date, content_sha256, reading_coverage) values
  ('91000000-dddd-4000-8000-0000000000a1', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'delivery_note', 'received', 'DDT-1', current_date,
   repeat('a', 64), 'complete');
select pg_temp.expect_error(
  $q$insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date, content_sha256)
     values ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'DDT-1-bis', current_date, repeat('a', 64))$q$,
  array['23505'], '091-2a stesso file nella stessa organizzazione');
select pg_temp.expect_error(
  $q$insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date, content_sha256)
     values ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'X', current_date, 'non-un-hash')$q$,
  array['23514'], '091-2b impronta malformata');
select pg_temp.expect_error(
  $q$insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date, reading_coverage)
     values ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'X', current_date, 'quasi')$q$,
  array['23514'], '091-2c copertura di lettura fuori dai valori ammessi');
-- stesso file in un'altra organizzazione: è un altro documento; stesso numero e data con file diverso: ammesso (correzione o distinto)
insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date, content_sha256)
  values ('91000000-1111-4000-8000-00000000000b', 'delivery_note', 'received', 'DDT-1', current_date, repeat('a', 64));
insert into commercial_documents (id, organization_id, supplier_id, document_type, document_status, document_number, document_date, content_sha256, twin_document_id, twin_relation) values
  ('91000000-dddd-4000-8000-0000000000a2', '91000000-1111-4000-8000-00000000000a', '91000000-5555-4000-8000-0000000000a1', 'delivery_note', 'received', 'DDT-1', current_date,
   repeat('b', 64), '91000000-dddd-4000-8000-0000000000a1', 'correction');
select pg_temp.expect_error(
  $q$update commercial_documents set twin_relation = 'gemello' where id = '91000000-dddd-4000-8000-0000000000a2'$q$,
  array['23514'], '091-2d relazione fra gemelli fuori dai valori ammessi');
-- senza file (impronta nulla) i documenti restano liberi
insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date) values
  ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'A-MANO-1', current_date),
  ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'A-MANO-2', current_date);

insert into document_line_items (id, document_id, ingredient_product_id, description, quantity, unit, unit_price) values
  ('91000000-ffff-4000-8000-0000000000a1', '91000000-dddd-4000-8000-0000000000a1', '91000000-2222-4000-8000-0000000000a2', 'Burro', 5000, 'g', 0.00045123);
do $$ begin
  assert (select source from document_line_items where id = '91000000-ffff-4000-8000-0000000000a1') = 'operator', '091-2e: provenienza predefinita = operatore';
  assert (select unit_price from document_line_items where id = '91000000-ffff-4000-8000-0000000000a1') = 0.00045123,
    '091-2f: prezzo di riga conservato a 8 decimali, trovato ' || (select unit_price from document_line_items where id = '91000000-ffff-4000-8000-0000000000a1');
end $$;
update document_line_items set source = 'order_copy', price_variance = 0.00000123 where id = '91000000-ffff-4000-8000-0000000000a1';
do $$ begin
  assert (select price_variance from document_line_items where id = '91000000-ffff-4000-8000-0000000000a1') = 0.00000123, '091-2g: differenza di prezzo a 8 decimali';
end $$;
select pg_temp.expect_error(
  $q$update document_line_items set source = 'indovinata' where id = '91000000-ffff-4000-8000-0000000000a1'$q$,
  array['23514'], '091-2h provenienza fuori dai valori ammessi');
insert into document_anomalies (document_id, anomaly_type, description) values
  ('91000000-dddd-4000-8000-0000000000a1', 'unit_mismatch', 'kg contro pezzi'),
  ('91000000-dddd-4000-8000-0000000000a1', 'received_mismatch', 'DDT 6 kg, caricati 5 kg');
select pg_temp.expect_error(
  $q$insert into document_anomalies (document_id, anomaly_type, description) values ('91000000-dddd-4000-8000-0000000000a1', 'altro', 'x')$q$,
  array['23514'], '091-2i tipo di anomalia sconosciuto');

-- il viewer legge i documenti della propria organizzazione, ma non li scrive (policy restrittive)
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a3');
do $$
declare n int;
begin
  assert (select count(*) from commercial_documents where id = '91000000-dddd-4000-8000-0000000000a1') = 1, '091-2j: il viewer LEGGE il documento';
  assert (select count(*) from document_line_items where document_id = '91000000-dddd-4000-8000-0000000000a1') = 1, '091-2k: il viewer LEGGE le righe';
  -- La riga è 'order_copy': segnarla «controllata» farebbe risultare verificato il documento.
  update document_line_items set source = 'operator' where id = '91000000-ffff-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, '091-2l: il viewer non segna controllate le righe copiate (righe toccate: ' || n || ')';
  update commercial_documents set document_status = 'matched' where id = '91000000-dddd-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, '091-2m: il viewer non cambia lo stato di un documento';
  update document_anomalies set resolved = true where document_id = '91000000-dddd-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, '091-2n: il viewer non chiude anomalie';
  delete from document_line_items where id = '91000000-ffff-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, '091-2o: il viewer non cancella righe';
end $$;
select pg_temp.expect_error(
  $q$insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date)
     values ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'VIEWER-1', current_date)$q$,
  array['42501'], '091-2p il viewer non registra documenti');
select pg_temp.expect_error(
  $q$insert into document_line_items (document_id, description, quantity, unit) values ('91000000-dddd-4000-8000-0000000000a1', 'x', 1, 'kg')$q$,
  array['42501'], '091-2q il viewer non aggiunge righe');
select pg_temp.expect_error(
  $q$insert into document_anomalies (document_id, anomaly_type, description) values ('91000000-dddd-4000-8000-0000000000a1', 'unit_mismatch', 'x')$q$,
  array['42501'], '091-2r il viewer non apre anomalie');
-- chi scrive (owner) continua a farlo, con le policy di prima
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a1');
do $$
declare n int;
begin
  update document_line_items set source = 'operator' where id = '91000000-ffff-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 1, '091-2s: l''owner segna controllata la riga copiata';
  insert into commercial_documents (organization_id, document_type, document_status, document_number, document_date)
    values ('91000000-1111-4000-8000-00000000000a', 'delivery_note', 'received', 'OWNER-1', current_date);
  update document_anomalies set resolved = true where document_id = '91000000-dddd-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 2, '091-2t: l''owner chiude le anomalie del proprio documento (toccate: ' || n || ')';
  -- un documento di un'altra organizzazione resta invisibile e intoccabile
  update commercial_documents set document_status = 'matched' where organization_id = '91000000-1111-4000-8000-00000000000b';
  get diagnostics n = row_count;
  assert n = 0, '091-2u: nessuna scrittura sui documenti di un''altra organizzazione';
end $$;
reset role;

-- ═════════════ 3. prezzi da fattura: regola temporale ════════════════════════
-- Farina: prezzo a mano registrato OGGI. Zucchero: nessun prezzo. Lievito: prezzo da ordine di 7 giorni fa.
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a1');
select public.record_ingredient_price('91000000-2222-4000-8000-0000000000a1', 1.20, 'kg', 'manual');
reset role;
select public.record_ingredient_price_event(
  '91000000-1111-4000-8000-00000000000a', '91000000-2222-4000-8000-0000000000a4', 4.00, 'kg', 'order_receipt',
  '91000000-9999-4000-8000-0000000000a2', '91000000-0000-4000-8000-0000000000a1', 'Ricezione ordine');
insert into commercial_documents (id, organization_id, document_type, document_status, document_number, document_date) values
  ('91000000-dddd-4000-8000-0000000000c1', '91000000-1111-4000-8000-00000000000a', 'invoice', 'matched', 'FT-VECCHIA', pg_temp.today() - 10),
  ('91000000-dddd-4000-8000-0000000000c2', '91000000-1111-4000-8000-00000000000a', 'invoice', 'matched', 'FT-OGGI',    pg_temp.today()),
  ('91000000-dddd-4000-8000-0000000000c3', '91000000-1111-4000-8000-00000000000a', 'invoice', 'matched', 'FT-MEZZO',   pg_temp.today() - 3);
insert into document_line_items (id, document_id, ingredient_product_id, description, quantity, unit, unit_price) values
  ('91000000-ffff-4000-8000-0000000000c1', '91000000-dddd-4000-8000-0000000000c1', '91000000-2222-4000-8000-0000000000a1', 'Farina',   10, 'kg', 0.95),
  ('91000000-ffff-4000-8000-0000000000c2', '91000000-dddd-4000-8000-0000000000c2', '91000000-2222-4000-8000-0000000000a1', 'Farina',   10, 'kg', 1.25),
  ('91000000-ffff-4000-8000-0000000000c3', '91000000-dddd-4000-8000-0000000000c1', '91000000-2222-4000-8000-0000000000a3', 'Zucchero', 10, 'kg', 0.80),
  ('91000000-ffff-4000-8000-0000000000c4', '91000000-dddd-4000-8000-0000000000c3', '91000000-2222-4000-8000-0000000000a4', 'Lievito',   1, 'kg', 4.20),
  ('91000000-ffff-4000-8000-0000000000c5', '91000000-dddd-4000-8000-0000000000c1', '91000000-2222-4000-8000-0000000000a4', 'Lievito',   1, 'kg', 3.50),
  ('91000000-ffff-4000-8000-0000000000c6', '91000000-dddd-4000-8000-0000000000c3', '91000000-2222-4000-8000-0000000000a1', 'Farina',   10, 'kg', 1.10);

select pg_temp.act_as('91000000-0000-4000-8000-0000000000a1');
do $$ begin
  assert public.ingredient_price_head_date('91000000-2222-4000-8000-0000000000a1') = pg_temp.today(), '091-3a: prezzo a mano → vale dal giorno della registrazione';
  assert public.ingredient_price_head_date('91000000-2222-4000-8000-0000000000a3') is null, '091-3b: nessun prezzo → nessuna data';
  assert public.ingredient_price_head_date('91000000-2222-4000-8000-0000000000a4') = pg_temp.today() - 7, '091-3c: prezzo da ricevimento → vale dalla data dell''ordine, trovato ' || public.ingredient_price_head_date('91000000-2222-4000-8000-0000000000a4');
end $$;

-- fattura di 10 giorni fa contro il prezzo di oggi: non lo cambia e non lascia eventi
select pg_temp.expect_error(
  $q$select public.record_ingredient_price('91000000-2222-4000-8000-0000000000a1', 0.95, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c1')$q$,
  array['P0280'], '091-3d fattura tardiva');
do $$ begin
  assert (select unit_price from ingredient_products where id = '91000000-2222-4000-8000-0000000000a1') = 1.20, '091-3e: il prezzo corrente resta 1,20';
  assert (select count(*) from ingredient_price_events where source = 'invoice' and source_id = '91000000-ffff-4000-8000-0000000000c1') = 0, '091-3f: nessun evento per la fattura tardiva';
end $$;

do $$ declare v uuid; v2 uuid; p numeric; begin
  -- nessun prezzo corrente: la fattura vecchia è comunque la migliore informazione
  perform public.record_ingredient_price('91000000-2222-4000-8000-0000000000a3', 0.80, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c3');
  assert (select unit_price from ingredient_products where id = '91000000-2222-4000-8000-0000000000a3') = 0.80, '091-3g: senza prezzo corrente la fattura vecchia si applica';

  -- prezzo da ordine di 7 giorni fa: la fattura di 3 giorni fa (quella consegna) NON è tardiva
  perform public.record_ingredient_price('91000000-2222-4000-8000-0000000000a4', 4.20, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c4');
  assert (select unit_price from ingredient_products where id = '91000000-2222-4000-8000-0000000000a4') = 4.20, '091-3h: la fattura della consegna aggiorna il prezzo dell''ordine';
  assert public.ingredient_price_head_date('91000000-2222-4000-8000-0000000000a4') = pg_temp.today() - 3, '091-3i: ora il prezzo vale dalla data della fattura';

  -- stessa data del prezzo corrente: non è tardiva
  v := public.record_ingredient_price('91000000-2222-4000-8000-0000000000a1', 1.25, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c2');
  select unit_price into p from ingredient_products where id = '91000000-2222-4000-8000-0000000000a1';
  assert p = 1.25, '091-3j: fattura di oggi applicata, trovato ' || p;
  -- riapplicare la stessa riga: stesso evento, anche se nel frattempo sarebbe «tardiva»
  v2 := public.record_ingredient_price('91000000-2222-4000-8000-0000000000a1', 1.25, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c2');
  assert v2 = v, '091-3k: riga già applicata = stesso evento';
end $$;

-- il prezzo corrente viene da una fattura di oggi: quella di 3 giorni fa è tardiva anche se registrata ORA
select pg_temp.expect_error(
  $q$select public.record_ingredient_price('91000000-2222-4000-8000-0000000000a1', 1.10, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c6')$q$,
  array['P0280'], '091-3l fattura più vecchia della fattura corrente');
-- il lievito vale dalla fattura di 3 giorni fa: quella di 10 giorni fa è tardiva
select pg_temp.expect_error(
  $q$select public.record_ingredient_price('91000000-2222-4000-8000-0000000000a4', 3.50, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c5')$q$,
  array['P0280'], '091-3m fattura più vecchia del prezzo da fattura');

do $$ declare p numeric; n int; begin
  -- richiesta esplicita: il prezzo più vecchio si applica, ed è un evento come gli altri
  perform public.record_ingredient_price('91000000-2222-4000-8000-0000000000a1', 0.95, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c1', null, true);
  select unit_price into p from ingredient_products where id = '91000000-2222-4000-8000-0000000000a1';
  assert p = 0.95, '091-3n: con richiesta esplicita il prezzo tardivo si applica, trovato ' || p;
  select count(*) into n from ingredient_price_events where source = 'invoice' and source_id = '91000000-ffff-4000-8000-0000000000c1';
  assert n = 1, '091-3o: un solo evento per la riga, trovati ' || n;
  assert (select count(*) from public.ingredient_price_head_dates(array['91000000-2222-4000-8000-0000000000a1', '91000000-2222-4000-8000-0000000000b1']::uuid[])) = 1,
    '091-3p: le date di testa si leggono solo per i propri ingredienti';
end $$;

-- il viewer non applica prezzi, neppure con richiesta esplicita
select pg_temp.act_as('91000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error(
  $q$select public.record_ingredient_price('91000000-2222-4000-8000-0000000000a4', 3.50, 'kg', 'invoice', '91000000-ffff-4000-8000-0000000000c5', null, true)$q$,
  array['P0050'], '091-3q il viewer non cambia i prezzi');

reset role;
rollback;
