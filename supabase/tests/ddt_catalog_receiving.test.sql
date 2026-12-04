-- =============================================================================
-- ddt_catalog_receiving.test.sql — DDT → catalogo → ricevimento (094).
--   1) catalogo vuoto: prodotti nuovi (senza prezzo), collegamenti verificati,
--      righe con documentato ≠ dichiarato arrivato, carico tramite
--      complete_purchase_receipt; «4 colli · KG · 40,0» carica 40 kg;
--      una riga aperta non lascia il ricevimento «completato»;
--   2) chiave di comando: stessa chiave e stessi dati = stesso esito, nessun
--      secondo movimento; stessa chiave e dati diversi = P0270;
--   3) stato visto: ricevimento comparso, quantità già caricate cambiate,
--      riga già presente = P0290 e nessun effetto;
--   4) rettifica al rialzo di una riga: si carica solo la differenza;
--   5) due persone, lo stesso prodotto nuovo: uno solo a catalogo; un nome
--      uguale di un altro fornitore NON è lo stesso prodotto (P0290);
--   6) errore a metà comando: nessun prodotto, collegamento o riga resta;
--   7) solo catalogo: prodotti e collegamenti, nessun ricevimento né movimento;
--   8) con ordine: sessione canonica dell'ordine, riga adottata, ordine evaso;
--      eccedenza oltre il residuo = P0046 e nulla cambia;
--   9) viewer P0050, altra organizzazione P0044/P0290, tabella dei collegamenti
--      non scrivibile a mano, dati del documento sulla riga non riscrivibili;
--  10) allegato su ricevimento chiuso.
-- Transazione + ROLLBACK. La concorrenza vera (due connessioni) è provata dal
-- collaudo d'integrazione 17.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '94000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'ddt-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '94000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'ddt-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '94000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'ddt-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '94000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'ddt-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('94000000-1111-4000-8000-00000000000a', 'DDT Org', 'ddt-org', 'customer'),
  ('94000000-1111-4000-8000-00000000000b', 'DDT Altra', 'ddt-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('94000000-1111-4000-8000-00000000000a', '94000000-0000-4000-8000-0000000000a1', 'owner'),
  ('94000000-1111-4000-8000-00000000000a', '94000000-0000-4000-8000-0000000000a2', 'baker'),
  ('94000000-1111-4000-8000-00000000000a', '94000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('94000000-1111-4000-8000-00000000000b', '94000000-0000-4000-8000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('94000000-5555-4000-8000-0000000000a1', '94000000-1111-4000-8000-00000000000a', 'Molino DDT', 'molino-ddt@test.local'),
  ('94000000-5555-4000-8000-0000000000a2', '94000000-1111-4000-8000-00000000000a', 'Latteria DDT', 'latteria-ddt@test.local'),
  ('94000000-5555-4000-8000-0000000000b1', '94000000-1111-4000-8000-00000000000b', 'Molino Altra', 'molino-altra@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('94000000-2222-4000-8000-0000000000a1', '94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a1', 'Farina 00', 'kg'),
  ('94000000-2222-4000-8000-0000000000a2', '94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a2', 'Latte intero', 'l'),
  ('94000000-2222-4000-8000-0000000000a3', '94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a2', 'Panna fresca', 'l'),
  ('94000000-2222-4000-8000-0000000000b1', '94000000-1111-4000-8000-00000000000b', null, 'Farina Altra', 'kg');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('94000000-9999-4000-8000-0000000000a1', '94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a1', 'confirmed', current_date, now(), '94000000-0000-4000-8000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('94000000-eeee-4000-8000-0000000000a1', '94000000-9999-4000-8000-0000000000a1', '94000000-2222-4000-8000-0000000000a1', 10, 0, 'kg');
insert into commercial_documents (id, organization_id, supplier_id, document_type, document_number, document_date, uploaded_by_org_id) values
  ('94000000-dddd-4000-8000-0000000000a1', '94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a1', 'delivery_note', '700', current_date, '94000000-1111-4000-8000-00000000000a'),
  ('94000000-dddd-4000-8000-0000000000b1', '94000000-1111-4000-8000-00000000000b', '94000000-5555-4000-8000-0000000000b1', 'delivery_note', '700', current_date, '94000000-1111-4000-8000-00000000000b');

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
-- Una riga del comando, con i valori di default del caso più comune.
create or replace function pg_temp.line(p_key text, p_description text, p_extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('key', p_key, 'description', p_description, 'link', 'open', 'unit', 'kg', 'seen_posted', 0) || p_extra;
$$;
create or replace function pg_temp.command(p_number text, p_lines jsonb, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_build_object('mode', 'receive', 'supplier_id', '94000000-5555-4000-8000-0000000000a1',
                            'ddt_number', p_number, 'ddt_date', current_date::text, 'lines', p_lines) || p_extra;
$$;
-- I tre articoli del DDT 501: due prodotti nuovi e una riga con un'unità che non si converte.
create or replace function pg_temp.ddt_501() returns jsonb language sql as $$
  select pg_temp.command('501', jsonb_build_array(
    pg_temp.line('code:fc10', 'FARINA PER CROISSANT 10KG', jsonb_build_object(
      'code', 'FC10', 'link', 'new', 'new_name', 'Farina per croissant 10kg', 'new_unit', 'kg', 'link_key', 'code:fc10',
      'quantity', 40, 'expected', 40, 'doc_quantity', 40, 'doc_unit', 'KG', 'basis', 'as_document')),
    pg_temp.line('code:uv01', 'UOVA FRESCHE CAT. A', jsonb_build_object(
      'code', 'UV01', 'link', 'new', 'new_name', 'Uova fresche cat. A', 'new_unit', 'pz', 'link_key', 'code:uv01',
      'unit', 'pz', 'quantity', 180, 'expected', 180, 'doc_quantity', 180, 'doc_unit', 'PZ', 'basis', 'as_document')),
    pg_temp.line('code:van1', 'PASTA VANIGLIA BARATTOLO', jsonb_build_object(
      'code', 'VAN1', 'link', 'open', 'unit', 'pz', 'doc_quantity', 1, 'doc_unit', 'CFZ',
      'open_reason', 'Unità CFZ: non la converto da solo.'))));
$$;

-- ═════════════ 1. catalogo senza questi prodotti: creazione, collegamento, carico ═════
select pg_temp.act_as('94000000-0000-4000-8000-0000000000a2');  -- un baker, non il titolare
create temp table t1 as select public.receive_delivery_note(pg_temp.ddt_501(), '94000000-aaaa-4000-8000-000000000001') as r;
grant select on t1 to authenticated;

do $$ declare v jsonb := (select r from t1); v_rid uuid; n int; q numeric; r record; begin
  v_rid := (v->>'receipt_id')::uuid;
  assert (v->>'replayed')::boolean = false, '094-1a: primo esito non è un replay';
  assert jsonb_array_length(v->'created') = 2, '094-1b: due prodotti creati, trovati ' || jsonb_array_length(v->'created');
  assert (v->>'linked')::int = 2, '094-1c: due collegamenti verificati';
  assert jsonb_array_length(v->'posted') = 2 and jsonb_array_length(v->'open') = 1, '094-1d: due righe caricate, una aperta';
  -- una riga rimasta aperta non lascia il ricevimento «completato»
  assert v->>'status' = 'partial', '094-1e: ricevimento parziale, trovato ' || (v->>'status');
  select status::text, completed_at is null as open into r from purchase_receipts where id = v_rid;
  assert r.status = 'partial' and r.open, '094-1f: stato persistito parziale e non chiuso';

  -- prodotto nuovo: fornitore e codice del documento, NESSUN prezzo (il DDT non è un prezzo verificato)
  select supplier_id, sku, unit::text as unit, unit_price into r from ingredient_products
   where organization_id = '94000000-1111-4000-8000-00000000000a' and name = 'Farina per croissant 10kg';
  assert r.supplier_id = '94000000-5555-4000-8000-0000000000a1' and r.sku = 'FC10' and r.unit = 'kg' and r.unit_price is null,
    '094-1g: prodotto nuovo con fornitore, codice e unità, senza prezzo';
  select count(*) into n from ingredient_price_events e join ingredient_products p on p.id = e.ingredient_product_id
   where p.name in ('Farina per croissant 10kg', 'Uova fresche cat. A');
  assert n = 0, '094-1h: nessun evento di prezzo dai prodotti del DDT, trovati ' || n;

  -- 4 colli · KG · 40,0 → 40 kg a magazzino, un solo movimento di ricevimento
  select l.current_quantity into q from inventory_levels l join ingredient_products p on p.id = l.ingredient_product_id
   where p.name = 'Farina per croissant 10kg';
  assert q = 40, '094-1i: 40 kg a magazzino, trovati ' || coalesce(q::text, 'null');
  select count(*) into n from inventory_movements where reference_type = 'purchase_receipt' and reference_id = v_rid;
  assert n = 2, '094-1j: due movimenti di ricevimento, trovati ' || n;

  -- documentato ≠ dichiarato arrivato
  select qty_documented, document_unit, qty_received, qty_posted, received_basis, open_reason, product_id is not null as linked into r
    from purchase_receipt_lines where receipt_id = v_rid and document_key = 'code:fc10';
  assert r.qty_documented = 40 and r.document_unit = 'KG' and r.qty_received = 40 and r.qty_posted = 40
     and r.received_basis = 'as_document' and r.open_reason is null and r.linked, '094-1k: riga con documentato e dichiarato';
  select qty_documented, document_unit, qty_received, qty_posted, received_basis, open_reason, product_id is null as unlinked into r
    from purchase_receipt_lines where receipt_id = v_rid and document_key = 'code:van1';
  assert r.qty_documented = 1 and r.document_unit = 'CFZ' and r.qty_received = 0 and r.qty_posted = 0
     and r.received_basis is null and r.open_reason is not null and r.unlinked, '094-1l: riga aperta resta visibile, con il motivo, senza carico';

  select count(*) into n from supplier_item_links
   where supplier_id = '94000000-5555-4000-8000-0000000000a1' and item_key in ('code:fc10', 'code:uv01');
  assert n = 2, '094-1m: collegamenti scritti, trovati ' || n;
end $$;

-- ═════════════ 2. chiave di comando ═════════════════════════════════════════
do $$ declare v jsonb; n int; q numeric; begin
  v := public.receive_delivery_note(pg_temp.ddt_501(), '94000000-aaaa-4000-8000-000000000001');
  assert (v->>'replayed')::boolean and v->>'receipt_id' = (select r->>'receipt_id' from t1)
     and jsonb_array_length(v->'created') = 2, '094-2a: stessa chiave e stessi dati = stesso esito';
  select count(*) into n from inventory_movements where movement_type = 'purchase_receipt'
     and organization_id = '94000000-1111-4000-8000-00000000000a';
  assert n = 2, '094-2b: nessun secondo movimento, trovati ' || n;
  select count(*) into n from ingredient_products where name = 'Farina per croissant 10kg';
  assert n = 1, '094-2c: nessun secondo prodotto';
  select count(*) into n from purchase_receipts where ddt_number = '501' and organization_id = '94000000-1111-4000-8000-00000000000a';
  assert n = 1, '094-2d: un solo ricevimento per il DDT';
end $$;
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(pg_temp.ddt_501() || jsonb_build_object('ddt_number', '502'), '94000000-aaaa-4000-8000-000000000001') $q$,
  array['P0270'], '094-2e: stessa chiave, dati diversi');

-- ═════════════ 3. lo stato visto nel riepilogo deve essere quello di adesso ══
-- stesso DDT, chiave nuova, riepilogo fatto PRIMA che il ricevimento esistesse
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(pg_temp.ddt_501(), '94000000-aaaa-4000-8000-000000000002') $q$,
  array['P0290'], '094-3a: ricevimento comparso dopo il riepilogo');
do $$ declare n int; q numeric; begin
  select count(*) into n from inventory_movements where movement_type = 'purchase_receipt'
     and organization_id = '94000000-1111-4000-8000-00000000000a';
  assert n = 2, '094-3b: il rifiuto non ha caricato nulla';
end $$;

create temp table t3 as
  select (select (r->>'receipt_id')::uuid from t1) as rid,
         (select id from purchase_receipt_lines where document_key = 'code:fc10' and receipt_id = (select (r->>'receipt_id')::uuid from t1)) as fc,
         (select id from purchase_receipt_lines where document_key = 'code:van1' and receipt_id = (select (r->>'receipt_id')::uuid from t1)) as van;
grant select on t3 to authenticated;

-- quantità già caricata diversa da quella vista (riepilogo vecchio): nulla si applica
select pg_temp.expect_error(format(
  $q$ select public.receive_delivery_note(pg_temp.command('501', jsonb_build_array(
        pg_temp.line('code:fc10', 'FARINA PER CROISSANT 10KG', jsonb_build_object('link', 'existing',
          'product_id', (select id from ingredient_products where name = 'Farina per croissant 10kg'),
          'line_id', %L, 'seen_posted', 0, 'quantity', 40))), jsonb_build_object('receipt_id', %L)),
        '94000000-aaaa-4000-8000-000000000003') $q$, (select fc from t3), (select rid from t3)),
  array['P0290'], '094-3c: quantità già caricata cambiata');
-- riga del documento già nel ricevimento, ma il riepilogo non la conosceva
select pg_temp.expect_error(format(
  $q$ select public.receive_delivery_note(pg_temp.command('501', jsonb_build_array(
        pg_temp.line('code:fc10', 'FARINA PER CROISSANT 10KG', jsonb_build_object('link', 'existing',
          'product_id', (select id from ingredient_products where name = 'Farina per croissant 10kg'), 'quantity', 40))),
        jsonb_build_object('receipt_id', %L)), '94000000-aaaa-4000-8000-000000000004') $q$, (select rid from t3)),
  array['P0290'], '094-3d: riga già presente');

-- ═════════════ 4. rettifica di una sola quantità e chiusura della riga aperta ═
do $$ declare v jsonb; q numeric; r record; v_rid uuid := (select rid from t3); begin
  -- «della farina ne sono arrivati 48 kg»: si carica la differenza (8), non altri 48
  v := public.receive_delivery_note(pg_temp.command('501', jsonb_build_array(
         pg_temp.line('code:fc10', 'FARINA PER CROISSANT 10KG', jsonb_build_object('link', 'existing',
           'product_id', (select id from ingredient_products where name = 'Farina per croissant 10kg'),
           'line_id', (select fc from t3), 'seen_posted', 40, 'quantity', 48, 'basis', 'stated')),
         -- la riga aperta: «1 CFZ» detta come 0,25 kg, prodotto nuovo in kg
         pg_temp.line('code:van1', 'PASTA VANIGLIA BARATTOLO', jsonb_build_object('code', 'VAN1', 'link', 'new',
           'new_name', 'Pasta vaniglia barattolo', 'new_unit', 'kg', 'link_key', 'code:van1',
           'line_id', (select van from t3), 'quantity', 0.25, 'basis', 'stated'))),
         jsonb_build_object('receipt_id', v_rid)), '94000000-aaaa-4000-8000-000000000005');
  select l.current_quantity into q from inventory_levels l join ingredient_products p on p.id = l.ingredient_product_id
   where p.name = 'Farina per croissant 10kg';
  assert q = 48, '094-4a: 48 kg dopo la rettifica, trovati ' || q;
  select qty_received, qty_posted, received_basis, qty_documented into r from purchase_receipt_lines where id = (select fc from t3);
  assert r.qty_received = 48 and r.qty_posted = 48 and r.received_basis = 'stated' and r.qty_documented = 40,
    '094-4b: la quantità detta è distinta da quella del documento';
  select qty_received, qty_posted, unit::text as unit, open_reason, received_basis, document_unit into r
    from purchase_receipt_lines where id = (select van from t3);
  assert r.qty_posted = 0.25 and r.unit = 'kg' and r.open_reason is null and r.received_basis = 'stated' and r.document_unit = 'CFZ',
    '094-4c: la riga aperta si chiude con la quantità detta, l''unità del documento resta scritta';
  assert v->>'status' = 'completed' and jsonb_array_length(v->'open') = 0, '094-4d: nessuna riga aperta → completato, trovato ' || (v->>'status');
end $$;
-- ricevimento chiuso: lo stesso DDT non carica una seconda volta
select pg_temp.expect_error(format(
  $q$ select public.receive_delivery_note(pg_temp.command('501', jsonb_build_array(
        pg_temp.line('code:fc10', 'FARINA PER CROISSANT 10KG', jsonb_build_object('link', 'existing',
          'product_id', (select id from ingredient_products where name = 'Farina per croissant 10kg'),
          'line_id', %L, 'seen_posted', 48, 'quantity', 60))), jsonb_build_object('receipt_id', %L)),
        '94000000-aaaa-4000-8000-000000000006') $q$, (select fc from t3), (select rid from t3)),
  array['P0040'], '094-4e: ricevimento chiuso');

-- ═════════════ 5. lo stesso prodotto nuovo proposto due volte ════════════════
do $$ declare v jsonb; n int; begin
  -- un'altra persona (il titolare) propone lo stesso articolo come «nuovo» su un altro DDT
  perform pg_temp.act_as('94000000-0000-4000-8000-0000000000a1');
  v := public.receive_delivery_note(pg_temp.command('510', jsonb_build_array(
         pg_temp.line('code:fc10', 'FARINA PER CROISSANT 10KG', jsonb_build_object('code', 'FC10', 'link', 'new',
           'new_name', 'Farina per croissant 10kg', 'new_unit', 'kg', 'link_key', 'code:fc10', 'quantity', 10, 'expected', 10,
           'doc_quantity', 10, 'doc_unit', 'KG')))), '94000000-aaaa-4000-8000-000000000007');
  assert jsonb_array_length(v->'created') = 0 and jsonb_array_length(v->'reused') = 1, '094-5a: prodotto riusato, non ricreato';
  select count(*) into n from ingredient_products
   where organization_id = '94000000-1111-4000-8000-00000000000a' and lower(name) = 'farina per croissant 10kg';
  assert n = 1, '094-5b: un solo prodotto a catalogo, trovati ' || n;
end $$;
-- stesso nome, ma è il prodotto di un ALTRO fornitore: non si fonde per nome
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(pg_temp.command('520', jsonb_build_array(
        pg_temp.line('name:latte intero', 'LATTE INTERO', jsonb_build_object('link', 'new', 'new_name', 'Latte intero',
          'new_unit', 'l', 'unit', 'l', 'quantity', 6)))), '94000000-aaaa-4000-8000-000000000008') $q$,
  array['P0290'], '094-5c: nome uguale di un altro fornitore non è lo stesso prodotto');
do $$ declare n int; begin
  select count(*) into n from purchase_receipts where ddt_number = '520';
  assert n = 0, '094-5d: il rifiuto non lascia un ricevimento';
end $$;

-- ═════════════ 6. errore a metà comando: nessun effetto parziale ═════════════
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(pg_temp.command('530', jsonb_build_array(
        pg_temp.line('code:cac1', 'CACAO AMARO', jsonb_build_object('code', 'CAC1', 'link', 'new', 'new_name', 'Cacao amaro',
          'new_unit', 'kg', 'link_key', 'code:cac1', 'quantity', 10)),
        -- seconda riga: chili collegati a un ingrediente in litri
        pg_temp.line('code:pan1', 'PANNA FRESCA', jsonb_build_object('code', 'PAN1', 'link', 'existing',
          'product_id', '94000000-2222-4000-8000-0000000000a3', 'link_key', 'code:pan1', 'quantity', 5)))),
        '94000000-aaaa-4000-8000-000000000009') $q$,
  array['P0212'], '094-6a: unità incompatibile sulla seconda riga');
do $$ declare n int; begin
  select count(*) into n from ingredient_products where name = 'Cacao amaro';
  assert n = 0, '094-6b: il prodotto della prima riga non è rimasto';
  select count(*) into n from supplier_item_links where item_key in ('code:cac1', 'code:pan1');
  assert n = 0, '094-6c: nessun collegamento rimasto';
  select count(*) into n from purchase_receipts where ddt_number = '530';
  assert n = 0, '094-6d: nessun ricevimento rimasto';
  select count(*) into n from command_keys where request_key = '94000000-aaaa-4000-8000-000000000009';
  assert n = 0, '094-6e: nessun esito registrato per un comando fallito';
end $$;

-- ═════════════ 7. solo catalogo ══════════════════════════════════════════════
do $$ declare v jsonb; n int; m int; begin
  select count(*) into m from inventory_movements where organization_id = '94000000-1111-4000-8000-00000000000a';
  v := public.receive_delivery_note(jsonb_build_object('mode', 'catalog', 'supplier_id', '94000000-5555-4000-8000-0000000000a1',
         'ddt_number', '540', 'ddt_date', current_date::text, 'lines', jsonb_build_array(
           pg_temp.line('code:sal1', 'SALE FINO', jsonb_build_object('code', 'SAL1', 'link', 'new', 'new_name', 'Sale fino',
             'new_unit', 'kg', 'link_key', 'code:sal1')),
           pg_temp.line('code:f00', 'FARINA 00 SACCO 25KG', jsonb_build_object('code', 'F00', 'link', 'existing',
             'product_id', '94000000-2222-4000-8000-0000000000a1', 'link_key', 'code:f00')))),
       '94000000-aaaa-4000-8000-00000000000a');
  assert v->>'receipt_id' is null and jsonb_array_length(v->'created') = 1 and (v->>'linked')::int = 2, '094-7a: un prodotto, due collegamenti, nessun ricevimento';
  select count(*) into n from purchase_receipts where ddt_number = '540';
  assert n = 0, '094-7b: nessun ricevimento';
  select count(*) into n from inventory_movements where organization_id = '94000000-1111-4000-8000-00000000000a';
  assert n = m, '094-7c: nessun movimento di magazzino';
  select count(*) into n from supplier_item_links l
   where l.item_key = 'code:f00' and l.ingredient_product_id = '94000000-2222-4000-8000-0000000000a1';
  assert n = 1, '094-7d: collegamento verificato verso l''ingrediente esistente';
end $$;

-- ═════════════ 8. con ordine: sessione canonica, riga adottata ═══════════════
create temp table t8 as select public.open_receipt_for_order('94000000-9999-4000-8000-0000000000a1') as rid;
grant select on t8 to authenticated;
-- 12 kg documentati su 10 ordinati: eccedenza, nulla cambia (ADR 002)
select pg_temp.expect_error(format(
  $q$ select public.receive_delivery_note(pg_temp.command('550', jsonb_build_array(
        pg_temp.line('code:f00', 'FARINA 00 SACCO 25KG', jsonb_build_object('code', 'F00', 'link', 'existing',
          'product_id', '94000000-2222-4000-8000-0000000000a1', 'line_id', (select id from purchase_receipt_lines where receipt_id = %L),
          'quantity', 12, 'doc_quantity', 12, 'doc_unit', 'KG'))),
        jsonb_build_object('order_id', '94000000-9999-4000-8000-0000000000a1', 'receipt_id', %L)),
        '94000000-aaaa-4000-8000-00000000000b') $q$, (select rid from t8), (select rid from t8)),
  array['P0046'], '094-8a: eccedenza oltre il residuo dell''ordine');
do $$ declare v jsonb; r record; n int; begin
  select qty_received, qty_documented, document_key into r from purchase_receipt_lines where receipt_id = (select rid from t8);
  assert r.qty_received = 0 and r.qty_documented is null and r.document_key is null, '094-8b: il rifiuto non ha scritto la riga';
  v := public.receive_delivery_note(pg_temp.command('550', jsonb_build_array(
         pg_temp.line('code:f00', 'FARINA 00 SACCO 25KG', jsonb_build_object('code', 'F00', 'link', 'existing',
           'product_id', '94000000-2222-4000-8000-0000000000a1', 'line_id', (select id from purchase_receipt_lines where receipt_id = (select rid from t8)),
           'quantity', 10, 'doc_quantity', 10, 'doc_unit', 'KG'))),
         jsonb_build_object('order_id', '94000000-9999-4000-8000-0000000000a1', 'receipt_id', (select rid from t8))),
       '94000000-aaaa-4000-8000-00000000000c');
  assert v->>'status' = 'completed' and v->>'receipt_id' = (select rid::text from t8), '094-8c: ricevimento dell''ordine riusato e completato';
  select count(*) into n from purchase_receipts where purchase_order_id = '94000000-9999-4000-8000-0000000000a1';
  assert n = 1, '094-8d: un solo ricevimento per l''ordine';
  select quantity_received into r from order_line_items where id = '94000000-eeee-4000-8000-0000000000a1';
  assert r.quantity_received = 10, '094-8e: riga d''ordine evasa';
  select status::text as status into r from purchase_orders where id = '94000000-9999-4000-8000-0000000000a1';
  assert r.status = 'received', '094-8f: ordine ricevuto';
  -- ordinato / documentato / ricevuto sulla stessa riga
  select qty_expected, qty_documented, qty_received, order_line_item_id into r from purchase_receipt_lines where receipt_id = (select rid from t8);
  assert r.qty_expected = 10 and r.qty_documented = 10 and r.qty_received = 10
     and r.order_line_item_id = '94000000-eeee-4000-8000-0000000000a1', '094-8g: ordinato, documentato e ricevuto sulla riga';
end $$;

-- 8h) ordine SENZA sessione aperta: la RPC apre la sessione canonica dell'ordine e la riga del
--     documento adotta la riga d'ordine (regressione: il ricevimento appena creato deve essere visto).
reset role;
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('94000000-9999-4000-8000-0000000000a2', '94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a1', 'confirmed', current_date, now(), '94000000-0000-4000-8000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('94000000-eeee-4000-8000-0000000000a2', '94000000-9999-4000-8000-0000000000a2', '94000000-2222-4000-8000-0000000000a1', 6, 0, 'kg');
select pg_temp.act_as('94000000-0000-4000-8000-0000000000a1');
do $$ declare v jsonb; r record; n int; begin
  v := public.receive_delivery_note(pg_temp.command('555', jsonb_build_array(
         pg_temp.line('code:f00', 'FARINA 00 SACCO 25KG', jsonb_build_object('code', 'F00', 'link', 'existing',
           'product_id', '94000000-2222-4000-8000-0000000000a1', 'order_line_id', '94000000-eeee-4000-8000-0000000000a2',
           'quantity', 6, 'doc_quantity', 6, 'doc_unit', 'KG'))),
         jsonb_build_object('order_id', '94000000-9999-4000-8000-0000000000a2')),
       '94000000-aaaa-4000-8000-0000000000c1');
  assert v->>'status' = 'completed' and v->>'receipt_id' is not null, '094-8h: ordine senza sessione: ricevimento aperto e completato';
  select count(*) into n from purchase_receipts where purchase_order_id = '94000000-9999-4000-8000-0000000000a2';
  assert n = 1, '094-8i: un solo ricevimento per l''ordine';
  select count(*) into n from purchase_receipt_lines where receipt_id = (v->>'receipt_id')::uuid;
  assert n = 1, '094-8j: la riga del documento ha adottato quella dell''ordine, senza doppioni';
  select qty_expected, qty_documented, qty_posted, order_line_item_id, document_key into r
    from purchase_receipt_lines where receipt_id = (v->>'receipt_id')::uuid;
  assert r.qty_expected = 6 and r.qty_documented = 6 and r.qty_posted = 6 and r.document_key is not null
     and r.order_line_item_id = '94000000-eeee-4000-8000-0000000000a2', '094-8k: ordinato, documentato e ricevuto sulla riga adottata';
  select quantity_received into r from order_line_items where id = '94000000-eeee-4000-8000-0000000000a2';
  assert r.quantity_received = 6, '094-8l: riga d''ordine evasa';
end $$;

-- ═════════════ 9. ruoli, organizzazioni, scritture dirette ═══════════════════
select pg_temp.act_as('94000000-0000-4000-8000-0000000000a3');
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(pg_temp.ddt_501() || jsonb_build_object('ddt_number', '560'), '94000000-aaaa-4000-8000-00000000000d') $q$,
  array['P0050'], '094-9a: il viewer non registra merce');
select pg_temp.expect_error(
  $q$ select public.set_supplier_item_link('94000000-5555-4000-8000-0000000000a1', 'code:x1', 'X1', 'ARTICOLO', '94000000-2222-4000-8000-0000000000a1') $q$,
  array['P0050'], '094-9b: il viewer non collega');
select pg_temp.expect_error(
  $q$ select public.attach_receipt_document((select rid from t8), '94000000-dddd-4000-8000-0000000000a1') $q$,
  array['P0050'], '094-9c: il viewer non allega');

select pg_temp.act_as('94000000-0000-4000-8000-0000000000b1');
-- fornitore di un'altra organizzazione
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(pg_temp.ddt_501() || jsonb_build_object('ddt_number', '570'), '94000000-aaaa-4000-8000-00000000000e') $q$,
  array['P0044'], '094-9d: fornitore di un''altra organizzazione');
