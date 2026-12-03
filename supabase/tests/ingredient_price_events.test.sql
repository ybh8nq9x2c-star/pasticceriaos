-- =============================================================================
-- ingredient_price_events.test.sql — ADR 007, opzione B (migration 069).
-- Registro prezzi append-only + proiezione su ingredient_products.unit_price.
--   1. writer di sistema con prezzo → evento `unknown`; backfill onesto e idempotente
--   2. RPC record_ingredient_price: evento `manual`, proiezione, conversione kg→g
--   3. unità non convertibile → P0212, nessun evento
--   4. guard: il client non scrive unit_price (UPDATE/INSERT, P0214); neanche
--      il superuser/definer fuori dalla proiezione; cambio di unità = riproiezione
--   5. registro: nessun INSERT/UPDATE/DELETE diretto dal client (42501)
--   6. viewer escluso (P0050), ma legge
--   7. isolamento tra organizzazioni (lettura e scrittura)
--   8. fonti: order_receipt/unknown solo dai loro flussi (P0216); fattura
--      verificata con riga coerente (P0215), idempotente per riga
--   9. receive_marketplace_order registra un evento order_receipt (convertito);
--      il prodotto creato dalla ricezione ha UN solo evento, non un `unknown`
--     psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/ingredient_price_events.test.sql
-- Gira in transazione e fa ROLLBACK: non lascia dati.
-- =============================================================================

begin;

-- ── Fixture (ruolo migration) ────────────────────────────────────────────────
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '71111111-1111-1111-1111-111111111111', 'authenticated', 'authenticated', 'ipe-ownerA@test.local'),
  ('00000000-0000-0000-0000-000000000000', '72222222-2222-2222-2222-222222222222', 'authenticated', 'authenticated', 'ipe-viewerA@test.local'),
  ('00000000-0000-0000-0000-000000000000', '73333333-3333-3333-3333-333333333333', 'authenticated', 'authenticated', 'ipe-ownerB@test.local'),
  ('00000000-0000-0000-0000-000000000000', '74444444-4444-4444-4444-444444444444', 'authenticated', 'authenticated', 'ipe-supplier@test.local');

