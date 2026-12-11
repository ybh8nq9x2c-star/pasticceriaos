-- Rollback della 106: perde aliquote, nature, riepiloghi IVA e partite IVA dei fornitori.
drop table if exists public.document_vat_summary;
alter table public.commercial_documents drop column if exists einvoice, drop column if exists vat_check;
alter table public.document_line_items drop constraint if exists document_line_items_vat_nature_rate_check;
alter table public.document_line_items drop column if exists vat_nature, drop column if exists vat_rate;
drop index if exists public.idx_suppliers_org_vat;
alter table public.suppliers drop column if exists vat_number;