-- ingrediente di un'altra organizzazione
select pg_temp.expect_error(
  $q$ select public.receive_delivery_note(jsonb_build_object('mode', 'receive', 'supplier_id', '94000000-5555-4000-8000-0000000000b1',
        'ddt_number', '571', 'ddt_date', current_date::text, 'lines', jsonb_build_array(
          pg_temp.line('code:f00', 'FARINA 00', jsonb_build_object('link', 'existing', 'product_id', '94000000-2222-4000-8000-0000000000a1', 'quantity', 5)))),
        '94000000-aaaa-4000-8000-00000000000f') $q$,
  array['P0290'], '094-9e: ingrediente di un''altra organizzazione');
-- ricevimento di un'altra organizzazione
select pg_temp.expect_error(format(
  $q$ select public.receive_delivery_note(jsonb_build_object('mode', 'receive', 'supplier_id', '94000000-5555-4000-8000-0000000000b1',
        'ddt_number', '572', 'ddt_date', current_date::text, 'receipt_id', %L, 'lines', jsonb_build_array(
          pg_temp.line('code:fa', 'FARINA ALTRA', jsonb_build_object('link', 'existing', 'product_id', '94000000-2222-4000-8000-0000000000b1', 'quantity', 5)))),
        '94000000-aaaa-4000-8000-000000000010') $q$, (select rid from t3)),
  array['P0290'], '094-9f: ricevimento di un''altra organizzazione');
