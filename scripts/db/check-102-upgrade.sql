-- =============================================================================
-- scripts/db/check-102-upgrade.sql — 102 sopra dati esistenti e ripristino (SUPPLIER_RELEASE.md).
-- Tutto in una transazione annullata alla fine: il database resta com'era.
-- Richiede un database locale con la catena applicata e il mondo della spec 93
-- (una «Pasticceria Aurora …» collegata a un fornitore con «Farina 00 Rilascio»).
-- I file 102 e 102_down vanno copiati in /work nel container, per esempio:
--   docker exec <db> mkdir -p /work
--   docker cp supabase/migrations_v2/102_marketplace_seen_price.sql <db>:/work/102.sql
--   docker cp supabase/migrations_v2/102_marketplace_seen_price_down.sql <db>:/work/102_down.sql
--   docker cp scripts/db/check-102-upgrade.sql <db>:/work/check.sql
--   docker exec <db> psql -U postgres -qAt -f /work/check.sql
-- Atteso: righe A–D «true» e la NOTICE «E … P0307, ordini creati 0». Mai in produzione.
-- =============================================================================
\set ON_ERROR_STOP 1
begin;
select c.id as conn, m.user_id as uid, i.id as item, i.unit_price as price
  from supplier_catalog_items i
  join supplier_customer_connections c on c.supplier_org_id = i.supplier_org_id and c.status = 'active'
  join organizations o on o.id = c.customer_org_id and o.name like 'Pasticceria Aurora %'
  join org_members m on m.organization_id = o.id
 where i.name = 'Farina 00 Rilascio' and i.unit_price is not null
 order by i.created_at desc limit 1 \gset
select count(*) as orders_before from marketplace_orders \gset
\echo ordini esistenti: :orders_before

-- A · rollback: corpo 085 (down) con l'app NUOVA, che manda la chiave
\i /work/102_down.sql
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'uid', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', :'uid', true);
select 'A down + chiave sbagliata: ordine creato (chiave ignorata) ' || (place_marketplace_order(:'conn', jsonb_build_array(jsonb_build_object('catalog_item_id', :'item', 'quantity', 1, 'expected_unit_price', 0.01))) is not null);
reset role;

-- B · upgrade con dati esistenti: 102 sopra il corpo 085 e gli ordini presenti
\i /work/102.sql
select 'B 102 applicata, ordini invariati: ' || ((select count(*) from marketplace_orders) = :orders_before + 1);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'uid', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', :'uid', true);
-- app precedente (nessuna chiave): nessun controllo
select 'C app vecchia senza chiave: ordine creato ' || (place_marketplace_order(:'conn', jsonb_build_array(jsonb_build_object('catalog_item_id', :'item', 'quantity', 1))) is not null);
-- prezzo visto uguale: passa
select 'D prezzo visto uguale: ordine creato ' || (place_marketplace_order(:'conn', jsonb_build_array(jsonb_build_object('catalog_item_id', :'item', 'quantity', 1, 'expected_unit_price', :price))) is not null);
-- prezzo visto diverso: P0307 e nessuna riga
select set_config('my.conn', :'conn', true), set_config('my.item', :'item', true);
do $$
declare n_before bigint := (select count(*) from marketplace_orders);
begin
  begin
    perform place_marketplace_order(current_setting('my.conn')::uuid, jsonb_build_array(jsonb_build_object('catalog_item_id', current_setting('my.item'), 'quantity', 1, 'expected_unit_price', 0.01)));
    raise exception 'E: atteso P0307';
  exception when sqlstate 'P0307' then
    raise notice 'E prezzo visto diverso: P0307, ordini creati %', (select count(*) from marketplace_orders) - n_before;
  end;
end $$;
reset role;
rollback;
