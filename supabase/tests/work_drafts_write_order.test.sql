-- =============================================================================
-- work_drafts_write_order.test.sql — Chiusura P0 · round 2, P3 (migration 081).
-- Ordine degli autosalvataggi applicato in persistenza:
--   1. lo stesso scrittore: un salvataggio con seq più vecchia, arrivato DOPO,
--      non sovrascrive (stale) e il payload resta il più recente;
--   2. dopo uno scarto (lapide), un salvataggio ritardato dello stesso scrittore
--      non ricrea la bozza (discarded); una modifica successiva (seq maggiore) sì;
--   3. uno scrittore diverso (altra scheda) scrive come prima;
--   3b. (084) il salvataggio nuovo arriva prima dello scarto vecchio: la bozza resta;
--   4. confini: viewer escluso dal salvataggio e dallo scarto, scrittore/seq
--      incompleti rifiutati, la lapide non è leggibile dal client, colonne
--      dell'ordine non concesse.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '81000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wo-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '81000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'wo-viewer@test.local');
insert into organizations (id, name, slug) values
  ('81000000-1111-4000-8000-000000000001', 'WO Org', 'wo-org');
insert into org_members (organization_id, user_id, role) values
  ('81000000-1111-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001', 'owner'),
  ('81000000-1111-4000-8000-000000000001', '81000000-0000-4000-8000-000000000003', 'viewer');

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

select pg_temp.act_as('81000000-0000-4000-8000-000000000001');
do $$
declare
  w1 constant uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  w2 constant uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
  r jsonb;
  notes text;
begin
  -- 1. seq 2 arriva prima di seq 1 (POST ritardato)
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"recente","rows":[]}'::jsonb, null, null, w1, 2);
  assert r->>'status' = 'saved', '081-1a salvataggio recente: ' || r::text;
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"vecchia","rows":[]}'::jsonb, null, null, w1, 1);
  assert r->>'status' = 'stale', '081-1b il ritardato deve essere stale: ' || r::text;
  select (d.payload->>'notes') into notes from public.get_my_work_draft('plan', '') d;
  assert notes = 'recente', '081-1c il payload deve restare il più recente, trovato ' || coalesce(notes, 'null');
  -- stessa seq ripetuta (ritentativo): idempotente
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"recente","rows":[]}'::jsonb, null, null, w1, 2);
  assert r->>'status' = 'saved', '081-1d ritentativo della stessa seq: ' || r::text;

  -- 2. scarto a seq 3, poi arriva un POST ritardato con seq 2
  assert public.discard_work_draft('plan', '', w1, 3), '081-2a scarto della bozza esistente';
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"fantasma","rows":[]}'::jsonb, null, null, w1, 2);
  assert r->>'status' = 'discarded', '081-2b il ritardato non ricrea la bozza: ' || r::text;
  assert not exists (select 1 from public.get_my_work_draft('plan', '')), '081-2c nessuna bozza dopo lo scarto';
  -- seq uguale alla lapide: è ancora «prima dello scarto»
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"fantasma","rows":[]}'::jsonb, null, null, w1, 3);
  assert r->>'status' = 'discarded', '081-2d seq = lapide: ' || r::text;
  -- una modifica fatta dopo lo scarto (seq 4) è una bozza nuova
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"nuova","rows":[]}'::jsonb, null, null, w1, 4);
  assert r->>'status' = 'saved', '081-2e modifica dopo lo scarto: ' || r::text;

  -- 3. un altro scrittore (altra scheda) scrive come prima, anche con seq bassa
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"altra scheda","rows":[]}'::jsonb, null, null, w2, 1);
  assert r->>'status' = 'saved', '081-3a altro scrittore: ' || r::text;
  select (d.payload->>'notes') into notes from public.get_my_work_draft('plan', '') d;
  assert notes = 'altra scheda', '081-3b ultimo scrittore vince tra scrittori diversi';

  -- 084: verso inverso — il salvataggio nuovo (seq 6) arriva PRIMA dello scarto vecchio (seq 5)
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"dopo lo svuotamento","rows":[]}'::jsonb, null, null, w2, 6);
  assert r->>'status' = 'saved', '084-1a salvataggio nuovo: ' || r::text;
  assert not public.discard_work_draft('plan', '', w2, 5), '084-1b lo scarto obsoleto non cancella';
  select (d.payload->>'notes') into notes from public.get_my_work_draft('plan', '') d;
  assert notes = 'dopo lo svuotamento', '084-1c la versione confermata sopravvive, trovato ' || coalesce(notes, 'null');
  -- lo scarto obsoleto non lascia lapide: il form continua a salvare
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"ancora","rows":[]}'::jsonb, null, null, w2, 7);
  assert r->>'status' = 'saved', '084-1d nessuna lapide dallo scarto obsoleto: ' || r::text;
  -- scarto più recente dello stesso scrittore: cancella
  assert public.discard_work_draft('plan', '', w2, 8), '084-1e scarto attuale';
  assert not exists (select 1 from public.get_my_work_draft('plan', '')), '084-1f nessuna bozza dopo lo scarto attuale';
  -- scrittore diverso: lo scarto vale (la persona scarta ciò che vede)
  r := public.save_work_draft('plan', '', '{"planDate":"","notes":"scheda B","rows":[]}'::jsonb, null, null, w1, 9);
  assert public.discard_work_draft('plan', '', w2, 9), '084-1g scarto da un altro scrittore';

  -- chiamanti senza ordine (test e compatibilità): comportamento 075
  r := public.save_work_draft('recipe-import', '', '{"recipes":[]}'::jsonb);
  assert r->>'status' = 'saved', '081-3c senza scrittore: ' || r::text;
end $$;

-- 4. confini
select pg_temp.expect_error($q$select public.save_work_draft('plan', '', '{"planDate":"","notes":"","rows":[]}'::jsonb, null, null, 'aaaaaaaa-0000-4000-8000-000000000001', null)$q$, array['P0042'], '081-4a scrittore senza seq');
select pg_temp.expect_error($q$select public.discard_work_draft('plan', '', null, 5)$q$, array['P0042'], '081-4b seq senza scrittore');
select pg_temp.expect_error($q$select * from work_draft_discards$q$, array['42501'], '081-4c lapidi non leggibili dal client');
select pg_temp.expect_error($q$select writer_id, seq from work_drafts$q$, array['42501'], '081-4d colonne d''ordine non concesse');
reset role;
select pg_temp.act_as('81000000-0000-4000-8000-000000000003');
select pg_temp.expect_error($q$select public.save_work_draft('plan', '', '{"planDate":"","notes":"","rows":[]}'::jsonb, null, null, 'aaaaaaaa-0000-4000-8000-000000000009', 1)$q$, array['P0050'], '081-4e viewer non salva');
select pg_temp.expect_error($q$select public.discard_work_draft('plan', '', 'aaaaaaaa-0000-4000-8000-000000000009', 1)$q$, array['P0050'], '081-4f viewer non scarta');
reset role;

-- vecchie firme rimosse: nessun percorso senza ordine lasciato all'app per sbaglio
do $$ begin
  if exists (select 1 from pg_proc where proname = 'save_work_draft' and pronargs = 5)
     or exists (select 1 from pg_proc where proname = 'discard_work_draft' and pronargs = 2) then
    raise exception '[081-5] firme 075/074 ancora presenti';
  end if;
end $$;

select '081 work_drafts_write_order: OK' as result;
rollback;
