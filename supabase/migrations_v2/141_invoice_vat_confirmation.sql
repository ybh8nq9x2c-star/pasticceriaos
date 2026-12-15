-- Conferma esplicita di una stima già mostrata. Nessuna sostituzione di un
-- riepilogo esistente, neppure se arriva dal sito dopo l'anteprima in chat.
begin;
create function public.confirm_invoice_vat(p_document_id uuid, p_expected jsonb, p_rows jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  org uuid := public.current_organization_id();
  d public.commercial_documents%rowtype;
  actual_lines jsonb;
  checked_rows jsonb;
begin
  perform public.assert_org_writer('confirm_invoice_vat');
  if org is null or public.current_account_type()::text is distinct from 'customer' then
    return false;
  end if;
  select * into d from public.commercial_documents
    where id = p_document_id and organization_id = org for update;
  if not found or d.document_type <> 'invoice' or d.einvoice is not null
      or d.reading_coverage is distinct from 'complete'
      or d.reading_detail->'estimateAllowed' is distinct from 'true'::jsonb
      or d.reading_detail is distinct from p_expected->'reading'
      or jsonb_build_array(d.supplier_id, d.document_number, d.document_date, d.total_amount)
           is distinct from p_expected->'header'
      or exists(select from public.document_vat_summary where document_id = d.id)
      or exists(select from public.commercial_documents c where c.organization_id = org and
        ((c.twin_document_id = d.id and c.twin_relation = 'correction')
         or (d.twin_document_id = c.id and d.twin_relation = 'correction' and c.einvoice is not null)))
  then return false; end if;

  -- L'ordine è quello della scheda. Nessuna riga aggiunta, rimossa o cambiata
  -- tra l'ultimo controllo del servizio e la registrazione.
  select jsonb_agg(jsonb_build_array(l.id, l.description, l.quantity, l.unit, l.source,
                     l.line_total, l.vat_rate, l.vat_nature) order by l.created_at, l.id)
    into actual_lines from (
      select * from public.document_line_items where document_id = d.id for update
    ) l;
  if actual_lines is null or actual_lines is distinct from p_expected->'lines'
      or jsonb_array_length(actual_lines) <> jsonb_array_length(d.reading_detail->'lines')
  then return false; end if;

  -- Sono gli importi stampati a far fede, anche se le confezioni sono state
  -- convertite in pezzi. Rifiuta cifre diverse da quelle vistate dall'operatore.
  if exists(select from jsonb_array_elements(d.reading_detail->'lines') x
    where coalesce((x->>'vatRate')::numeric,0) not in (4,5,10,22)
       or coalesce((x#>>'{printed,amount}')::numeric,0) <= 0
       or (x#>>'{printed,amount}')::numeric <> round((x#>>'{printed,amount}')::numeric,2)
       or x->>'vatSource' = 'ambiguous' or x->'uncertain' = 'true'::jsonb)
  then return false; end if;
  select jsonb_agg(jsonb_build_object('vatRate', rate, 'taxable', base,
           'tax', round(base * rate / 100, 2)) order by rate)
    into checked_rows from (
      select (x->>'vatRate')::numeric rate, sum((x#>>'{printed,amount}')::numeric) base
        from jsonb_array_elements(d.reading_detail->'lines') x group by 1
    ) totals;
  if checked_rows is null or p_rows is distinct from checked_rows
      or (d.total_amount is not null and d.total_amount <>
          (select sum((x->>'taxable')::numeric + (x->>'tax')::numeric)
           from jsonb_array_elements(checked_rows) x))
  then return false; end if;

  insert into public.document_vat_summary(document_id, vat_rate, taxable_amount, tax_amount, source)
    select d.id, (x->>'vatRate')::numeric, (x->>'taxable')::numeric, (x->>'tax')::numeric, 'operator'
      from jsonb_array_elements(checked_rows) x;
  update public.commercial_documents set vat_check =
    '{"status":"ok","issues":[],"summaryFrom":"document"}'::jsonb
    where id = d.id and organization_id = org;
  if not found then raise exception 'Riepilogo IVA non registrato.' using errcode = 'P0042'; end if;
  return true;
end;
$$;
revoke all on function public.confirm_invoice_vat(uuid,jsonb,jsonb) from public, anon;
grant execute on function public.confirm_invoice_vat(uuid,jsonb,jsonb) to authenticated;
commit;
