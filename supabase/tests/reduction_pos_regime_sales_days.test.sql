-- =============================================================================
-- reduction_pos_regime_sales_days.test.sql — Reduction System R2 (090).
--   1) regime vendite: solo il titolare, solo con cassa verificata (P0273), mai dal canale (P0261);
--   2) nel regime POS una vendita a mano è respinta (P0272) da RPC e da INSERT diretto;
--      lo scontrino della cassa passa, lo storico manuale resta leggibile e stornabile;
--   3) due casse con lo stesso numero di scontrino: due vendite; retry: una sola;
--   4) sales_daily: giorno Europe/Rome (scontrino delle 23:30 UTC = giorno dopo), lordo/annullati,
--      importo mancante ≠ zero, oltre 50 scontrini contati tutti, chiusura cassa che rivela lo
--      scontrino mai ricevuto, giorno senza dati ≠ zero, giorno manuale dichiarato tale;
--   5) sales_top_products e sales_for_day sull'intero giorno.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '90000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'r2-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '90000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'r2-baker@test.local'),
  ('00000000-0000-0000-0000-000000000000', '90000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'r2-other@test.local');
insert into organizations (id, name, slug, account_type) values
  ('90000000-1111-4000-8000-00000000000a', 'R2 Org', 'r2-org', 'customer'),
  ('90000000-1111-4000-8000-00000000000b', 'R2 Altra', 'r2-altra', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('90000000-1111-4000-8000-00000000000a', '90000000-0000-4000-8000-0000000000a1', 'owner'),
  ('90000000-1111-4000-8000-00000000000a', '90000000-0000-4000-8000-0000000000a2', 'baker'),
  ('90000000-1111-4000-8000-00000000000b', '90000000-0000-4000-8000-0000000000b1', 'owner');
insert into recipes (id, organization_id, name, base_portions) values
  ('90000000-3333-4000-8000-0000000000a1', '90000000-1111-4000-8000-00000000000a', 'Brioche R2', 10);

create or replace function pg_temp.act_as(p_uid uuid, p_channel text default null) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',
    (jsonb_build_object('sub', p_uid::text, 'role', 'authenticated')
      || case when p_channel is null then '{}'::jsonb else jsonb_build_object('bakeryos_channel', p_channel) end)::text, true);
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
-- Scontrino della cassa, come lo scrive il bordo POS (service role).
create or replace function pg_temp.pos_sale(p_store text, p_receipt text, p_sold_at timestamptz, p_total numeric, p_qty numeric default 1, p_linked boolean default true)
returns uuid language sql as $$
  select public.ingest_sale_system('90000000-1111-4000-8000-00000000000a', jsonb_build_object(
    'external_sale_id', p_receipt, 'external_store_id', p_store, 'source', 'pos:mipos', 'sold_at', p_sold_at,
    'status', 'processed', 'total_amount', p_total,
    'lines', jsonb_build_array(jsonb_build_object(
      'external_product_ref', case when p_linked then 'BRI' else 'CAFFE' end,
      'product_name_snapshot', case when p_linked then 'Brioche' else 'Caffè' end,
      'recipe_id', case when p_linked then '90000000-3333-4000-8000-0000000000a1' end,
      'quantity', p_qty, 'unit_price', 1.50, 'status', case when p_linked then 'deducted' else 'unlinked' end))));
$$;
create or replace function pg_temp.manual_payload(p_id text) returns jsonb language sql as $$
  select jsonb_build_object('external_sale_id', p_id, 'source', 'manual', 'sold_at', '2026-11-10T09:00:00Z',
    'status', 'processed', 'total_amount', 5, 'lines', '[]'::jsonb);
$$;
create temp table r2_day (label text, row jsonb);
grant all on r2_day to authenticated;

-- ── 1) regime: chi lo cambia e quando ────────────────────────────
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($$select public.set_sales_regime('pos')$$, array['P0050'], '090-1a il baker non cambia il regime');
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($$select public.set_sales_regime('pos')$$, array['P0273'], '090-1b senza cassa verificata non si attiva');
-- vendita a mano nel regime manuale: ammessa (storico da conservare)
select public.ingest_sale(pg_temp.manual_payload('M-1'));
reset role;
insert into pos_configs (organization_id, provider, store_id, is_active, verified_at)
  values ('90000000-1111-4000-8000-00000000000a', 'mipos', 'S1', true, now());
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a1', 'whatsapp');
select pg_temp.expect_error($$select public.set_sales_regime('pos')$$, array['P0261'], '090-1c dal canale il regime non si cambia');
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a1');
do $$ declare v jsonb; begin
  v := public.set_sales_regime('pos');
  assert v->>'regime' = 'pos' and (v->>'changed')::boolean, format('090-1d regime attivato: %s', v);
  assert (public.set_sales_regime('pos')->>'changed')::boolean = false, '090-1e ripetere non cambia nulla';
