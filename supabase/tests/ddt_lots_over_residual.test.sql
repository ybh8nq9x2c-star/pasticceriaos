-- =============================================================================
-- ddt_lots_over_residual.test.sql — una riga del DDT con più lotti oltre il residuo dell'ordine (100).
--   La quantità sull'ordine riempie i lotti NELL'ORDINE DEL DDT; ciò che di un lotto resta oltre entra fuori
--   ordine con lo STESSO lotto e la stessa scadenza. Regola fissa, uguale in anteprima (splitLotsOnOrder).
--   1) residuo 2, DDT 5 = A 1 + B 4: A 1 e B 1 sull'ordine, B 3 fuori; giacenza +5, ordine +2, lotti A 1 e
--      B 4 con le scadenze; la farina in bozza di un ALTRO DDT resta bozza; le parti risalgono alla stessa
--      riga del DDT; `posted` = movimenti, nell'ordine del DDT;
--   2) la stessa conferma ripetuta (nuova chiave): nessun movimento in più;
--   3) residuo che finisce sul confine di un lotto (1 = A): B tutto fuori ordine, nessuna parte a zero;
--   4) residuo a zero: la riga principale a zero, tutti i lotti fuori ordine; l'ordine non si muove;
--   5) riga già caricata in parte + parte fuori ordine (senza lotti): si carica la differenza, il resto fuori;
--      con più lotti invece P0290 (i lotti di una riga caricata non cambiano);
--   6) prima una bozza divisa, poi la conferma ricomposta senza lotti (`lots: []`): le parti non caricate spariscono.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '59000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'ddtlot-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('59000000-1111-4000-8000-00000000000a', 'DDT lotti Org', 'ddt-lotti-org', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('59000000-1111-4000-8000-00000000000a', '59000000-0000-4000-8000-0000000000a1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('59000000-5555-4000-8000-0000000000a1', '59000000-1111-4000-8000-00000000000a', 'Molino lotti', 'molino-lotti@test.local');
insert into ingredient_products (id, organization_id, supplier_id, name, unit) values
  ('59000000-2222-4000-8000-0000000000f1', '59000000-1111-4000-8000-00000000000a', '59000000-5555-4000-8000-0000000000a1', 'Farina 00', 'kg'),
  ('59000000-2222-4000-8000-0000000000c1', '59000000-1111-4000-8000-00000000000a', '59000000-5555-4000-8000-0000000000a1', 'Zucchero', 'kg');
-- quattro ordini: residuo 2 (+ farina), residuo 1, residuo 0, riga caricata in parte
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by)
select ('59000000-9999-4000-8000-0000000000' || n)::uuid, '59000000-1111-4000-8000-00000000000a', '59000000-5555-4000-8000-0000000000a1',
       'confirmed', current_date, now(), '59000000-0000-4000-8000-0000000000a1'
  from unnest(array['a1', 'a2', 'a3', 'a4', 'a5']) n;
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
  ('59000000-eeee-4000-8000-0000000000f1', '59000000-9999-4000-8000-0000000000a1', '59000000-2222-4000-8000-0000000000f1', 10, 0, 'kg'),
  ('59000000-eeee-4000-8000-0000000000c1', '59000000-9999-4000-8000-0000000000a1', '59000000-2222-4000-8000-0000000000c1', 2, 0, 'kg'),
  ('59000000-eeee-4000-8000-0000000000c2', '59000000-9999-4000-8000-0000000000a2', '59000000-2222-4000-8000-0000000000c1', 1, 0, 'kg'),
  ('59000000-eeee-4000-8000-0000000000c3', '59000000-9999-4000-8000-0000000000a3', '59000000-2222-4000-8000-0000000000c1', 3, 3, 'kg'),
  ('59000000-eeee-4000-8000-0000000000c4', '59000000-9999-4000-8000-0000000000a4', '59000000-2222-4000-8000-0000000000c1', 10, 0, 'kg'),
  ('59000000-eeee-4000-8000-0000000000c5', '59000000-9999-4000-8000-0000000000a5', '59000000-2222-4000-8000-0000000000c1', 10, 0, 'kg');
insert into commercial_documents (id, organization_id, supplier_id, document_type, document_number, document_date, uploaded_by_org_id, purchase_order_id)
select ('59000000-dddd-4000-8000-00000000' || d)::uuid, '59000000-1111-4000-8000-00000000000a', '59000000-5555-4000-8000-0000000000a1',
       'delivery_note', d, current_date, '59000000-1111-4000-8000-00000000000a', ('59000000-9999-4000-8000-0000000000' || o)::uuid
  from (values ('5901', 'a1'), ('5902', 'a1'), ('5903', 'a2'), ('5904', 'a3'), ('5905', 'a4'), ('5906', 'a5')) v(d, o);
insert into document_line_items (document_id, position, description) values
  ('59000000-dddd-4000-8000-000000005901', 1, 'FARINA 00'),
  ('59000000-dddd-4000-8000-000000005902', 1, 'ZUCCHERO'),
  ('59000000-dddd-4000-8000-000000005903', 1, 'ZUCCHERO'),
  ('59000000-dddd-4000-8000-000000005904', 1, 'ZUCCHERO'),
  ('59000000-dddd-4000-8000-000000005905', 1, 'ZUCCHERO'),
  ('59000000-dddd-4000-8000-000000005906', 1, 'ZUCCHERO');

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
create or replace function pg_temp.cmd(p_doc text, p_order text, p_lines jsonb, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_build_object('mode', 'receive', 'supplier_id', '59000000-5555-4000-8000-0000000000a1', 'ddt_number', p_doc,
                            'ddt_date', current_date::text, 'order_id', '59000000-9999-4000-8000-0000000000' || p_order,
                            'document_id', '59000000-dddd-4000-8000-00000000' || p_doc, 'lines', p_lines) || p_extra;
$$;
-- La riga dello zucchero del DDT p_doc: 5 kg in due lotti (A 1, B 4) con scadenze diverse.
create or replace function pg_temp.sugar(p_doc text, p_oli text, p_seen numeric, p_extra numeric, p_line jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('key', p_doc || '·code:zuc', 'description', 'ZUCCHERO', 'link', 'existing',
    'product_id', '59000000-2222-4000-8000-0000000000c1', 'unit', 'kg', 'seen_posted', 0, 'quantity', 5, 'extra', p_extra,
    'order_line_id', '59000000-eeee-4000-8000-0000000000' || p_oli, 'position', 1, 'seen_order_received', p_seen,
    'lots', jsonb_build_array(jsonb_build_object('lot', 'LZA', 'expiry', '2027-03-31', 'quantity', 1),
                              jsonb_build_object('lot', 'LZB', 'expiry', '2027-09-30', 'quantity', 4)))) || p_line;
$$;
create or replace function pg_temp.stock(p_product text) returns numeric language sql as $$
  select coalesce((select current_quantity from inventory_levels where ingredient_product_id = ('59000000-2222-4000-8000-0000000000' || p_product)::uuid), 0);
$$;
-- Le parti di una riga del DDT: chiave (senza il prefisso), quantità, lotto, scadenza, sull'ordine/fuori, caricato.
create or replace function pg_temp.parts(p_doc text) returns text language sql as $$
  select string_agg(coalesce(nullif(substring(l.document_key from '#.*$'), ''), 'riga') || '=' || l.qty_received::numeric(12,1) || ' ' || coalesce(l.lot_number, '-')
                    || ' ' || coalesce(l.expiry_date::text, '-') || ' ' || case when l.off_order then 'fuori' when l.order_line_item_id is null then 'senza' else 'ordine' end
                    || ' ' || l.qty_posted::numeric(12,1), ', '
                    -- la chiave fa da spareggio fra due righe principali dello stesso DDT (stesso sort_order)
                    order by l.part_of is not null, coalesce(substring(l.document_key from '#lotto-(\d+)')::int, 1), l.document_key like '%#fuori-ordine', l.document_key)
    from purchase_receipt_lines l where l.document_key like p_doc || '·%';
$$;
create or replace function pg_temp.batches(p_doc text) returns text language sql as $$
  select string_agg(b.lot_number || ' ' || b.expiry_date || ' ' || b.quantity_received::numeric(12,1), ', ' order by b.lot_number, b.quantity_received)
    from ingredient_batches b join purchase_receipt_lines l on l.id = b.receipt_line_id where l.document_key like p_doc || '·%';
$$;
create or replace function pg_temp.moves(p_doc text) returns text language sql as $$
  select string_agg(m.quantity_delta::numeric(12,1)::text, ', ' order by m.quantity_delta)
    from inventory_movements m  -- i movimenti puntano al ricevimento: ogni caso ha il suo ordine, quindi il suo ricevimento
   where m.reference_type = 'purchase_receipt'
     and m.reference_id = (select receipt_id from purchase_receipt_lines where document_key like p_doc || '·%' limit 1);
$$;
create temp table t (k text primary key, v text);
grant all on t to authenticated;

select pg_temp.act_as('59000000-0000-4000-8000-0000000000a1');

-- ── 1) residuo 2, DDT A 1 + B 4 ──────────────────────────────────────────────
do $$
declare r jsonb; v_session uuid; v_sugar0 numeric := pg_temp.stock('c1'); v_flour0 numeric := pg_temp.stock('f1'); v_parent uuid;
begin
  -- la bozza della farina sul 5901 (un altro DDT dello stesso ordine)
  r := public.receive_delivery_note(pg_temp.cmd('5901', 'a1', jsonb_build_array(
    jsonb_build_object('key', '5901·code:far', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '59000000-2222-4000-8000-0000000000f1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 4, 'order_line_id', '59000000-eeee-4000-8000-0000000000f1', 'position', 1)),
    jsonb_build_object('draft', true)), null);
  v_session := (r->>'receipt_id')::uuid;
  insert into t values ('session', v_session::text);
  r := public.receive_delivery_note(pg_temp.cmd('5902', 'a1', jsonb_build_array(pg_temp.sugar('5902', 'c1', 0, 3)),
                                                jsonb_build_object('receipt_id', v_session)), null);
  insert into t values ('cmd1', pg_temp.cmd('5902', 'a1', jsonb_build_array(pg_temp.sugar('5902', 'c1', 0, 3)), jsonb_build_object('receipt_id', v_session))::text);
  if (r->>'receipt_id')::uuid <> v_session then raise exception '[1] un secondo ricevimento'; end if;
  if pg_temp.parts('5902') <> 'riga=1.0 LZA 2027-03-31 ordine 1.0, #lotto-2=1.0 LZB 2027-09-30 ordine 1.0, #lotto-2#fuori-ordine=3.0 LZB 2027-09-30 fuori 3.0' then
    raise exception '[1] parti: %', pg_temp.parts('5902');
  end if;
  if pg_temp.stock('c1') <> v_sugar0 + 5 then raise exception '[1] magazzino zucchero % (atteso +5)', pg_temp.stock('c1') - v_sugar0; end if;
  if (select quantity_received from order_line_items where id = '59000000-eeee-4000-8000-0000000000c1') <> 2 then raise exception '[1] ordine non +2'; end if;
  if pg_temp.batches('5902') <> 'LZA 2027-03-31 1.0, LZB 2027-09-30 1.0, LZB 2027-09-30 3.0' then raise exception '[1] lotti: %', pg_temp.batches('5902'); end if;
  -- lotto B in tutto 4 kg, lotto A 1 kg
  if (select sum(quantity_received) from ingredient_batches where organization_id = '59000000-1111-4000-8000-00000000000a' and lot_number = 'LZB') <> 4
     or (select sum(quantity_received) from ingredient_batches where organization_id = '59000000-1111-4000-8000-00000000000a' and lot_number = 'LZA') <> 1 then
    raise exception '[1] somme per lotto';
  end if;
  -- `posted` = i movimenti, nell'ordine del DDT, con sull'ordine/fuori
  if (select string_agg(coalesce(nullif(substring(x->>'key' from '#.*$'), ''), 'riga') || '=' || (x->>'quantity')::numeric(12,1) || ' ' || (x->>'lot') || ' ' || (x->>'off_order'), ', ' order by o)
        from jsonb_array_elements(r->'posted') with ordinality e(x, o))
     <> 'riga=1.0 LZA false, #lotto-2=1.0 LZB false, #lotto-2#fuori-ordine=3.0 LZB true' then
    raise exception '[1] posted: %', r->'posted';
  end if;
  if pg_temp.moves('5902') <> '1.0, 1.0, 3.0' then raise exception '[1] movimenti: %', pg_temp.moves('5902'); end if;
  -- le parti risalgono alla stessa riga del DDT
  v_parent := (select id from purchase_receipt_lines where document_key = '5902·code:zuc');
  if (select count(*) from purchase_receipt_lines where part_of = v_parent) <> 2 then raise exception '[1] parti non della stessa riga'; end if;
  if (select receipt_line_id from document_line_items where document_id = '59000000-dddd-4000-8000-000000005902') <> v_parent then raise exception '[1] provenienza'; end if;
  -- la farina dell'altro DDT resta bozza
  if pg_temp.stock('f1') <> v_flour0 or (select qty_received::text || '/' || qty_posted::text from purchase_receipt_lines where document_key = '5901·code:far') <> '4.0000/0.0000' then
    raise exception '[1] la farina non è più una bozza';
  end if;
  if (select status from purchase_receipts where id = v_session) <> 'partial' then raise exception '[1] ricevimento non partial'; end if;
end $$;

-- ── 2) la stessa conferma ripetuta: niente di nuovo ──────────────────────────
do $$
declare v_before text := pg_temp.moves('5902'); v_stock numeric := pg_temp.stock('c1');
begin
  begin
    perform public.receive_delivery_note((select v from t where k = 'cmd1')::jsonb, null);
  exception when sqlstate 'P0290' then null;  -- il residuo visto (0) non è più quello: rifiutata senza effetti
  end;
  if pg_temp.moves('5902') <> v_before or pg_temp.stock('c1') <> v_stock then raise exception '[2] secondo carico: %', pg_temp.moves('5902'); end if;
  if (select quantity_received from order_line_items where id = '59000000-eeee-4000-8000-0000000000c1') <> 2 then raise exception '[2] ordine mosso'; end if;
end $$;

-- ── 3) residuo 1 = lotto A: B tutto fuori ordine ─────────────────────────────
do $$ begin
  perform public.receive_delivery_note(pg_temp.cmd('5903', 'a2', jsonb_build_array(pg_temp.sugar('5903', 'c2', 0, 4))), null);
  if pg_temp.parts('5903') <> 'riga=1.0 LZA 2027-03-31 ordine 1.0, #lotto-2#fuori-ordine=4.0 LZB 2027-09-30 fuori 4.0' then
    raise exception '[3] parti: %', pg_temp.parts('5903');
  end if;
  if (select quantity_received from order_line_items where id = '59000000-eeee-4000-8000-0000000000c2') <> 1 then raise exception '[3] ordine'; end if;
end $$;

-- ── 4) residuo zero: tutto fuori ordine, la riga principale a zero ───────────
do $$ begin
  perform public.receive_delivery_note(pg_temp.cmd('5904', 'a3', jsonb_build_array(pg_temp.sugar('5904', 'c3', 3, 5))), null);
  if pg_temp.parts('5904') <> 'riga=0.0 LZA 2027-03-31 ordine 0.0, #fuori-ordine=1.0 LZA 2027-03-31 fuori 1.0, #lotto-2#fuori-ordine=4.0 LZB 2027-09-30 fuori 4.0' then
    raise exception '[4] parti: %', pg_temp.parts('5904');
  end if;
  if pg_temp.moves('5904') <> '1.0, 4.0' then raise exception '[4] movimenti: %', pg_temp.moves('5904'); end if;
  if (select quantity_received from order_line_items where id = '59000000-eeee-4000-8000-0000000000c3') <> 3 then raise exception '[4] ordine mosso'; end if;
