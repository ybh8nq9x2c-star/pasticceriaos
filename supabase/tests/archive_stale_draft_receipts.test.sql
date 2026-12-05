-- =============================================================================
-- archive_stale_draft_receipts.test.sql — migration 096.
-- Una scrittura sola, condizionata al momento della modifica:
--   1. guscio vecchio (bozza, nessuna riga, nessun documento) → archiviato;
--   2. bozza vecchia con una riga inserita direttamente (senza RPC, last_line_id nullo) → resta;
--   3. bozza vecchia con documento d'origine → resta;
--   4. bozza vecchia con riga registrata da RPC (last_line_id valorizzato) → resta;
--   5. guscio recente → resta; ricevimento non in bozza → resta;
--   6. guscio di un'altra pasticceria → intatto (RLS + current_organization_id);
--   7. viewer: rifiutato dalla guardia di scrittura dei ricevimenti, nulla archiviato;
--   8. idempotente: seconda chiamata → 0; anon senza execute.
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '96000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'arch-owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', '96000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'arch-viewer@test.local'),
  ('00000000-0000-0000-0000-000000000000', '96000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'arch-other@test.local');
insert into organizations (id, name, slug) values
  ('96000000-1111-4000-8000-000000000001', 'Arch Org', 'arch-org'),
  ('96000000-1111-4000-8000-000000000002', 'Arch Altra', 'arch-altra');
insert into org_members (organization_id, user_id, role) values
  ('96000000-1111-4000-8000-000000000001', '96000000-0000-4000-8000-000000000001', 'owner'),
  ('96000000-1111-4000-8000-000000000001', '96000000-0000-4000-8000-000000000002', 'viewer'),
  ('96000000-1111-4000-8000-000000000002', '96000000-0000-4000-8000-000000000003', 'owner');

insert into commercial_documents (id, organization_id, document_type, document_date)
values ('96000000-2222-4000-8000-000000000001', '96000000-1111-4000-8000-000000000001', 'delivery_note', current_date);

-- r1 guscio vecchio · r2 vecchia con riga diretta · r3 vecchia con documento · r4 vecchia con last_line_id
-- r5 guscio recente · r6 vecchia completata · r7 guscio vecchio dell'altra pasticceria
insert into purchase_receipts (id, organization_id, mode, status, created_by, created_at, source_document_id) values
  ('96000000-3333-4000-8000-000000000001', '96000000-1111-4000-8000-000000000001', 'bakery', 'draft', '96000000-0000-4000-8000-000000000001', now() - interval '10 days', null),
  ('96000000-3333-4000-8000-000000000002', '96000000-1111-4000-8000-000000000001', 'bakery', 'draft', '96000000-0000-4000-8000-000000000001', now() - interval '10 days', null),
  ('96000000-3333-4000-8000-000000000003', '96000000-1111-4000-8000-000000000001', 'bakery', 'draft', '96000000-0000-4000-8000-000000000001', now() - interval '10 days', '96000000-2222-4000-8000-000000000001'),
  ('96000000-3333-4000-8000-000000000004', '96000000-1111-4000-8000-000000000001', 'bakery', 'draft', '96000000-0000-4000-8000-000000000001', now() - interval '10 days', null),
  ('96000000-3333-4000-8000-000000000005', '96000000-1111-4000-8000-000000000001', 'bakery', 'draft', '96000000-0000-4000-8000-000000000001', now() - interval '2 days', null),
  ('96000000-3333-4000-8000-000000000006', '96000000-1111-4000-8000-000000000001', 'bakery', 'completed', '96000000-0000-4000-8000-000000000001', now() - interval '10 days', null),
  ('96000000-3333-4000-8000-000000000007', '96000000-1111-4000-8000-000000000002', 'bakery', 'draft', '96000000-0000-4000-8000-000000000003', now() - interval '10 days', null);
insert into purchase_receipt_lines (id, receipt_id, raw_product_name) values
  ('96000000-4444-4000-8000-000000000002', '96000000-3333-4000-8000-000000000002', 'Riga diretta'),
  ('96000000-4444-4000-8000-000000000004', '96000000-3333-4000-8000-000000000004', 'Riga da RPC');
-- r4: riga registrata come fanno le RPC 091 (riga + testata con last_line_id).
update purchase_receipts set last_line_id = '96000000-4444-4000-8000-000000000004' where id = '96000000-3333-4000-8000-000000000004';

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
end; $$;

-- 7. viewer: nessuna archiviazione
select pg_temp.act_as('96000000-0000-4000-8000-000000000002');
do $$ declare rejected boolean := false; begin
  -- la guardia di scrittura dei ricevimenti (ruolo in sola lettura) rifiuta, come rifiutava la
  -- scrittura diretta di prima: l'indice la chiama in best-effort e ignora l'esito.
  begin
    perform public.archive_stale_draft_receipts(7);
  exception when others then rejected := true;
  end;
  assert rejected, '096-7 il viewer non deve poter archiviare';
end $$;
reset role;
do $$ begin
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000001') = 'draft', '096-7b dopo il viewer il guscio è ancora in bozza';
end $$;

-- 1–6. titolare
select pg_temp.act_as('96000000-0000-4000-8000-000000000001');
do $$ declare n integer; begin
  n := public.archive_stale_draft_receipts(7);
  assert n = 1, '096-1 archiviato solo il guscio vecchio, archiviate ' || n;
  -- 8. idempotente
  n := public.archive_stale_draft_receipts(7);
  assert n = 0, '096-8 seconda chiamata: 0, archiviate ' || n;
end $$;
reset role;
do $$ begin
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000001') = 'cancelled', '096-1b guscio vecchio annullato';
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000002') = 'draft', '096-2 riga diretta: resta';
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000003') = 'draft', '096-3 con documento: resta';
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000004') = 'draft', '096-4 con last_line_id: resta';
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000005') = 'draft', '096-5 recente: resta';
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000006') = 'completed', '096-5b completato: resta';
  assert (select status from purchase_receipts where id = '96000000-3333-4000-8000-000000000007') = 'draft', '096-6 altra pasticceria: intatta';
  assert not has_function_privilege('anon', 'public.archive_stale_draft_receipts(integer)', 'execute'), '096-8b anon senza execute';
end $$;

rollback;
