-- =============================================================================
-- ddt_two_documents_one_order.test.sql — due DDT, un ordine (100, opzione b).
--   Un solo ricevimento per l'ordine (061); ogni conferma con un documento carica SOLO
--   le righe di quel documento (collegamenti persistenti document_line_items →
--   purchase_receipt_lines, con le parti per lotto e fuori ordine).
--   1) 5801: zucchero 8 su 10 caricato; farina lasciata a 0, poi bozza di 4 kg;
--   2) ricevuto della riga d'ordine visto e cambiato (seen_order_received) = P0290
--      'order', nessun effetto;
--   3) 5802 sulla stessa sessione: riga NUOVA agganciata alla riga d'ordine anche se
--      quella del 5801 l'ha già adottata; 2 kg sull'ordine + 3 kg fuori ordine con la
--      stessa scadenza; la farina in bozza del 5801 NON si carica; esito `posted` =
--      tutti e soli i movimenti; ordine 10/10; ricevimento 'partial';
--   4) il 5802 senza il ricevimento visto: il documento si ritrova dalle sue righe
--      già nella sessione → P0290 (nessun secondo ricevimento);
--   5) poi il 5801: la farina sale una volta sola (4 kg), lo zucchero no;
--   6) percorso che conferma ESPLICITAMENTE tutto il ricevimento (complete_purchase_receipt):
--      invariato, carica ogni quantità non caricata.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '58000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'ddt2-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('58000000-1111-4000-8000-00000000000a', 'DDT2 Org', 'ddt2-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('58000000-1111-4000-8000-00000000000a', '58000000-0000-4000-8000-0000000000a1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('58000000-5555-4000-8000-0000000000a1', '58000000-1111-4000-8000-00000000000a', 'Molino DDT2', 'molino-ddt2@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('58000000-2222-4000-8000-0000000000f1', '58000000-1111-4000-8000-00000000000a', '58000000-5555-4000-8000-0000000000a1', 'Farina 00', 'kg'),
  ('58000000-2222-4000-8000-0000000000c1', '58000000-1111-4000-8000-00000000000a', '58000000-5555-4000-8000-0000000000a1', 'Zucchero', 'kg');
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('58000000-9999-4000-8000-0000000000a1', '58000000-1111-4000-8000-00000000000a', '58000000-5555-4000-8000-0000000000a1', 'confirmed', current_date, now(), '58000000-0000-4000-8000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('58000000-eeee-4000-8000-0000000000f1', '58000000-9999-4000-8000-0000000000a1', '58000000-2222-4000-8000-0000000000f1', 10, 0, 'kg'),
  ('58000000-eeee-4000-8000-0000000000c1', '58000000-9999-4000-8000-0000000000a1', '58000000-2222-4000-8000-0000000000c1', 10, 0, 'kg');
insert into commercial_documents (id, organization_id, supplier_id, document_type, document_number, document_date, uploaded_by_org_id, purchase_order_id) values
  ('58000000-dddd-4000-8000-000000005801', '58000000-1111-4000-8000-00000000000a', '58000000-5555-4000-8000-0000000000a1', 'delivery_note', '5801', current_date, '58000000-1111-4000-8000-00000000000a', '58000000-9999-4000-8000-0000000000a1'),
  ('58000000-dddd-4000-8000-000000005802', '58000000-1111-4000-8000-00000000000a', '58000000-5555-4000-8000-0000000000a1', 'delivery_note', '5802', current_date, '58000000-1111-4000-8000-00000000000a', '58000000-9999-4000-8000-0000000000a1');
insert into document_line_items (document_id, position, description) values
  ('58000000-dddd-4000-8000-000000005801', 1, 'FARINA 00'),
  ('58000000-dddd-4000-8000-000000005801', 2, 'ZUCCHERO'),
  ('58000000-dddd-4000-8000-000000005802', 1, 'ZUCCHERO');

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
create or replace function pg_temp.cmd(p_number text, p_doc text, p_lines jsonb, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_build_object('mode', 'receive', 'supplier_id', '58000000-5555-4000-8000-0000000000a1', 'ddt_number', p_number,
                            'ddt_date', current_date::text, 'order_id', '58000000-9999-4000-8000-0000000000a1',
                            'document_id', '58000000-dddd-4000-8000-00000000' || p_doc, 'lines', p_lines) || p_extra;
$$;
create or replace function pg_temp.stock(p_product text) returns numeric language sql as $$
  select coalesce((select current_quantity from inventory_levels where ingredient_product_id = ('58000000-2222-4000-8000-0000000000' || p_product)::uuid), 0);
$$;
create or replace function pg_temp.moves() returns text language sql as $$
  select coalesce(string_agg(p.name || ' ' || (m.quantity_delta)::numeric(12,1), ', ' order by p.name, m.quantity_delta), '')
    from inventory_movements m join ingredient_products p on p.id = m.ingredient_product_id
   where m.organization_id = '58000000-1111-4000-8000-00000000000a';
$$;
create temp table t (k text primary key, v text);
grant all on t to authenticated;

select pg_temp.act_as('58000000-0000-4000-8000-0000000000a1');

-- ── 1) 5801: zucchero 8 caricato, farina a 0 (aperta) ────────────────────────
do $$
declare r jsonb; v_session uuid;
begin
  r := public.receive_delivery_note(pg_temp.cmd('5801', '5801', jsonb_build_array(
    jsonb_build_object('key', '5801·code:far1', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000f1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 0, 'order_line_id', '58000000-eeee-4000-8000-0000000000f1', 'position', 1,
                       'open_reason', 'confezione da convertire'),
    jsonb_build_object('key', '5801·code:zuc1', 'description', 'ZUCCHERO', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000c1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 8, 'order_line_id', '58000000-eeee-4000-8000-0000000000c1', 'position', 2,
                       'expiry', '2027-06-30'))), null);
  v_session := (r->>'receipt_id')::uuid;
  insert into t values ('session', v_session::text);
  if pg_temp.moves() <> 'Zucchero 8.0' then raise exception '[1] movimenti: %', pg_temp.moves(); end if;
  -- bozza della farina sul 5801: 4 kg ricevuti, nessun carico
  r := public.receive_delivery_note(pg_temp.cmd('5801', '5801', jsonb_build_array(
    jsonb_build_object('key', '5801·code:far1', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000f1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 4, 'position', 1,
                       'line_id', (select id from purchase_receipt_lines where receipt_id = v_session and document_key = '5801·code:far1'))),
    jsonb_build_object('receipt_id', v_session, 'draft', true)), null);
  if pg_temp.moves() <> 'Zucchero 8.0' then raise exception '[1] la bozza ha caricato: %', pg_temp.moves(); end if;
  if (select qty_received::text || '/' || qty_posted::text from purchase_receipt_lines where receipt_id = v_session and document_key = '5801·code:far1') <> '4.0000/0.0000' then
    raise exception '[1] farina in bozza non 4/0';
  end if;
end $$;

-- ── 2) ricevuto della riga d'ordine visto ≠ attuale → P0290, nessun effetto ──
select pg_temp.expect_error(format($q$select public.receive_delivery_note(pg_temp.cmd('5802', '5802', jsonb_build_array(
    jsonb_build_object('key', '5802·code:zuc1', 'description', 'ZUCCHERO', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000c1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 5, 'extra', 3, 'order_line_id', '58000000-eeee-4000-8000-0000000000c1', 'position', 1,
                       'seen_order_received', 7)), jsonb_build_object('receipt_id', %L)), null)$q$, (select v from t where k = 'session')),
  array['P0290'], '2 residuo cambiato');
do $$ begin
  if pg_temp.moves() <> 'Zucchero 8.0' then raise exception '[2] effetti dopo P0290: %', pg_temp.moves(); end if;
  if exists (select 1 from purchase_receipt_lines where document_key like '5802%') then raise exception '[2] righe del 5802 rimaste'; end if;
end $$;

-- ── 3) 5802: carica solo il 5802 ─────────────────────────────────────────────
do $$
declare r jsonb; v_session uuid := (select v from t where k = 'session')::uuid; v_flour0 numeric := pg_temp.stock('f1'); v_sugar0 numeric := pg_temp.stock('c1');
begin
  r := public.receive_delivery_note(pg_temp.cmd('5802', '5802', jsonb_build_array(
    jsonb_build_object('key', '5802·code:zuc1', 'description', 'ZUCCHERO', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000c1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 5, 'extra', 3, 'order_line_id', '58000000-eeee-4000-8000-0000000000c1', 'position', 1,
                       'seen_order_received', 8, 'expiry', '2027-06-30')),
    jsonb_build_object('receipt_id', v_session)), null);
  if (r->>'receipt_id')::uuid <> v_session then raise exception '[3] un secondo ricevimento'; end if;
  if pg_temp.moves() <> 'Zucchero 2.0, Zucchero 3.0, Zucchero 8.0' then raise exception '[3] movimenti: %', pg_temp.moves(); end if;
  -- la ricevuta (`posted`): tutti e soli i movimenti della conferma
  if (select string_agg((x->>'key') || '=' || (x->>'quantity')::numeric(12,1) || ':' || (x->>'off_order'), ', ' order by x->>'key') from jsonb_array_elements(r->'posted') x)
     <> '5802·code:zuc1=2.0:false, 5802·code:zuc1#fuori-ordine=3.0:true' then
    raise exception '[3] posted: %', r->'posted';
  end if;
  if pg_temp.stock('c1') <> v_sugar0 + 5 or pg_temp.stock('f1') <> v_flour0 then raise exception '[3] giacenze'; end if;
  if (select quantity_received from order_line_items where id = '58000000-eeee-4000-8000-0000000000c1') <> 10 then raise exception '[3] ordine zucchero non 10/10'; end if;
  if (select quantity_received from order_line_items where id = '58000000-eeee-4000-8000-0000000000f1') <> 0 then raise exception '[3] ordine farina mosso'; end if;
  -- riga nuova sulla riga d'ordine (quella del 5801 l'ha già adottata); la parte fuori ordine non la tocca
  if (select order_line_item_id from purchase_receipt_lines where receipt_id = v_session and document_key = '5802·code:zuc1') is distinct from '58000000-eeee-4000-8000-0000000000c1' then
    raise exception '[3] riga del 5802 non agganciata alla riga d''ordine';
  end if;
  if (select order_line_item_id from purchase_receipt_lines where receipt_id = v_session and document_key = '5802·code:zuc1#fuori-ordine') is not null then
    raise exception '[3] la parte fuori ordine tocca l''ordine';
  end if;
  -- la farina del 5801 resta bozza
  if (select qty_received::text || '/' || qty_posted::text from purchase_receipt_lines where receipt_id = v_session and document_key = '5801·code:far1') <> '4.0000/0.0000' then
    raise exception '[3] la farina del 5801 non è più una bozza';
  end if;
  -- provenienza: la riga del documento 5802 punta alla sua riga del ricevimento
  if (select l.document_key from document_line_items d join purchase_receipt_lines l on l.id = d.receipt_line_id
       where d.document_id = '58000000-dddd-4000-8000-000000005802') <> '5802·code:zuc1' then
    raise exception '[3] provenienza del 5802';
  end if;
  -- lotti: la stessa scadenza per le due parti
  if (select string_agg(b.expiry_date::text || '=' || b.quantity_received::numeric(12,1), ', ' order by b.quantity_received)
        from ingredient_batches b join purchase_receipt_lines l on l.id = b.receipt_line_id
       where l.receipt_id = v_session and l.document_key like '5802%') <> '2027-06-30=2.0, 2027-06-30=3.0' then
    raise exception '[3] lotti del 5802';
  end if;
  if (select status from purchase_receipts where id = v_session) <> 'partial' then raise exception '[3] ricevimento non partial con la farina in bozza'; end if;