end $$;
reset role;
do $$ begin
  assert (select sales_regime = 'pos' and sales_regime_since is not null from organizations where id = '90000000-1111-4000-8000-00000000000a'), '090-1f regime e data scritti';
  assert (select sales_regime = 'manual' from organizations where id = '90000000-1111-4000-8000-00000000000b'), '090-1g l''altra organizzazione resta manuale';
end $$;

-- ── 2) regime POS: nessuna vendita a mano, da nessuna porta ──────
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error($$select public.ingest_sale(pg_temp.manual_payload('M-2'))$$, array['P0272'], '090-2a RPC manuale respinta');
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_error($$select public.ingest_sale(pg_temp.manual_payload('M-3'))$$, array['P0272'], '090-2b anche per il baker');
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a1', 'whatsapp');
select pg_temp.expect_error($$select public.ingest_sale(pg_temp.manual_payload('M-4'))$$, array['P0272'], '090-2c anche dal canale');
reset role;
select pg_temp.expect_error(
  $$insert into sales (organization_id, external_sale_id, source, sold_at) values ('90000000-1111-4000-8000-00000000000a', 'M-5', 'csv', now())$$,
  array['P0272'], '090-2d INSERT diretto con sorgente non POS respinto');
do $$ begin
  assert (select count(*) = 1 from sales where organization_id = '90000000-1111-4000-8000-00000000000a' and source = 'manual'), '090-2e resta solo la vendita manuale di prima';
end $$;
-- lo storico manuale resta stornabile (correzione, non nuova vendita)
select pg_temp.act_as('90000000-0000-4000-8000-0000000000a1');
select public.reverse_sale((select id from sales where external_sale_id = 'M-1'));
-- l'altra organizzazione, in regime manuale, continua a inserire a mano
select pg_temp.act_as('90000000-0000-4000-8000-0000000000b1');
select public.ingest_sale(pg_temp.manual_payload('ALTRA-1'));
reset role;

-- ── 3) identità dello scontrino nel suo negozio ──────────────────
do $$
declare a uuid; b uuid; c uuid;
begin
  a := pg_temp.pos_sale('S1', '0001', '2026-11-10T08:00:00Z', 3.00);
  b := pg_temp.pos_sale('S2', '0001', '2026-11-10T08:05:00Z', 4.00);
  c := pg_temp.pos_sale('S1', '0001', '2026-11-10T08:00:00Z', 3.00);
  assert a <> b, '090-3a stesso numero, due casse: due vendite';
  assert c = a, '090-3b retry dello stesso scontrino: la stessa vendita';
  assert (select count(*) = 2 from sales where organization_id = '90000000-1111-4000-8000-00000000000a' and source = 'pos:mipos'), '090-3c due vendite in tutto';
  assert (select count(*) = 2 from finished_goods_movements where organization_id = '90000000-1111-4000-8000-00000000000a' and movement_type = 'sale_deduction'), '090-3d uno scarico per vendita, nessuno per il retry';
end $$;

