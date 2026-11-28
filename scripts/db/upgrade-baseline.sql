-- =============================================================================
-- scripts/db/upgrade-baseline.sql — dati RAPPRESENTATIVI nello schema di `main`
-- (migration 001→057), per la prova di upgrade 058→079 (Chiusura P0, verifica di
-- chiusura 2). Sintetici, scritti come li scriveva il codice di main (prezzo
-- direttamente su ingredient_products, ricevimenti con qty_posted, piani, fatture).
-- Due pasticcerie: A (owner, baker, viewer) e B (owner).
-- =============================================================================
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'b0000000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'up-owner-a@example.test'),
  ('00000000-0000-0000-0000-000000000000', 'b0000000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'up-baker-a@example.test'),
  ('00000000-0000-0000-0000-000000000000', 'b0000000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'up-viewer-a@example.test'),
  ('00000000-0000-0000-0000-000000000000', 'b0000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'up-owner-b@example.test');
insert into organizations (id, name, slug, account_type) values
  ('b0000000-1111-4000-8000-00000000000a', 'Upgrade A', 'upgrade-a', 'customer'),
  ('b0000000-1111-4000-8000-00000000000b', 'Upgrade B', 'upgrade-b', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('b0000000-1111-4000-8000-00000000000a', 'b0000000-0000-4000-8000-0000000000a1', 'owner'),
  ('b0000000-1111-4000-8000-00000000000a', 'b0000000-0000-4000-8000-0000000000a2', 'baker'),
  ('b0000000-1111-4000-8000-00000000000a', 'b0000000-0000-4000-8000-0000000000a3', 'viewer'),
  ('b0000000-1111-4000-8000-00000000000b', 'b0000000-0000-4000-8000-0000000000b1', 'owner');
insert into suppliers (id, organization_id, name, email) values
  ('b0000000-2222-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', 'Molino A', 'molino@example.test'),
  ('b0000000-2222-4000-8000-0000000000b1', 'b0000000-1111-4000-8000-00000000000b', 'Molino B', 'molinob@example.test');
-- prezzi come li scriveva main: direttamente, anche al grammo (0,0005 = arrotondamento a 4)
insert into ingredient_products (id, organization_id, supplier_id, name, unit, unit_price) values
  ('b0000000-3333-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', 'b0000000-2222-4000-8000-0000000000a1', 'Farina 00', 'kg', 0.92),
  ('b0000000-3333-4000-8000-0000000000a2', 'b0000000-1111-4000-8000-00000000000a', 'b0000000-2222-4000-8000-0000000000a1', 'Burro', 'g', 0.0090),
  ('b0000000-3333-4000-8000-0000000000a3', 'b0000000-1111-4000-8000-00000000000a', null, 'Uova', 'pz', 0.28),
  ('b0000000-3333-4000-8000-0000000000a4', 'b0000000-1111-4000-8000-00000000000a', null, 'Vaniglia', 'g', null),
  ('b0000000-3333-4000-8000-0000000000b1', 'b0000000-1111-4000-8000-00000000000b', 'b0000000-2222-4000-8000-0000000000b1', 'Farina B', 'kg', 0.80);
insert into recipes (id, organization_id, name, base_portions) values
  ('b0000000-4444-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', 'Cornetti', 20),
  ('b0000000-4444-4000-8000-0000000000a2', 'b0000000-1111-4000-8000-00000000000a', 'Crostata', 8),
  ('b0000000-4444-4000-8000-0000000000b1', 'b0000000-1111-4000-8000-00000000000b', 'Torta B', 8);
insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values
  ('b0000000-4444-4000-8000-0000000000a1', 'b0000000-3333-4000-8000-0000000000a1', 1, 'kg'),
  ('b0000000-4444-4000-8000-0000000000a1', 'b0000000-3333-4000-8000-0000000000a2', 500, 'g'),
  ('b0000000-4444-4000-8000-0000000000a2', 'b0000000-3333-4000-8000-0000000000a3', 4, 'pz');
-- ordini: inviato, confermato con righe, ricevuto in parte
insert into purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by) values
  ('b0000000-5555-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', 'b0000000-2222-4000-8000-0000000000a1', 'sent', current_date - 2, now() - interval '2 days', 'b0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-5555-4000-8000-0000000000a2', 'b0000000-1111-4000-8000-00000000000a', 'b0000000-2222-4000-8000-0000000000a1', 'confirmed', current_date - 3, now() - interval '3 days', 'b0000000-0000-4000-8000-0000000000a1');
insert into order_line_items (id, purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit, unit_price_snapshot) values
  ('b0000000-6666-4000-8000-0000000000a1', 'b0000000-5555-4000-8000-0000000000a2', 'b0000000-3333-4000-8000-0000000000a1', 25, 0, 'kg', 0.92);
-- ricevimento parziale con una riga già contabilizzata
insert into purchase_receipts (id, organization_id, mode, supplier_id, purchase_order_id, status, created_by) values
  ('b0000000-7777-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', 'bakery', 'b0000000-2222-4000-8000-0000000000a1', 'b0000000-5555-4000-8000-0000000000a2', 'partial', 'b0000000-0000-4000-8000-0000000000a2'),
  ('b0000000-7777-4000-8000-0000000000a2', 'b0000000-1111-4000-8000-00000000000a', 'bakery', 'b0000000-2222-4000-8000-0000000000a1', null, 'draft', 'b0000000-0000-4000-8000-0000000000a1');
insert into purchase_receipt_lines (id, receipt_id, product_id, raw_product_name, qty_expected, qty_received, qty_posted, unit, line_status) values
  ('b0000000-8888-4000-8000-0000000000a1', 'b0000000-7777-4000-8000-0000000000a1', 'b0000000-3333-4000-8000-0000000000a1', 'Farina 00', 25, 20, 20, 'kg', 'partial'),
  ('b0000000-8888-4000-8000-0000000000a2', 'b0000000-7777-4000-8000-0000000000a2', 'b0000000-3333-4000-8000-0000000000a3', 'Uova', null, 30, 0, 'pz', 'matched');
insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, reference_type, reference_id) values
  ('b0000000-1111-4000-8000-00000000000a', 'b0000000-3333-4000-8000-0000000000a1', 'purchase_receipt', 20, 'kg', 'purchase_receipt', 'b0000000-7777-4000-8000-0000000000a1');
-- piani: bozza di domani; uno con una ricetta di un'ALTRA org (dato storico incoerente)
insert into production_plans (id, organization_id, plan_date, status, created_by) values
  ('b0000000-9999-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', current_date + 1, 'draft', 'b0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-9999-4000-8000-0000000000a2', 'b0000000-1111-4000-8000-00000000000a', current_date + 2, 'draft', 'b0000000-0000-4000-8000-0000000000a1');
insert into production_plan_items (production_plan_id, recipe_id, batch_count) values
  ('b0000000-9999-4000-8000-0000000000a1', 'b0000000-4444-4000-8000-0000000000a1', 2),
  ('b0000000-9999-4000-8000-0000000000a2', 'b0000000-4444-4000-8000-0000000000b1', 1);
-- fattura verificata con riga (fonte di un futuro evento «invoice»)
insert into commercial_documents (id, organization_id, supplier_id, purchase_order_id, document_type, document_status, document_number, document_date) values
  ('b0000000-aaaa-4000-8000-0000000000a1', 'b0000000-1111-4000-8000-00000000000a', 'b0000000-2222-4000-8000-0000000000a1', 'b0000000-5555-4000-8000-0000000000a2', 'invoice', 'matched', '345', current_date - 1);
insert into document_line_items (document_id, ingredient_product_id, description, quantity, unit, unit_price) values
  ('b0000000-aaaa-4000-8000-0000000000a1', 'b0000000-3333-4000-8000-0000000000a1', 'Farina 00', 20, 'kg', 0.92);
-- banco: produzione registrata
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type) values
  ('b0000000-1111-4000-8000-00000000000a', 'b0000000-4444-4000-8000-0000000000a1', 'production_output', 40, 'production_plan');
insert into notifications (organization_id, title) values ('b0000000-1111-4000-8000-00000000000a', 'Notifica storica');
