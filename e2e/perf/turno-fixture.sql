-- =============================================================================
-- e2e/perf/turno-fixture.sql — dati SINTETICI del turno per le misure (solo stack locale di misura).
-- Aggiunge alla pasticceria :org:
--   · 6 prodotti «PERF Banco …» con :pieces pezzi a banco ciascuno (registro: production_output; la
--     proiezione la aggiornano i trigger). Tanti pezzi: una serie di 100+ vendite non li esaurisce.
--   · 8 ritiri di OGGI (giornata di Roma) sui primi due prodotti, 6 pezzi ciascuno;
--   · :open prenotazioni aperte nei 60 giorni successivi (2 righe ciascuna): è lo storico che il Banco
--     non deve leggere per mostrare i ritiri di oggi;
-- Idempotente: toglie prima ciò che aveva aggiunto (i registri restano: i movimenti non si cancellano,
-- quindi i pezzi a banco si sommano a ogni lancio; per questo lo stack si riazzera fra base e candidato).
--   psql -v org=<uuid> -v owner=<uuid> -v pieces=100000 -v open=1200 -f turno-fixture.sql
-- =============================================================================
\set ON_ERROR_STOP on
begin;
delete from customer_orders where organization_id = :'org' and notes = 'perf turno';

insert into recipes (organization_id, name, category, base_portions, yield_quantity, yield_unit)
select :'org', format('PERF Banco %s', n), 'Perf', 20, 20, 'pz'
from unnest(array['Brioche', 'Cornetto', 'Crostata', 'Bigné', 'Sfoglia', 'Maritozzo']) n
where not exists (select 1 from recipes r where r.organization_id = :'org' and r.name = format('PERF Banco %s', n));

insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, notes, performed_by)
select :'org', id, 'production_output', :pieces, 'perf turno', :'owner'
from recipes where organization_id = :'org' and name like 'PERF Banco %';

with o as (
  insert into customer_orders (organization_id, customer_name, pickup_date, pickup_time, notes, status, created_by)
  select :'org', format('Cliente %s (prova)', g), (now() at time zone 'Europe/Rome')::date, make_time(7 + g / 2, (g % 2) * 30, 0), 'perf turno', 'confirmed', :'owner'
  from generate_series(1, 8) g returning id, customer_name)
insert into customer_order_items (customer_order_id, recipe_id, description, quantity, sort_order)
select o.id, (select id from recipes where organization_id = :'org' and name = case when right(split_part(o.customer_name, ' ', 2), 1)::int % 2 = 0 then 'PERF Banco Brioche' else 'PERF Banco Cornetto' end), 'Voce perf', 6, 0
from o;

with o as (
  insert into customer_orders (organization_id, customer_name, pickup_date, pickup_time, notes, status, created_by)
  select :'org', format('Storico %s (prova)', g), (now() at time zone 'Europe/Rome')::date + 1 + (g % 60), make_time(8 + g % 10, 0, 0), 'perf turno', 'confirmed', :'owner'
  from generate_series(1, :open) g returning id)
insert into customer_order_items (customer_order_id, recipe_id, description, quantity, sort_order)
select o.id, r.id, 'Voce perf', 4, k
from o cross join lateral (select id, row_number() over (order by name) - 1 as k from recipes where organization_id = :'org' and name like 'PERF Banco %' order by name limit 2) r;
commit;