-- ── 4) aggregati per giorno operativo ────────────────────────────
do $$
declare i int; v_id uuid;
begin
  -- 10 nov: già 2 scontrini (3 + 4). Uno annullato dopo, uno senza importo, uno non collegato.
  v_id := pg_temp.pos_sale('S1', '0002', '2026-11-10T10:00:00Z', 6.00, 2);
  perform public.reverse_sale_system('90000000-1111-4000-8000-00000000000a', v_id);
  perform pg_temp.pos_sale('S1', '0003', '2026-11-10T11:00:00Z', null, 1);
  perform pg_temp.pos_sale('S1', '0004', '2026-11-10T12:00:00Z', 1.20, 3, false);
  -- 23:30 UTC del 10 = 00:30 dell'11 a Roma
  perform pg_temp.pos_sale('S1', '0005', '2026-11-10T23:30:00Z', 2.00);
  -- 12 nov: 60 scontrini da 1 € (oltre la pagina da 50)
  for i in 1..60 loop
    perform pg_temp.pos_sale('S1', 'D12-' || i, '2026-11-12T09:00:00Z'::timestamptz + (i || ' minutes')::interval, 1.00);
  end loop;
  -- 13 nov: 2 scontrini ricevuti, la cassa ne dichiara 3 → uno non è mai arrivato
  perform pg_temp.pos_sale('S1', 'D13-1', '2026-11-13T09:00:00Z', 5.00);
  perform pg_temp.pos_sale('S1', 'D13-2', '2026-11-13T09:10:00Z', 5.00);
  perform public.record_pos_day_closure('90000000-1111-4000-8000-00000000000a', 'mipos', 'S1', '2026-11-13', 3, 1500, 'D13-1', 'D13-3', '{}');
  -- 12 nov: chiusura coerente (60 scontrini, 60 €)
  perform public.record_pos_day_closure('90000000-1111-4000-8000-00000000000a', 'mipos', 'S1', '2026-11-12', 60, 6000, 'D12-1', 'D12-60', '{}');
  -- 15 nov: chiusura a zero scontrini → zero vero
  perform public.record_pos_day_closure('90000000-1111-4000-8000-00000000000a', 'mipos', 'S1', '2026-11-15', 0, 0, null, null, '{}');
  -- 16 nov: uno scontrino arrivato ma non registrato (evento fallito)
  insert into pos_events (organization_id, provider, external_receipt_id, external_store_id, event_type, status, raw_payload, received_at)
    values ('90000000-1111-4000-8000-00000000000a', 'mipos', 'D16-1', 'S1', 'sale', 'failed', '{"sold_at":"2026-11-16T09:00:00Z"}', '2026-11-16T09:00:05Z');
end $$;
-- Il regime POS vale dal 9 novembre (per provare i giorni passati senza dati).
update organizations set sales_regime_since = '2026-11-09T00:00:00+01' where id = '90000000-1111-4000-8000-00000000000a';

select pg_temp.act_as('90000000-0000-4000-8000-0000000000a2');
insert into r2_day select 'd', to_jsonb(t) from public.sales_daily('2026-11-08', '2026-11-16') t;
insert into r2_day select 'top', to_jsonb(t) from public.sales_top_products('2026-11-08', '2026-11-16', 5) t;
insert into r2_day select 'for12', jsonb_build_object('n', (select count(*) from public.sales_for_day('2026-11-12', 200, 0)), 'page2', (select count(*) from public.sales_for_day('2026-11-12', 50, 50)));
insert into r2_day select 'for11', jsonb_build_object('n', (select count(*) from public.sales_for_day('2026-11-11')));
select pg_temp.expect_error($$select * from public.sales_daily('2026-01-01', '2027-06-01')$$, array['P0001'], '090-4z periodo troppo lungo');
reset role;

create or replace function pg_temp.d(p_day text) returns jsonb language sql as $$
  select row from r2_day where label = 'd' and row->>'day' = p_day;
