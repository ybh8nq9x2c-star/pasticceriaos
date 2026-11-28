-- =============================================================================
-- price_register_integrity.test.sql — Chiusura P0, P4 (migration 076).
--   1) un ingrediente con eventi di prezzo non si cancella (né dal titolare via
--      RLS, né da una scrittura privilegiata): la storia resta;
--   2) eliminare l'organizzazione intera resta possibile (cascata dalla org);
--   3) NaN escluso: dal writer (P0217) e dai vincoli su eventi, proiezione e
--      righe di documento (23514).
-- La concorrenza del replay fattura è in concurrency/price_invoice_replay.sh.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '76000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'p4-owner@test.local');
insert into organizations (id, name, slug, account_type) values
  ('76000000-0000-0000-0000-00000000000a', 'P4 Org', 'p4-org', 'customer'),
  ('76000000-0000-0000-0000-00000000000c', 'P4 Da chiudere', 'p4-chiudere', 'customer');
insert into org_members (organization_id, user_id, role) values
  ('76000000-0000-0000-0000-00000000000a', '76000000-0000-0000-0000-0000000000a1', 'owner');
insert into ingredient_products (id, organization_id, name, unit) values
  ('76000000-0000-0000-0000-0000000001a1', '76000000-0000-0000-0000-00000000000a', 'Burro P4', 'kg'),
  ('76000000-0000-0000-0000-0000000001c1', '76000000-0000-0000-0000-00000000000c', 'Burro da chiudere', 'kg');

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

-- prezzo registrato dal titolare → un evento
select pg_temp.act_as('76000000-0000-0000-0000-0000000000a1');
select public.record_ingredient_price('76000000-0000-0000-0000-0000000001a1', 9.5, 'kg', 'manual', null);
-- 3) NaN dal writer
select pg_temp.expect_error($q$select public.record_ingredient_price('76000000-0000-0000-0000-0000000001a1', 'NaN'::numeric, 'kg', 'manual', null)$q$, array['P0217'], '076-3a NaN dal writer');
-- 1) cancellazione dell'ingrediente dal titolare (policy RLS di delete)
select pg_temp.expect_error($q$delete from ingredient_products where id = '76000000-0000-0000-0000-0000000001a1'$q$, array['P0218'], '076-1a titolare cancella un ingrediente con storia');
reset role;

do $$ begin
  if (select count(*) from ingredient_price_events where ingredient_product_id = '76000000-0000-0000-0000-0000000001a1') <> 1 then
    raise exception '[076-1b] la storia del prezzo non è intatta';
  end if;
end $$;
select pg_temp.expect_error($q$delete from ingredient_products where id = '76000000-0000-0000-0000-0000000001a1'$q$, array['P0218'], '076-1c scrittura privilegiata');

-- 3) NaN dai vincoli
select pg_temp.expect_error($q$select public.record_ingredient_price_event('76000000-0000-0000-0000-00000000000a', '76000000-0000-0000-0000-0000000001a1', 'NaN'::numeric, 'kg', 'manual', null, null, null)$q$, array['P0217'], '076-3b NaN da writer interno');
select pg_temp.expect_error($q$insert into ingredient_price_events (organization_id, ingredient_product_id, unit_price, unit, source) values ('76000000-0000-0000-0000-00000000000a', '76000000-0000-0000-0000-0000000001a1', 'NaN', 'kg', 'manual')$q$, array['23514'], '076-3c vincolo eventi');
insert into commercial_documents (id, organization_id, document_type, document_status, document_number, document_date) values
  ('76000000-0000-0000-0000-0000000000d1', '76000000-0000-0000-0000-00000000000a', 'invoice', 'received', 'P4-1', current_date);
select pg_temp.expect_error($q$insert into document_line_items (document_id, ingredient_product_id, description, quantity, unit, unit_price) values ('76000000-0000-0000-0000-0000000000d1', '76000000-0000-0000-0000-0000000001a1', 'Burro', 1, 'kg', 'NaN')$q$, array['23514'], '076-3d vincolo righe documento');
do $$ begin
  if exists (select 1 from ingredient_price_events where unit_price = 'NaN'::numeric)
     or exists (select 1 from ingredient_products where unit_price = 'NaN'::numeric) then
    raise exception '[076-3e] un NaN è entrato nel registro';
  end if;
end $$;

-- 2) l'organizzazione intera si elimina ancora (eventi e ingredienti in cascata dalla org)
select public.record_ingredient_price_event('76000000-0000-0000-0000-00000000000c', '76000000-0000-0000-0000-0000000001c1', 3, 'kg', 'manual', null, null, null);
delete from organizations where id = '76000000-0000-0000-0000-00000000000c';
do $$ begin
  if exists (select 1 from ingredient_price_events where organization_id = '76000000-0000-0000-0000-00000000000c') then
    raise exception '[076-2] eventi rimasti dopo la chiusura dell''organizzazione';
  end if;
end $$;

select '076 price_register_integrity: OK' as result;
rollback;