select pg_temp.expect_error(format(
  $q$ select public.attach_receipt_document(%L, '94000000-dddd-4000-8000-0000000000b1') $q$, (select rid from t3)),
  array['P0044'], '094-9g: allegato su un ricevimento di un''altra organizzazione');
do $$ declare n int; begin
  select count(*) into n from supplier_item_links;
  assert n = 0, '094-9h: i collegamenti di un''altra organizzazione non si leggono, trovati ' || n;
end $$;

select pg_temp.act_as('94000000-0000-4000-8000-0000000000a1');
-- la tabella dei collegamenti non si scrive a mano
select pg_temp.expect_error(
  $q$ insert into supplier_item_links (organization_id, supplier_id, item_key, item_description, ingredient_product_id)
      values ('94000000-1111-4000-8000-00000000000a', '94000000-5555-4000-8000-0000000000a1', 'code:zz', 'ZZ', '94000000-2222-4000-8000-0000000000a1') $q$,
  array['42501'], '094-9i: insert diretto sui collegamenti');
select pg_temp.expect_error(
  $q$ update supplier_item_links set ingredient_product_id = '94000000-2222-4000-8000-0000000000a2' where item_key = 'code:f00' $q$,
  array['42501'], '094-9j: update diretto sui collegamenti');
-- ciò che il documento riporta non si riscrive da un client
select pg_temp.expect_error(format(
  $q$ update purchase_receipt_lines set qty_documented = 99 where id = %L $q$, (select fc from t3)),
  array['P0051'], '094-9k: quantità documentata non riscrivibile');
