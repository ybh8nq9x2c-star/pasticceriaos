-- =============================================================================
-- work_drafts.test.sql — 073 (ADR 011: D2 = C, D3 = B, D4 = B)
--   1. il proprietario salva e aggiorna la propria bozza; request_key conservata;
--   2. un collega della stessa org la LEGGE (D3) ma non può sovrascriverla né
--      scartarla: il suo save crea la SUA bozza, l'UPDATE diretto è negato;
--   3. un'altra organizzazione non la vede (RLS);
--   4. scadenza 7 giorni: invisibile e cancellata al salvataggio successivo;
--   5. viewer escluso, tipo non ammesso e payload non oggetto rifiutati;
--   6. last_line_id deve appartenere al ricevimento (FK composita), torna nullo
--      se la riga viene cancellata.
--   7. P3 (075): payload e request_key solo al proprietario (get_my_work_draft),
--      massimo 5 bozze aperte per proprietario, scaduta assente ovunque, cambio di
--      ruolo (viewer: niente save/discard, rilegge la propria).
-- Gira in transazione e fa ROLLBACK.
-- =============================================================================

begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '73737373-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wd-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '73737373-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'wd-coll@test.local'),
  ('00000000-0000-0000-0000-000000000000', '73737373-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'wd-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '73737373-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'wd-other@test.local');
insert into organizations (id, name, slug) values
  ('73737373-1111-4000-8000-000000000001', 'WD Org', 'wd-org'),
  ('73737373-1111-4000-8000-000000000002', 'WD Altra', 'wd-altra');
insert into org_members (organization_id, user_id, role) values
  ('73737373-1111-4000-8000-000000000001', '73737373-0000-4000-8000-000000000001', 'owner'),
  ('73737373-1111-4000-8000-000000000001', '73737373-0000-4000-8000-000000000002', 'baker'),
  ('73737373-1111-4000-8000-000000000001', '73737373-0000-4000-8000-000000000003', 'viewer'),
  ('73737373-1111-4000-8000-000000000002', '73737373-0000-4000-8000-000000000004', 'owner');

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

-- 1. proprietario
select pg_temp.act_as('73737373-0000-4000-8000-000000000001');
do $$
declare r jsonb; v jsonb;
begin
  r := public.save_work_draft('plan', '', '{"planDate":"2026-11-29","notes":"","rows":[]}'::jsonb, 'riga 1', 'bbbbbbbb-0000-4000-8000-000000000001');
  assert r->>'request_key' = 'bbbbbbbb-0000-4000-8000-000000000001', 'request key stored';
  -- aggiornamento senza chiave: la chiave resta
  r := public.save_work_draft('plan', '', '{"planDate":"2026-11-29","notes":"v2","rows":[]}'::jsonb, null, null);
  assert r->>'request_key' = 'bbbbbbbb-0000-4000-8000-000000000001', 'request key preserved on update, got ' || r::text;
  -- P3 (075): il payload si legge solo con get_my_work_draft (proprietario)
  select g.payload into v from public.get_my_work_draft('plan', '') g;
  assert v->>'notes' = 'v2', 'owner updates own draft';
end $$;
reset role;

-- 2. collega: legge, non sovrascrive, non scarta
select pg_temp.act_as('73737373-0000-4000-8000-000000000002');
do $$
declare n int; v jsonb; failed boolean := false;
begin
  select count(*) into n from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001';
  assert n = 1, 'colleague in the same org reads the draft (D3 = B)';
  perform public.save_work_draft('plan', '', '{"planDate":"2026-12-01","notes":"del collega","rows":[]}'::jsonb, null, null);
  perform public.discard_work_draft('plan', ''); -- scarta solo la SUA
  -- P3 (075): il collega vede la riga in coda ma NON payload né request_key
  begin
    select payload into v from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001';
    assert false, 'colleague must not read the payload';
  exception when insufficient_privilege then null;
  end;
  begin
    perform request_key from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001';
    assert false, 'colleague must not read the request_key';
  exception when insufficient_privilege then null;
  end;
  assert not exists (select 1 from public.get_my_work_draft('plan', '') g where g.owner_id = '73737373-0000-4000-8000-000000000001'),
    'get_my_work_draft returns only the caller''s draft';
  begin
    update work_drafts set payload = '{"x":1}'::jsonb where owner_id = '73737373-0000-4000-8000-000000000001';
  exception when insufficient_privilege then failed := true;
  end;
  assert failed, 'direct UPDATE must be denied';
  select count(*) into n from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001';
  assert n = 1, 'colleague discard must not remove owner draft';
end $$;
reset role;
do $$ begin
  assert (select payload->>'notes' from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001' and kind = 'plan') = 'v2',
    'colleague save must not overwrite owner draft';
end $$;

-- 3. altra org: non vede
select pg_temp.act_as('73737373-0000-4000-8000-000000000004');
do $$
declare n int;
begin
  select count(*) into n from work_drafts;
  assert n = 0, 'other org must see no drafts, got ' || n;
end $$;
reset role;

-- 5. viewer e input non validi
select pg_temp.act_as('73737373-0000-4000-8000-000000000003');
do $$
declare failed boolean := false;
begin
  begin
    perform public.save_work_draft('plan', '', '{}'::jsonb, null, null);
  exception when sqlstate 'P0050' then failed := true;
  end;
  assert failed, 'viewer rejected';
end $$;
reset role;
select pg_temp.act_as('73737373-0000-4000-8000-000000000001');
do $$
declare failed boolean := false;
begin
  begin perform public.save_work_draft('sale', '', '{}'::jsonb, null, null);
  exception when sqlstate 'P0042' then failed := true; end;
  assert failed, 'kind sale stays on device (D2 = C)';
  failed := false;
  begin perform public.save_work_draft('plan', '', '[1,2]'::jsonb, null, null);
  exception when sqlstate 'P0042' then failed := true; end;
  assert failed, 'payload must be an object';
end $$;
reset role;

-- 4. scadenza: invecchio la bozza del proprietario (come superuser)
update work_drafts set updated_at = now() - interval '8 days'
where owner_id = '73737373-0000-4000-8000-000000000001' and kind = 'plan';
select pg_temp.act_as('73737373-0000-4000-8000-000000000002');
do $$
declare n int;
begin
  select count(*) into n from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001';
  assert n = 0, 'expired draft must be invisible';
  perform public.save_work_draft('recipe-import', '', '{"recipes":[]}'::jsonb, null, null);
end $$;
reset role;
do $$
declare n int;
begin
  select count(*) into n from work_drafts where owner_id = '73737373-0000-4000-8000-000000000001';
  assert n = 0, 'expired draft purged on the next save in the org';
end $$;

-- 6. last_line_id appartiene al ricevimento
insert into purchase_receipts (id, organization_id, mode, created_by) values
  ('73737373-2222-4000-8000-000000000001', '73737373-1111-4000-8000-000000000001', 'bakery', '73737373-0000-4000-8000-000000000001'),
  ('73737373-2222-4000-8000-000000000002', '73737373-1111-4000-8000-000000000001', 'bakery', '73737373-0000-4000-8000-000000000001');
insert into purchase_receipt_lines (id, receipt_id, raw_product_name, qty_received, unit, line_status, sort_order) values
  ('73737373-3333-4000-8000-000000000001', '73737373-2222-4000-8000-000000000001', 'Farina 00', 0, 'kg', 'pending', 1),
  ('73737373-3333-4000-8000-000000000002', '73737373-2222-4000-8000-000000000002', 'Zucchero', 0, 'kg', 'pending', 1);
select pg_temp.act_as('73737373-0000-4000-8000-000000000002');
do $$
declare failed boolean := false; v uuid;
begin
  update purchase_receipts set last_line_id = '73737373-3333-4000-8000-000000000001', last_line_at = now()
  where id = '73737373-2222-4000-8000-000000000001';
  select last_line_id into v from purchase_receipts where id = '73737373-2222-4000-8000-000000000001';
  assert v = '73737373-3333-4000-8000-000000000001', 'own line accepted (colleague can save the shared receipt)';
  begin
    update purchase_receipts set last_line_id = '73737373-3333-4000-8000-000000000002'
    where id = '73737373-2222-4000-8000-000000000001';
  exception when foreign_key_violation then failed := true;
  end;
  assert failed, 'a line of another receipt must be rejected';
end $$;
reset role;
delete from purchase_receipt_lines where id = '73737373-3333-4000-8000-000000000001';
do $$
declare v uuid;
begin
  select last_line_id into v from purchase_receipts where id = '73737373-2222-4000-8000-000000000001';
  assert v is null, 'deleting the line resets last_line_id';
end $$;

-- 7. P3 (075): slot per proprietario, scadenza coerente, cambio di ruolo
select pg_temp.act_as('73737373-0000-4000-8000-000000000002');  -- baker (la sua 'plan' l'ha scartata al punto 2)
do $$
declare failed boolean := false; i int;
begin
  -- 'recipe-import' '' (creata al punto 4) + 4 ambiti = 5 aperte
  for i in 1..4 loop
    perform public.save_work_draft('plan', 'ambito-' || i, '{"planDate":"2026-12-01","notes":"","rows":[]}'::jsonb, null, null);
  end loop;
  begin
    perform public.save_work_draft('plan', 'ambito-5', '{"planDate":"2026-12-01","notes":"","rows":[]}'::jsonb, null, null);
  exception when sqlstate 'P0042' then failed := true;
  end;
  assert failed, 'a sixth open draft per owner must be rejected';
  -- aggiornare una bozza esistente resta possibile anche al limite
  perform public.save_work_draft('plan', 'ambito-1', '{"planDate":"2026-12-02","notes":"agg","rows":[]}'::jsonb, null, null);
end $$;
reset role;
-- una scaduta non conta negli slot e non si riapre
update work_drafts set updated_at = now() - interval '8 days'
 where owner_id = '73737373-0000-4000-8000-000000000002' and scope = 'ambito-3';
select pg_temp.act_as('73737373-0000-4000-8000-000000000002');
do $$ begin
  assert not exists (select 1 from public.get_my_work_draft('plan', 'ambito-3')), 'expired draft not returned to its owner';
  -- la scaduta libera lo slot: una bozza nuova si apre
  perform public.save_work_draft('plan', 'ambito-5', '{"planDate":"2026-12-01","notes":"","rows":[]}'::jsonb, null, null);
end $$;
reset role;
-- cambio di ruolo: il baker diventa viewer → non salva né scarta, rilegge la propria
update org_members set role = 'viewer'
 where user_id = '73737373-0000-4000-8000-000000000002' and organization_id = '73737373-1111-4000-8000-000000000001';
select pg_temp.act_as('73737373-0000-4000-8000-000000000002');
do $$
declare failed boolean := false;
begin
  begin perform public.save_work_draft('plan', 'ambito-1', '{"planDate":"2026-12-01","notes":"","rows":[]}'::jsonb, null, null);
  exception when sqlstate 'P0050' then failed := true; end;
  assert failed, 'demoted viewer cannot save';
  failed := false;
  begin perform public.discard_work_draft('plan', 'ambito-1');
  exception when sqlstate 'P0050' then failed := true; end;
  assert failed, 'demoted viewer cannot discard (074)';
  assert exists (select 1 from public.get_my_work_draft('plan', 'ambito-1')), 'demoted viewer still reads own draft';
end $$;
reset role;

select 'WORK DRAFTS ASSERTIONS PASSED' as result;

rollback;