insert into organizations (id, name, slug, account_type) values
  ('7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'IPE Pasticceria A', 'ipe-a', 'customer'),
  ('7bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'IPE Pasticceria B', 'ipe-b', 'customer'),
  ('7ccccccc-cccc-cccc-cccc-cccccccccccc', 'IPE Fornitore S',   'ipe-s', 'supplier');
insert into org_members (organization_id, user_id, role) values
  ('7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '71111111-1111-1111-1111-111111111111', 'owner'),
  ('7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '72222222-2222-2222-2222-222222222222', 'viewer'),
  ('7bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '73333333-3333-3333-3333-333333333333', 'owner'),
  ('7ccccccc-cccc-cccc-cccc-cccccccccccc', '74444444-4444-4444-4444-444444444444', 'owner');

-- A: farina (kg) creata CON prezzo da un writer di sistema; burro (g) e uova (pz) senza.
insert into ingredient_products (id, organization_id, name, unit, unit_price) values
  ('7e000000-0000-0000-0000-0000000000f1', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'IPE Farina', 'kg', 0.80);
insert into ingredient_products (id, organization_id, name, unit) values
  ('7e000000-0000-0000-0000-0000000000b1', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'IPE Burro', 'g'),
  ('7e000000-0000-0000-0000-0000000000e1', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'IPE Uova',  'pz'),
  -- ricevimento marketplace: «Lievito» esiste in g (match per nome, conversione)
  ('7e000000-0000-0000-0000-0000000000a7', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Lievito IPE', 'g');
-- B: zucchero con prezzo
insert into ingredient_products (id, organization_id, name, unit, unit_price) values
  ('7e000000-0000-0000-0000-0000000000f9', '7bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'IPE Zucchero', 'kg', 1.00);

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

-- ═════════════ 1. writer di sistema → `unknown`; backfill onesto ═════════════
do $$ declare n int; s text; p numeric; begin
  select count(*), min(source::text), min(unit_price) into n, s, p
  from ingredient_price_events where ingredient_product_id = '7e000000-0000-0000-0000-0000000000f1';
  assert n = 1 and s = 'unknown' and p = 0.80,
    format('IPE-1a: prodotto creato con prezzo da un writer di sistema → 1 evento unknown 0.80 (n=%s s=%s p=%s)', n, s, p);
  select count(*) into n from ingredient_price_events where ingredient_product_id = '7e000000-0000-0000-0000-0000000000b1';
  assert n = 0, 'IPE-1b: prodotto senza prezzo → nessun evento';
end $$;

-- Backfill: simula un prezzo PRE-069 (senza evento) disattivando il trigger seed.
alter table ingredient_products disable trigger trg_ingredient_price_seed_event;
insert into ingredient_products (id, organization_id, name, unit, unit_price) values
  ('7e000000-0000-0000-0000-0000000000c1', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'IPE Cacao pre-069', 'kg', 9.80);
alter table ingredient_products enable trigger trg_ingredient_price_seed_event;

do $$ declare n int; r record; begin
  n := public.backfill_ingredient_price_events();
  assert n = 1, 'IPE-1c: il backfill registra solo il prezzo senza evento, registrati ' || n;
  select * into r from ingredient_price_events where ingredient_product_id = '7e000000-0000-0000-0000-0000000000c1';
  assert r.source = 'unknown' and r.unit_price = 9.80 and r.unit = 'kg' and r.recorded_by is null and r.source_id is null,
    'IPE-1d: backfill = un evento unknown, stesso prezzo e unità, nessun autore né fonte';
  assert (select count(*) from ingredient_price_events where ingredient_product_id = '7e000000-0000-0000-0000-0000000000c1') = 1,
    'IPE-1e: nessuno storico ricostruito: un solo evento';
  assert (select unit_price from ingredient_products where id = '7e000000-0000-0000-0000-0000000000c1') = 9.80,
    'IPE-1f: il backfill non cambia il prezzo';
  n := public.backfill_ingredient_price_events();
  assert n = 0, 'IPE-1g: backfill idempotente, al secondo giro registrati ' || n;
end $$;

-- ═════════════ 2. RPC: evento manual, proiezione, conversione ════════════════
select pg_temp.act_as('71111111-1111-1111-1111-111111111111');
do $$ declare v_id uuid; r record; p numeric; begin
  v_id := record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 0.90, 'kg', 'manual', null, 'listino a voce');
  select * into r from ingredient_price_events where id = v_id;
  assert r.source = 'manual' and r.recorded_by = '71111111-1111-1111-1111-111111111111' and r.notes = 'listino a voce',
    'IPE-2a: evento manual con autore e nota';
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000f1';
  assert p = 0.90, 'IPE-2b: proiezione = ultimo evento (0.90), trovato ' || p;

  -- burro tenuto in g, prezzo dato al kg: 9.50 €/kg → 0.0095 €/g
  perform record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 9.50, 'kg', 'manual');
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000b1';
  assert p = 0.0095, 'IPE-2c: conversione kg→g nel DB (0.0095), trovato ' || p;
  assert (select unit from ingredient_price_events where ingredient_product_id = '7e000000-0000-0000-0000-0000000000b1') = 'kg',
    'IPE-2d: l''evento conserva l''unità in cui il prezzo è stato dato';

  -- due eventi nella stessa transazione: vince il più recente per seq
  perform record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 0.95, 'kg', 'manual');
  perform record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 0.92, 'kg', 'manual');
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000f1';
  assert p = 0.92, 'IPE-2e: stessa transazione, vince l''ultimo evento (seq): 0.92, trovato ' || p;
end $$;

-- ═════════════ 3. unità non convertibile → P0212 ═════════════════════════════
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000e1', 3, 'kg', 'manual')$q$,
  'P0212', 'IPE-3a prezzo al kg su un prodotto a pezzi');
do $$ begin
  assert (select count(*) from ingredient_price_events where ingredient_product_id = '7e000000-0000-0000-0000-0000000000e1') = 0,
    'IPE-3b: nessun evento dopo P0212';
  assert (select unit_price from ingredient_products where id = '7e000000-0000-0000-0000-0000000000e1') is null,
    'IPE-3c: prezzo invariato dopo P0212';
end $$;
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000e1', -1, 'pz', 'manual')$q$,
  'P0217', 'IPE-3d prezzo negativo');

-- ═════════════ 4. guard di colonna su ingredient_products ════════════════════
select pg_temp.expect_error(
  $q$update ingredient_products set unit_price = 5 where id = '7e000000-0000-0000-0000-0000000000f1'$q$,
  'P0214', 'IPE-4a client UPDATE unit_price');
select pg_temp.expect_error(
  $q$insert into ingredient_products (organization_id, name, unit, unit_price)
     values ('7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'IPE Furbo', 'kg', 1)$q$,
  'P0214', 'IPE-4b client INSERT con unit_price');

do $$ declare p numeric; begin
  -- le altre colonne restano scrivibili dal client
  update ingredient_products set notes = 'ok' where id = '7e000000-0000-0000-0000-0000000000f1';
  -- cambio di unità: il prezzo segue l'ultimo evento (0.92 €/kg → 0.00092 €/g; scala 8 dalla 070,
  -- con la 069 diventava 0.0009)
  update ingredient_products set unit = 'g' where id = '7e000000-0000-0000-0000-0000000000f1';
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000f1';
  assert p = 0.00092, 'IPE-4c: cambio unità kg→g riproietta l''ultimo evento (0.00092), trovato ' || p;
  update ingredient_products set unit = 'pz' where id = '7e000000-0000-0000-0000-0000000000f1';
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000f1';
  assert p is null, 'IPE-4d: unità non convertibile → prezzo «da inserire» (NULL), trovato ' || p;
  update ingredient_products set unit = 'kg' where id = '7e000000-0000-0000-0000-0000000000f1';
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000f1';
  assert p = 0.92, 'IPE-4e: tornando in kg il prezzo è di nuovo l''ultimo evento, trovato ' || p;
end $$;

-- neanche un writer non-client (superuser / RPC definer) scrive il prezzo fuori dalla proiezione
reset role;
select pg_temp.expect_error(
  $q$update ingredient_products set unit_price = 7 where id = '7e000000-0000-0000-0000-0000000000f1'$q$,
  'P0214', 'IPE-4f superuser UPDATE unit_price fuori dalla proiezione');

-- ═════════════ 5. registro append-only: niente scritture dirette ═════════════
select pg_temp.act_as('71111111-1111-1111-1111-111111111111');
select pg_temp.expect_error(
  $q$insert into ingredient_price_events (organization_id, ingredient_product_id, unit_price, unit, source)
     values ('7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '7e000000-0000-0000-0000-0000000000f1', 0.01, 'kg', 'invoice')$q$,
  '42501', 'IPE-5a client INSERT sul registro');
select pg_temp.expect_error(
  $q$update ingredient_price_events set unit_price = 0.01 where organization_id = '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$q$,
  '42501', 'IPE-5b client UPDATE sul registro');
select pg_temp.expect_error(
  $q$delete from ingredient_price_events where organization_id = '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$q$,
  '42501', 'IPE-5c client DELETE sul registro');
select pg_temp.expect_error(
  $q$select record_ingredient_price_event('7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '7e000000-0000-0000-0000-0000000000f1', 1, 'kg', 'manual', null, null, null)$q$,
  '42501', 'IPE-5d funzione interna (salta i controlli della RPC) non eseguibile dal client');

-- ═════════════ 6. viewer escluso dalla scrittura, ma legge ═══════════════════
select pg_temp.act_as('72222222-2222-2222-2222-222222222222');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 1, 'kg', 'manual')$q$,
  'P0050', 'IPE-6a viewer non registra prezzi');
do $$ begin
  assert (select count(*) from ingredient_price_events where organization_id = '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') > 0,
    'IPE-6b: il viewer legge lo storico della sua org';
end $$;

-- ═════════════ 7. isolamento tra organizzazioni ══════════════════════════════
select pg_temp.act_as('73333333-3333-3333-3333-333333333333');
do $$ declare n int; begin
  select count(*) into n from ingredient_price_events where organization_id = '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  assert n = 0, 'IPE-7a: B non vede il registro di A, ne vede ' || n;
  select count(*) into n from ingredient_price_events;
  assert n = 1, 'IPE-7b: B vede solo il proprio evento (zucchero), ne vede ' || n;
end $$;
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 0.01, 'kg', 'manual')$q$,
  'P0045', 'IPE-7c B registra un prezzo su un ingrediente di A');