select pg_temp.expect_error(format(
  $q$ insert into purchase_receipt_lines (receipt_id, raw_product_name, unit, qty_documented) values (%L, 'RIGA A MANO', 'kg', 5) $q$, (select rid from t8)),
  array['P0051'], '094-9l: riga a mano con dati del documento');

-- il collegamento si corregge dal sito con la stessa RPC che legge la chat
do $$ declare n int; r record; begin
  perform public.set_supplier_item_link('94000000-5555-4000-8000-0000000000a1', 'code:fc10', 'FC10', 'FARINA PER CROISSANT 10KG', '94000000-2222-4000-8000-0000000000a1');
  select ingredient_product_id into r from supplier_item_links where supplier_id = '94000000-5555-4000-8000-0000000000a1' and item_key = 'code:fc10';
  assert r.ingredient_product_id = '94000000-2222-4000-8000-0000000000a1', '094-9m: collegamento corretto';
  select count(*) into n from supplier_item_links where supplier_id = '94000000-5555-4000-8000-0000000000a1' and item_key = 'code:fc10';
  assert n = 1, '094-9n: corretto, non duplicato';
  perform public.set_supplier_item_link('94000000-5555-4000-8000-0000000000a1', 'code:fc10', null, null, null);
  select count(*) into n from supplier_item_links where supplier_id = '94000000-5555-4000-8000-0000000000a1' and item_key = 'code:fc10';
  assert n = 0, '094-9o: collegamento tolto';
end $$;
select pg_temp.expect_error(
  $q$ select public.set_supplier_item_link('94000000-5555-4000-8000-0000000000a1', 'code:fc10', 'FC10', 'FARINA', '94000000-2222-4000-8000-0000000000b1') $q$,
  array['P0045'], '094-9p: collegamento verso un ingrediente di un''altra organizzazione');

-- ═════════════ 10. allegato su ricevimento chiuso ════════════════════════════
do $$ declare ok boolean; r record; begin
  ok := public.attach_receipt_document((select rid from t3), '94000000-dddd-4000-8000-0000000000a1');
  select source_document_id, status::text as status into r from purchase_receipts where id = (select rid from t3);
  assert ok and r.source_document_id = '94000000-dddd-4000-8000-0000000000a1' and r.status = 'completed',
    '094-10a: documento legato a un ricevimento già chiuso';
  ok := public.attach_receipt_document((select rid from t3), '94000000-dddd-4000-8000-0000000000a1');
  assert ok, '094-10b: ripetere l''allegato non cambia nulla';
end $$;

rollback;