$$;
do $$ begin
  assert (select count(*) = 9 from r2_day where label = 'd'), '090-4a una riga per ogni giorno del periodo';
  -- 8 nov: prima del regime POS → manuale, non «senza dati»
  assert pg_temp.d('2026-11-08')->>'coverage' = 'manual', format('090-4b giorno manuale: %s', pg_temp.d('2026-11-08'));
  -- 9 nov: regime POS, nulla dalla cassa → senza dati, NON zero «completo»
  assert pg_temp.d('2026-11-09')->>'coverage' = 'no_data' and (pg_temp.d('2026-11-09')->>'receipts')::int = 0, format('090-4c senza dati: %s', pg_temp.d('2026-11-09'));
  -- 10 nov: 5 scontrini della cassa + 1 manuale di prima (annullato). Lordo 3+4+6+1.20+5(man) = 19.20; annullati 6+5 = 11
  assert (pg_temp.d('2026-11-10')->>'pos_receipts')::int = 5, format('090-4d scontrini del 10: %s', pg_temp.d('2026-11-10'));
  assert (pg_temp.d('2026-11-10')->>'manual_receipts')::int = 1, '090-4e la vendita manuale di prima è contata a parte';
  assert (pg_temp.d('2026-11-10')->>'reversed_receipts')::int = 2, '090-4f due annullati';
  assert (pg_temp.d('2026-11-10')->>'gross_amount')::numeric = 19.20, format('090-4g lordo: %s', pg_temp.d('2026-11-10')->>'gross_amount');
  assert (pg_temp.d('2026-11-10')->>'reversed_amount')::numeric = 11.00, '090-4h annullati';
  assert (pg_temp.d('2026-11-10')->>'net_amount')::numeric = 8.20, '090-4i netto = lordo − annullati';
  assert (pg_temp.d('2026-11-10')->>'amount_missing')::int = 1, '090-4j uno scontrino senza importo: dichiarato, non zero';
  assert (pg_temp.d('2026-11-10')->>'units_linked')::numeric = 3 and (pg_temp.d('2026-11-10')->>'units_unlinked')::numeric = 3, format('090-4k unità: %s', pg_temp.d('2026-11-10'));
  assert pg_temp.d('2026-11-10')->>'coverage' = 'unverified', '090-4l senza chiusura cassa il giorno non è verificato';
  -- 11 nov: lo scontrino delle 23:30 UTC del 10
  assert (pg_temp.d('2026-11-11')->>'receipts')::int = 1 and (pg_temp.d('2026-11-11')->>'net_amount')::numeric = 2.00, format('090-4m cambio giorno Europe/Rome: %s', pg_temp.d('2026-11-11'));
  -- 12 nov: 60 scontrini, chiusura coerente
  assert (pg_temp.d('2026-11-12')->>'receipts')::int = 60 and (pg_temp.d('2026-11-12')->>'net_amount')::numeric = 60.00, '090-4n oltre 50 scontrini contati tutti';
  assert pg_temp.d('2026-11-12')->>'coverage' = 'complete' and (pg_temp.d('2026-11-12')->>'missing_receipts')::int = 0, format('090-4o giorno completo: %s', pg_temp.d('2026-11-12'));
  -- 13 nov: la cassa dichiara 3 scontrini, ne sono arrivati 2
  assert pg_temp.d('2026-11-13')->>'coverage' = 'incomplete' and (pg_temp.d('2026-11-13')->>'missing_receipts')::int = 1
     and (pg_temp.d('2026-11-13')->>'closure_amount')::numeric = 15.00 and (pg_temp.d('2026-11-13')->>'net_amount')::numeric = 10.00,
     format('090-4p scontrino mai ricevuto rilevato dalla chiusura: %s', pg_temp.d('2026-11-13'));
  -- 14 nov: nulla → senza dati
  assert pg_temp.d('2026-11-14')->>'coverage' = 'no_data', '090-4q giorno senza flusso';
  -- 15 nov: chiusura a zero → zero vero
  assert pg_temp.d('2026-11-15')->>'coverage' = 'complete' and (pg_temp.d('2026-11-15')->>'receipts')::int = 0, format('090-4r zero verificato: %s', pg_temp.d('2026-11-15'));
  -- 16 nov: scontrino ricevuto e non registrato
  assert pg_temp.d('2026-11-16')->>'coverage' = 'incomplete' and (pg_temp.d('2026-11-16')->>'pending_events')::int = 1, format('090-4s evento non registrato: %s', pg_temp.d('2026-11-16'));

  assert (select row->>'product_name' = 'Brioche R2' and (row->>'quantity')::numeric = 66 and (row->>'linked')::boolean from r2_day where label = 'top' order by (row->>'quantity')::numeric desc limit 1),
    format('090-5a più venduto per quantità, annullati esclusi: %s', (select jsonb_agg(row) from r2_day where label = 'top'));
  assert (select (row->>'n')::int = 60 and (row->>'page2')::int = 10 from r2_day where label = 'for12'), '090-5b scontrini del giorno, tutte le pagine';
  assert (select (row->>'n')::int = 1 from r2_day where label = 'for11'), '090-5c il giorno è quello di Roma';
end $$;

-- l'altra organizzazione non vede nulla di questo
select pg_temp.act_as('90000000-0000-4000-8000-0000000000b1');
do $$ begin
  assert (select coalesce(sum(receipts), 0) = 1 from public.sales_daily('2026-11-08', '2026-11-16')), '090-6a aggregati solo della propria organizzazione';
  assert (select count(*) = 0 from public.pos_day_closures), '090-6b chiusure altrui non visibili';
end $$;
reset role;

rollback;