end $$;

-- ── 5) riga caricata in parte + parte fuori ordine ───────────────────────────
do $$
declare r jsonb; v_line uuid; v_session uuid;
begin
  r := public.receive_delivery_note(pg_temp.cmd('5905', 'a4', jsonb_build_array(jsonb_build_object('key', '5905·code:zuc', 'description', 'ZUCCHERO',
    'link', 'existing', 'product_id', '59000000-2222-4000-8000-0000000000c1', 'unit', 'kg', 'seen_posted', 0, 'quantity', 8,
    'order_line_id', '59000000-eeee-4000-8000-0000000000c4', 'position', 1, 'seen_order_received', 0, 'lot', 'LZC'),
    -- una seconda riga lasciata aperta: il ricevimento resta aperto
    jsonb_build_object('key', '5905·code:far', 'description', 'FARINA 00', 'link', 'existing', 'product_id', '59000000-2222-4000-8000-0000000000f1',
                       'unit', 'kg', 'seen_posted', 0, 'quantity', 0, 'position', 2, 'open_reason', 'quantità da indicare'))), null);
  v_session := (r->>'receipt_id')::uuid;
  v_line := (select id from purchase_receipt_lines where document_key = '5905·code:zuc');
  if (select status from purchase_receipts where id = v_session) = 'completed' then raise exception '[5] ricevimento già chiuso'; end if;
  -- arrivati 12 in tutto: 2 sul residuo, 2 fuori ordine
  r := public.receive_delivery_note(pg_temp.cmd('5905', 'a4', jsonb_build_array(jsonb_build_object('key', '5905·code:zuc', 'description', 'ZUCCHERO',
    'link', 'existing', 'product_id', '59000000-2222-4000-8000-0000000000c1', 'unit', 'kg', 'seen_posted', 8, 'quantity', 12, 'extra', 2,
    'line_id', v_line, 'position', 1, 'seen_order_received', 8)), jsonb_build_object('receipt_id', v_session)), null);
  if pg_temp.parts('5905') <> 'riga=0.0 - - senza 0.0, riga=10.0 LZC - ordine 10.0, #fuori-ordine=2.0 LZC - fuori 2.0' then raise exception '[5] parti: %', pg_temp.parts('5905'); end if;
  if pg_temp.moves('5905') <> '2.0, 2.0, 8.0' then raise exception '[5] movimenti: %', pg_temp.moves('5905'); end if;
  if (select quantity_received from order_line_items where id = '59000000-eeee-4000-8000-0000000000c4') <> 10 then raise exception '[5] ordine non 10'; end if;
  insert into t values ('line5', v_line::text), ('session5', v_session::text);