end $$;

-- ── 4) il 5802 senza il ricevimento visto: ritrovato dalle sue righe → P0290 ──
select pg_temp.expect_error($q$select public.receive_delivery_note(pg_temp.cmd('5802', '5802', jsonb_build_array(
    jsonb_build_object('key', '5802·code:zuc9', 'description', 'ZUCCHERO', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000c1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 1, 'position', 1))), null)$q$,
  array['P0290'], '4 documento ritrovato dalle sue righe');
do $$ begin
  if (select count(*) from purchase_receipts where organization_id = '58000000-1111-4000-8000-00000000000a') <> 1 then raise exception '[4] un secondo ricevimento'; end if;
end $$;

-- ── 5) poi il 5801: la farina sale una sola volta ────────────────────────────
do $$
declare r jsonb; v_session uuid := (select v from t where k = 'session')::uuid; v_flour0 numeric := pg_temp.stock('f1');
begin
  r := public.receive_delivery_note(pg_temp.cmd('5801', '5801', jsonb_build_array(
    jsonb_build_object('key', '5801·code:far1', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000f1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 4, 'position', 1, 'seen_order_received', 0,
                       'line_id', (select id from purchase_receipt_lines where receipt_id = v_session and document_key = '5801·code:far1'))),
    jsonb_build_object('receipt_id', v_session)), null);
  if pg_temp.moves() <> 'Farina 00 4.0, Zucchero 2.0, Zucchero 3.0, Zucchero 8.0' then raise exception '[5] movimenti: %', pg_temp.moves(); end if;
  if jsonb_array_length(r->'posted') <> 1 or r->'posted'->0->>'key' <> '5801·code:far1' then raise exception '[5] posted: %', r->'posted'; end if;
  if pg_temp.stock('f1') <> v_flour0 + 4 then raise exception '[5] farina'; end if;
  -- doppio tocco con lo stesso comando (nuova chiave): niente da caricare, nessun movimento
  begin
    perform public.receive_delivery_note(pg_temp.cmd('5801', '5801', jsonb_build_array(
      jsonb_build_object('key', '5801·code:far1', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000f1',
                         'unit', 'kg', 'seen_posted', 0, 'quantity', 4, 'position', 1,
                         'line_id', (select id from purchase_receipt_lines where receipt_id = v_session and document_key = '5801·code:far1'))),
      jsonb_build_object('receipt_id', v_session)), null);
  exception when sqlstate 'P0290' then null;  -- già caricato: lo stato visto non è più quello
  end;
  if pg_temp.moves() <> 'Farina 00 4.0, Zucchero 2.0, Zucchero 3.0, Zucchero 8.0' then raise exception '[5] doppio tocco: %', pg_temp.moves(); end if;
