-- =============================================================================
-- 106_purchase_vat.sql — IVA sugli acquisti: aliquota e natura sulle righe dei
-- documenti, riepilogo IVA del documento, partita IVA del fornitore.
--
-- Forma presa dalla fattura elettronica (FatturaPA, DettaglioLinee e DatiRiepilogo):
--   • riga: AliquotaIVA e, solo con aliquota 0, la Natura (N1 … N7, con sottocodici);
--   • riepilogo: per ogni aliquota/natura, imponibile e imposta COME SCRITTI sul
--     documento (non ricalcolati): comprendono spese accessorie e arrotondamenti
--     che le righe da sole non spiegano.
-- Le aliquote dei documenti NON sono limitate a 4/5/10/22: si conserva quella
-- stampata (esistono percentuali di compensazione e aliquote storiche).
-- `vat_check` è l'esito della quadratura (modules/fiscal/document-vat.ts):
-- vive sul documento, non fra le anomalie del confronto con l'ordine, che quel
-- confronto riscrive a ogni passaggio.
-- Il credito IVA nasce solo da fatture e note di credito, mai dai DDT.
-- =============================================================================

alter table public.suppliers
  add column if not exists vat_number text
    constraint suppliers_vat_number_check check (vat_number is null or vat_number ~ '^[0-9]{11}$');
comment on column public.suppliers.vat_number is
  'Partita IVA italiana del fornitore (11 cifre). Serve a riconoscerlo nelle fatture elettroniche.';
create index if not exists idx_suppliers_org_vat on public.suppliers (organization_id, vat_number) where vat_number is not null;

-- I permessi su suppliers sono per COLONNA (063): la nuova colonna va concessa, o l'import della
-- fattura elettronica non può salvare la partita IVA letta e il fornitore non verrebbe riconosciuto.
grant insert (vat_number), update (vat_number) on public.suppliers to authenticated;

alter table public.document_line_items
  add column if not exists vat_rate numeric(5,2)
    constraint document_line_items_vat_rate_check check (vat_rate is null or (vat_rate >= 0 and vat_rate <= 100)),
  add column if not exists vat_nature text
    constraint document_line_items_vat_nature_check check (vat_nature is null or vat_nature ~ '^N[1-7](\.[1-9])?$');
alter table public.document_line_items drop constraint if exists document_line_items_vat_nature_rate_check;
alter table public.document_line_items add constraint document_line_items_vat_nature_rate_check
  check (vat_nature is null or vat_rate = 0);
comment on column public.document_line_items.vat_rate is
  'Aliquota IVA della riga com''è sul documento. null = non letta/non indicata: mai presunta.';
comment on column public.document_line_items.vat_nature is
  'Natura dell''operazione senza imposta (N1…N7), solo con aliquota 0.';

alter table public.commercial_documents
  add column if not exists vat_check jsonb,
  add column if not exists einvoice jsonb;
comment on column public.commercial_documents.vat_check is
  'Esito della quadratura IVA: { status: ok|mismatch|incomplete, issues: [...] }. null = mai controllata.';
comment on column public.commercial_documents.einvoice is
  'Dati della fattura elettronica importata (tipo documento, formato, bollo, arrotondamento, ritenuta). null = non è un XML.';

create table if not exists public.document_vat_summary (
  id             uuid primary key default gen_random_uuid(),
  document_id    uuid not null references public.commercial_documents(id) on delete cascade,
  vat_rate       numeric(5,2) not null check (vat_rate >= 0 and vat_rate <= 100),
  vat_nature     text check (vat_nature is null or vat_nature ~ '^N[1-7](\.[1-9])?$'),
  taxable_amount numeric(14,2) not null,
  tax_amount     numeric(14,2) not null,
  exigibility    text check (exigibility is null or exigibility in ('I', 'D', 'S')),
  source         text not null default 'operator' check (source in ('document_read', 'operator', 'xml')),
  created_at     timestamptz not null default now(),
  constraint document_vat_summary_nature_rate_check check (vat_nature is null or vat_rate = 0)
);
create unique index if not exists document_vat_summary_unique
  on public.document_vat_summary (document_id, vat_rate, coalesce(vat_nature, ''));
comment on table public.document_vat_summary is
  'Riepilogo IVA del documento, per aliquota/natura, com''è scritto sul documento (DatiRiepilogo).';

alter table public.document_vat_summary enable row level security;

-- Stesse regole di document_line_items: l'organizzazione del documento e chi l'ha caricato; il viewer non scrive.
create policy dvs_select on public.document_vat_summary
  for select using (exists (
    select 1 from public.commercial_documents d
    where d.id = document_vat_summary.document_id
      and (d.organization_id = current_organization_id() or d.uploaded_by_org_id = current_organization_id())));
create policy dvs_write on public.document_vat_summary
  for all using (exists (
    select 1 from public.commercial_documents d
    where d.id = document_vat_summary.document_id
      and (d.organization_id = current_organization_id() or d.uploaded_by_org_id = current_organization_id())))
  with check (exists (
    select 1 from public.commercial_documents d
    where d.id = document_vat_summary.document_id
      and (d.organization_id = current_organization_id() or d.uploaded_by_org_id = current_organization_id())));
create policy document_vat_summary_writer_insert on public.document_vat_summary
  as restrictive for insert with check (coalesce((current_org_role())::text, 'viewer') <> 'viewer');
create policy document_vat_summary_writer_update on public.document_vat_summary
  as restrictive for update using (coalesce((current_org_role())::text, 'viewer') <> 'viewer');
create policy document_vat_summary_writer_delete on public.document_vat_summary
  as restrictive for delete using (coalesce((current_org_role())::text, 'viewer') <> 'viewer');

grant select, insert, update, delete on public.document_vat_summary to authenticated;
grant all on public.document_vat_summary to service_role;
