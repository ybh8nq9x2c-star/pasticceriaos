-- Riga originale e conversione confermata. La stima non entra nel registro IVA.
begin;
alter table public.commercial_documents add column reading_detail jsonb
  check (reading_detail is null or (jsonb_typeof(reading_detail) = 'object'
    and jsonb_typeof(reading_detail->'lines') = 'array'
    and jsonb_array_length(reading_detail->'lines') between 1 and 120));
comment on column public.commercial_documents.reading_detail is
  'Dati della lettura e conversioni confermate. Separati da importi fiscali, prezzi e scorte.';
grant select(reading_detail), insert(reading_detail) on public.commercial_documents to authenticated;
create index documents_format_lookup on public.commercial_documents(organization_id,supplier_id,created_at desc)
  where reading_detail is not null;

-- Solo l'ultima versione per codice. Anche un formato non ricordato o modificato
-- invalida il precedente. Non recuperare mai una testata rimasta senza righe.
create function public.document_pack_history(p_supplier uuid,p_codes text[])
returns table(item jsonb)
language sql stable security invoker set search_path = '' as $$
  with recent as (
    select x.item, dense_rank() over(partition by x.item->>'code' order by d.created_at desc,d.id desc) as r
      from public.commercial_documents d
      cross join lateral jsonb_array_elements(d.reading_detail->'lines') x(item)
      where d.organization_id = public.current_organization_id()
        and d.supplier_id = p_supplier and d.reading_detail is not null
        and x.item->>'code' = any(p_codes)
        and exists(select from public.document_line_items l where l.document_id=d.id)
  )
  select recent.item from recent where r=1
$$;
revoke all on function public.document_pack_history(uuid,text[]) from public, anon;
grant execute on function public.document_pack_history(uuid,text[]) to authenticated;
commit;