end $$;

-- ── 6) conferma esplicita dell'intero ricevimento: invariata ─────────────────
do $$
declare v_session uuid := (select v from t where k = 'session')::uuid; v_flour0 numeric := pg_temp.stock('f1');
begin
  -- una nuova bozza sul 5801 (farina 4 → 6) e la conferma di TUTTO dal sito
  perform public.receive_delivery_note(pg_temp.cmd('5801', '5801', jsonb_build_array(
    jsonb_build_object('key', '5801·code:far1', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '58000000-2222-4000-8000-0000000000f1',
                       'unit', 'kg', 'seen_posted', 4, 'quantity', 6, 'position', 1,
                       'line_id', (select id from purchase_receipt_lines where receipt_id = v_session and document_key = '5801·code:far1'))),
    jsonb_build_object('receipt_id', v_session, 'draft', true)), null);
  perform public.complete_purchase_receipt(v_session);
  if pg_temp.stock('f1') <> v_flour0 + 2 then raise exception '[6] la conferma intera non ha caricato la bozza'; end if;
  if exists (select 1 from purchase_receipt_lines where receipt_id = v_session and qty_received > qty_posted) then raise exception '[6] resta qualcosa non caricato'; end if;
end $$;

-- ── 7) la funzione interna non è chiamabile dall'app ─────────────────────────
select pg_temp.expect_error($q$select public.post_receipt_lines(gen_random_uuid(), null)$q$, array['42501'], '7 post_receipt_lines non concessa');

reset role;
rollback;
\echo '✓ ddt_two_documents_one_order: 7 casi'