end $$;
select pg_temp.expect_error(format($q$select public.receive_delivery_note(pg_temp.cmd('5905', 'a4', jsonb_build_array(pg_temp.sugar('5905', 'c4', 10, 3,
    jsonb_build_object('line_id', %L, 'seen_posted', 10, 'quantity', 13, 'lots', jsonb_build_array(jsonb_build_object('lot', 'LZC', 'quantity', 10), jsonb_build_object('lot', 'LZD', 'quantity', 3))))),
    jsonb_build_object('receipt_id', %L)), null)$q$, (select v from t where k = 'line5'), (select v from t where k = 'session5')),
  array['P0290'], '5 lotti su una riga caricata');

-- ── 6) bozza divisa, poi conferma senza lotti: le parti non caricate spariscono ──
do $$
declare r jsonb; v_session uuid; v_line uuid;
begin
  r := public.receive_delivery_note(pg_temp.cmd('5906', 'a5', jsonb_build_array(pg_temp.sugar('5906', 'c5', 0, null))), null);
  -- residuo 10: nessuna parte fuori ordine, due lotti caricati; poi una bozza con lotti su un'altra riga dello stesso DDT
  v_session := (r->>'receipt_id')::uuid;
  r := public.receive_delivery_note(pg_temp.cmd('5906', 'a5', jsonb_build_array(jsonb_build_object('key', '5906·code:far', 'description', 'FARINA 00',
    'link', 'existing', 'product_id', '59000000-2222-4000-8000-0000000000f1', 'unit', 'kg', 'seen_posted', 0, 'quantity', 3, 'position', 2,
    'lots', jsonb_build_array(jsonb_build_object('lot', 'LFA', 'quantity', 1), jsonb_build_object('lot', 'LFB', 'quantity', 2)))),
    jsonb_build_object('receipt_id', v_session, 'draft', true)), null);
  v_line := (select id from purchase_receipt_lines where document_key = '5906·code:far');
  if (select count(*) from purchase_receipt_lines where part_of = v_line) <> 1 then raise exception '[6] bozza senza la parte del lotto 2'; end if;
  r := public.receive_delivery_note(pg_temp.cmd('5906', 'a5', jsonb_build_array(jsonb_build_object('key', '5906·code:far', 'description', 'FARINA 00',
    'link', 'existing', 'product_id', '59000000-2222-4000-8000-0000000000f1', 'unit', 'kg', 'seen_posted', 0, 'quantity', 3, 'position', 2,
    'line_id', v_line, 'lots', '[]'::jsonb)), jsonb_build_object('receipt_id', v_session)), null);
  if (select count(*) from purchase_receipt_lines where part_of = v_line) <> 0 then raise exception '[6] parte rimasta'; end if;
  if pg_temp.moves('5906') <> '1.0, 3.0, 4.0' then raise exception '[6] movimenti: %', pg_temp.moves('5906'); end if;
end $$;

reset role;
rollback;
\echo '✓ ddt_lots_over_residual: 6 casi'