do $$ begin
  assert (select count(*) from ingredient_products where id = '7e000000-0000-0000-0000-0000000000f1') = 0,
    'IPE-7d: B non vede l''ingrediente di A';
end $$;

-- ═════════════ 8. fonti e fattura verificata ═════════════════════════════════
reset role;
-- 091: i documenti portano la data di OGGI. I prezzi a mano di questa suite sono
-- registrati oggi, e dalla 091 una fattura più vecchia del prezzo corrente non lo
-- cambia (P0280, provato in reduction_receiving_documents.test.sql): con una data
-- fissa nel passato questa sezione proverebbe la regola temporale, non le fonti.
insert into commercial_documents (id, organization_id, document_type, document_status, document_number, document_date) values
  ('7d000000-0000-0000-0000-0000000000a1', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'invoice',       'matched', '345', (now() at time zone 'Europe/Rome')::date),
  ('7d000000-0000-0000-0000-0000000000a2', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'invoice',       'anomaly', '346', (now() at time zone 'Europe/Rome')::date),
  ('7d000000-0000-0000-0000-0000000000a3', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'delivery_note', 'matched', 'D1',  (now() at time zone 'Europe/Rome')::date);
insert into document_line_items (id, document_id, ingredient_product_id, description, quantity, unit, unit_price) values
  ('7f000000-0000-0000-0000-0000000000a1', '7d000000-0000-0000-0000-0000000000a1', '7e000000-0000-0000-0000-0000000000b1', 'Burro', 5, 'kg', 10.00),
  ('7f000000-0000-0000-0000-0000000000a2', '7d000000-0000-0000-0000-0000000000a2', '7e000000-0000-0000-0000-0000000000b1', 'Burro', 5, 'kg', 11.00),
  ('7f000000-0000-0000-0000-0000000000a3', '7d000000-0000-0000-0000-0000000000a3', '7e000000-0000-0000-0000-0000000000b1', 'Burro', 5, 'kg', 12.00);

