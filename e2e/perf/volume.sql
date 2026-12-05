-- =============================================================================
-- e2e/perf/volume.sql — volumi SINTETICI per le misure (solo stack locale perf).
-- Aggiunge a una pasticceria: :n ingredienti (prefisso «PERF»), :sup fornitori
-- (@example.test), :ord ordini fornitore con 5 righe ciascuno, :docs documenti,
-- e uno stock iniziale per ogni ingrediente (ledger: movimento initial_stock,
-- la proiezione la aggiornano i trigger). Idempotente per livello: il tag :tier
-- distingue le aggiunte. Nessun prezzo diretto (069): unit_price resta null.
--   psql -v org=<uuid> -v owner=<uuid> -v tier=M -v n=200 -v sup=10 -v ord=300 -v docs=300 -f volume.sql
-- =============================================================================
\set ON_ERROR_STOP on
begin;
insert into suppliers (organization_id, name, email, is_active)
select :'org', format('PERF %s Fornitore %s', :'tier', g), format('perf.%s.%s@example.test', lower(:'tier'), g), true
from generate_series(1, :sup) g;

insert into ingredient_products (organization_id, supplier_id, name, sku, unit, is_active)
select :'org',
       (select id from suppliers where organization_id = :'org' and name like format('PERF %s %%', :'tier') order by name offset (g % :sup) limit 1),
       format('PERF %s Ingrediente %s', :'tier', lpad(g::text, 5, '0')), format('PERF-%s-%s', :'tier', g),
       (array['g','kg','ml','l','pz'])[1 + g % 5]::unit_of_measure, true
from generate_series(1, :n) g;

insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, reference_type, notes, performed_by)
select organization_id, id, 'initial_stock', 10 + (abs(hashtext(id::text)) % 500), unit, null, 'volume sintetico', :'owner'
from ingredient_products where organization_id = :'org' and name like format('PERF %s %%', :'tier');

with s as (select id, row_number() over (order by name) - 1 as k from suppliers where organization_id = :'org' and name like format('PERF %s %%', :'tier')),
     o as (
       insert into purchase_orders (organization_id, supplier_id, status, order_date, expected_date, notes, created_by, sent_at)
       select :'org', (select id from s where k = g % :sup),
              (array['draft','sent','confirmed','received','partial','cancelled'])[1 + g % 6]::order_status,
              current_date - (g % 365), current_date - (g % 365) + 3, format('PERF %s ordine %s', :'tier', g), :'owner', case when g % 6 in (0, 5) then null else now() - make_interval(days => g % 365) end
       from generate_series(1, :ord) g returning id, supplier_id)
insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, unit, unit_price_snapshot)
select o.id, i.id, 1 + (abs(hashtext(o.id::text || i.id::text)) % 20), i.unit, 1.5
from o cross join lateral (
  select id, unit from ingredient_products where organization_id = :'org' and name like format('PERF %s %%', :'tier')
  order by md5(o.id::text || id::text) limit 5) i;

insert into commercial_documents (organization_id, supplier_id, purchase_order_id, document_type, document_status, document_number, document_date, total_amount, notes)
select :'org',
       (select id from suppliers where organization_id = :'org' and name like format('PERF %s %%', :'tier') order by name offset (g % :sup) limit 1),
       case when g % 3 = 0 then (select id from purchase_orders where organization_id = :'org' and notes = format('PERF %s ordine %s', :'tier', 1 + g % greatest(:ord, 1))) end,
       (array['order_confirmation','delivery_note','invoice','credit_note'])[1 + g % 4]::document_type,
       (array['received','matched','anomaly','archived'])[1 + g % 4]::document_status,
       format('PERF-%s-%s', :'tier', g), current_date - (g % 400), 10 + g % 900, 'volume sintetico'
from generate_series(1, :docs) g;
commit;
select :'tier' as tier,
  (select count(*) from ingredient_products where organization_id = :'org') as ingredients,
  (select count(*) from purchase_orders where organization_id = :'org') as orders,
  (select count(*) from commercial_documents where organization_id = :'org') as documents;
