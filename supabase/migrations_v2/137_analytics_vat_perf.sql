-- Lo scontrino conta una sola volta, anche quando manca il dettaglio.
-- Calcolare le somme delle righe solo sugli scontrini del periodo evita
-- di ricercare ogni riga priva di aliquota una seconda volta.
begin;

create or replace function public.vat_monthly(p_from date, p_to date)
returns table (
  month date, side text, vat_rate numeric, vat_nature text,
  gross numeric, taxable numeric, tax numeric, items integer, recipe_rate_gross numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  with org as (select current_organization_id() as id),
  tickets as materialized (
    select date_trunc('month', (sa.sold_at at time zone 'Europe/Rome'))::date as month,
           sa.id as sale_id, sa.total_amount
    from sales sa
    where sa.organization_id = (select id from org) and sa.status not in ('reversed', 'void')
      and sa.sold_at >= (p_from::timestamp at time zone 'Europe/Rome')
      and sa.sold_at < ((p_to+1)::timestamp at time zone 'Europe/Rome')
  ),
  sale_base as (
    select t.month, sl.vat_rate, sl.vat_source, sl.line_amount
    from tickets t join sale_lines sl on sl.sale_id = t.sale_id
    where sl.organization_id = (select id from org)
  ),
  docs as (
    select d.id, date_trunc('month', d.document_date)::date as month,
           case when d.document_type = 'credit_note' then -1 else 1 end as sign,
           d.vat_check,
           exists (select 1 from document_vat_summary s where s.document_id = d.id) as has_summary
    from commercial_documents d
    join org on org.id = d.organization_id
    where d.document_type in ('invoice', 'credit_note')
      and d.document_date between p_from and p_to
      -- Un documento corretto da un gemello non conta: conta la correzione. Ma i dati di una fattura
      -- elettronica (XML) sono quelli esatti: una foto o una registrazione a mano salvata dopo come
      -- «correzione» non li scalza. In quel caso resta l'XML ed esce la correzione non-XML.
      and not exists (
        select 1 from commercial_documents c
        where c.twin_document_id = d.id and c.twin_relation = 'correction' and c.organization_id = d.organization_id
          and not (d.einvoice is not null and c.einvoice is null))
      and not (d.twin_relation = 'correction' and d.einvoice is null and exists (
        select 1 from commercial_documents o
        where o.id = d.twin_document_id and o.organization_id = d.organization_id and o.einvoice is not null))
  )
  -- vendite con aliquota e importo
  select b.month, 'sales'::text, b.vat_rate, null::text,
         sum(b.line_amount), null::numeric, null::numeric, count(*)::int,
         coalesce(sum(b.line_amount) filter (where b.vat_source = 'recipe'), 0)
  from sale_base b
  where b.vat_rate is not null and b.line_amount is not null
  group by b.month, b.vat_rate
  union all
  -- vendite fuori dall'IVA: manca l'aliquota o l'importo
  select b.month, 'sales_missing', null, null,
         sum(b.line_amount), null, null, count(*)::int, 0
  from sale_base b
  where b.vat_rate is null or b.line_amount is null
  group by b.month
  union all
  -- scontrini del mese
  select t.month, 'sales_receipts', null, null, sum(t.total_amount), null, null, count(*)::int, 0
  from tickets t
  group by t.month
  union all
  -- acquisti dal riepilogo IVA del documento
  select d.month, 'purchases', s.vat_rate, s.vat_nature,
         null, sum(d.sign * s.taxable_amount), sum(d.sign * s.tax_amount), count(distinct d.id)::int, 0
  from docs d join document_vat_summary s on s.document_id = d.id
  group by d.month, s.vat_rate, s.vat_nature
  union all
  -- acquisti dalle righe, per i documenti senza riepilogo: imposta per documento e aliquota
  select x.month, 'purchases', x.vat_rate, x.vat_nature,
         null, sum(x.taxable), sum(round(x.taxable * x.vat_rate / 100, 2)), count(distinct x.id)::int, 0
  from (
    select d.id, d.month, l.vat_rate, l.vat_nature, sum(d.sign * l.line_total) as taxable
    from docs d join document_line_items l on l.document_id = d.id
    where not d.has_summary and l.vat_rate is not null and l.line_total is not null
    group by d.id, d.month, l.vat_rate, l.vat_nature
  ) x
  group by x.month, x.vat_rate, x.vat_nature
  union all
  select d.month, 'purchases_missing', null, null,
         null, sum(d.sign * l.line_total), null, count(*)::int, 0
  from docs d join document_line_items l on l.document_id = d.id
  where not d.has_summary and (l.vat_rate is null or l.line_total is null)
  group by d.month
  union all
  select d.month, 'purchases_docs', null, null, null, null, null, count(*)::int, 0
  from docs d group by d.month
  union all
  select d.month, 'purchases_mismatch', null, null, null, null, null, count(*)::int, 0
  from docs d where d.vat_check->>'status' = 'mismatch' group by d.month;
$$;

revoke all on function public.vat_monthly(date, date) from public, anon;
grant execute on function public.vat_monthly(date, date) to authenticated, service_role;

commit;