select pg_temp.act_as('71111111-1111-1111-1111-111111111111');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 1, 'kg', 'order_receipt')$q$,
  'P0216', 'IPE-8a order_receipt solo dalla ricezione');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 1, 'kg', 'unknown')$q$,
  'P0216', 'IPE-8b unknown solo dal backfill');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 1, 'kg', 'price_list')$q$,
  'P0216', 'IPE-8c il listino non scrive la cache');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 1, 'kg', 'manual', '7f000000-0000-0000-0000-0000000000a1')$q$,
  'P0215', 'IPE-8d un prezzo a mano non ha documento');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 10, 'kg', 'invoice', null)$q$,
  'P0215', 'IPE-8e fattura senza riga');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 9.99, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a1')$q$,
  'P0215', 'IPE-8f prezzo diverso dalla riga di fattura');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f1', 10, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a1')$q$,
  'P0215', 'IPE-8g riga di fattura di un altro ingrediente');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 11, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a2')$q$,
  'P0215', 'IPE-8h fattura con anomalie (non verificata)');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 12, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a3')$q$,
  'P0215', 'IPE-8i DDT non è una fattura');

do $$ declare v1 uuid; v2 uuid; p numeric; n int; begin
  v1 := record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 10, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a1');
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000b1';
  assert p = 0.01, 'IPE-8j: fattura in kg, burro in g → 0.01 €/g (conversione nel DB), trovato ' || p;
  assert (select source::text || '|' || source_id::text from ingredient_price_events where id = v1)
       = 'invoice|7f000000-0000-0000-0000-0000000000a1', 'IPE-8k: evento invoice con source_id = riga del documento';
  v2 := record_ingredient_price('7e000000-0000-0000-0000-0000000000b1', 10, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a1');
  assert v2 = v1, 'IPE-8l: riapplicare la stessa riga restituisce lo stesso evento';
  select count(*) into n from ingredient_price_events where source = 'invoice' and source_id = '7f000000-0000-0000-0000-0000000000a1';
  assert n = 1, 'IPE-8m: nessun evento duplicato per la stessa riga, trovati ' || n;
end $$;

-- B non applica la fattura di A
select pg_temp.act_as('73333333-3333-3333-3333-333333333333');
select pg_temp.expect_error(
  $q$select record_ingredient_price('7e000000-0000-0000-0000-0000000000f9', 10, 'kg', 'invoice', '7f000000-0000-0000-0000-0000000000a1')$q$,
  'P0215', 'IPE-8n fattura di un''altra org');

-- ═════════════ 9. ricezione marketplace → evento order_receipt ═══════════════
reset role;
insert into supplier_customer_connections (id, customer_org_id, supplier_org_id, status)
values ('7b000000-0000-0000-0000-0000000000c1', '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '7ccccccc-cccc-cccc-cccc-cccccccccccc', 'active');
insert into supplier_catalog_items (id, supplier_org_id, name, unit, unit_price, is_active) values
  ('7c000000-0000-0000-0000-0000000000a7', '7ccccccc-cccc-cccc-cccc-cccccccccccc', 'Lievito IPE',  'kg', 4.00, true),
  ('7c000000-0000-0000-0000-0000000000a8', '7ccccccc-cccc-cccc-cccc-cccccccccccc', 'Nocciole IPE', 'kg', 15.00, true);

select pg_temp.act_as('71111111-1111-1111-1111-111111111111');
select place_marketplace_order('7b000000-0000-0000-0000-0000000000c1',
  '[{"catalog_item_id":"7c000000-0000-0000-0000-0000000000a7","quantity":2},
    {"catalog_item_id":"7c000000-0000-0000-0000-0000000000a8","quantity":1}]'::jsonb, null, 'ipe-key-1');

select pg_temp.act_as('74444444-4444-4444-4444-444444444444');
do $$ declare v_id uuid; begin
  select id into v_id from marketplace_orders where idempotency_key = 'ipe-key-1';
  update marketplace_orders set status = 'accepted'       where id = v_id;
  update marketplace_orders set status = 'in_preparation' where id = v_id;
  update marketplace_orders set status = 'shipped'        where id = v_id;
  update marketplace_orders set status = 'delivered'      where id = v_id;
end $$;

select pg_temp.act_as('71111111-1111-1111-1111-111111111111');
do $$ declare v_id uuid; v_po uuid; r record; p numeric; n int; v_nut uuid; begin
  select id into v_id from marketplace_orders where idempotency_key = 'ipe-key-1';
  v_po := receive_marketplace_order(v_id);

  select * into r from ingredient_price_events
  where ingredient_product_id = '7e000000-0000-0000-0000-0000000000a7' order by seq desc limit 1;
  assert r.source = 'order_receipt' and r.source_id = v_po and r.unit = 'kg' and r.unit_price = 4.00
     and r.recorded_by = '71111111-1111-1111-1111-111111111111',
    'IPE-9a: ricezione → evento order_receipt (source_id = PO specchio, unità e prezzo della riga, autore)';
  select unit_price into p from ingredient_products where id = '7e000000-0000-0000-0000-0000000000a7';
  assert p = 0.004, 'IPE-9b: proiezione convertita 4 €/kg → 0.004 €/g, trovato ' || p;

  -- prodotto creato dalla ricezione: un solo evento, order_receipt (mai un `unknown`)
  select id into v_nut from ingredient_products
  where organization_id = '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and name = 'Nocciole IPE';
  select count(*) into n from ingredient_price_events where ingredient_product_id = v_nut;
  assert n = 1, 'IPE-9c: prodotto creato dalla ricezione → un solo evento, trovati ' || n;
  assert (select source from ingredient_price_events where ingredient_product_id = v_nut) = 'order_receipt',
    'IPE-9d: l''unico evento del prodotto creato è order_receipt';
  assert (select unit_price from ingredient_products where id = v_nut) = 15.00, 'IPE-9e: prezzo del prodotto creato = riga';

  -- idempotenza della ricezione: nessun evento in più
  perform receive_marketplace_order(v_id);
  select count(*) into n from ingredient_price_events where source = 'order_receipt' and source_id = v_po;
  assert n = 2, 'IPE-9f: doppia ricezione → nessun evento duplicato, trovati ' || n;
end $$;

reset role;
do $$ begin raise notice 'ingredient_price_events: OK'; end $$;

rollback;
