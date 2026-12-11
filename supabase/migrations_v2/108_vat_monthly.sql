-- =============================================================================
-- 108_vat_monthly.sql — riepilogo IVA mensile: un solo calcolo per sito, grafico e chat.
--
-- `vat_monthly(da, a)` restituisce righe grezze per mese; lo scorporo e i totali
-- li fa modules/fiscal/monthly.ts (puro, testato). security invoker: vale la RLS
-- di chi chiama, quindi solo i dati della propria organizzazione.
--
-- VENDITE (mese della vendita, ora di Roma; scontrini annullati o stornati esclusi)
--   sales              righe con aliquota e importo, per aliquota: gross = importi IVA inclusa
--   sales_missing      righe senza aliquota o senza importo: FUORI dall'IVA, dichiarate
--   sales_receipts     scontrini del mese e somma dei loro totali (per dire quanto è coperto)
-- ACQUISTI (mese della DATA DEL DOCUMENTO; solo fatture e note di credito, mai DDT;
--           un documento sostituito da una sua correzione non conta)
--   purchases          per aliquota/natura: dal riepilogo IVA del documento se c'è,
--                      altrimenti dalle righe con aliquota (imposta = imponibile × aliquota).
--                      Le note di credito hanno segno meno.
--   purchases_missing  righe senza aliquota di documenti senza riepilogo: fuori, dichiarate
--   purchases_docs     documenti del mese · purchases_mismatch: quelli la cui IVA non torna
-- =============================================================================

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
  sale_base as (
    select date_trunc('month', (sa.sold_at at time zone 'Europe/Rome'))::date as month,
           sa.id as sale_id, sa.total_amount,
           sl.vat_rate, sl.vat_source, sl.line_amount
    from sales sa
    join org on org.id = sa.organization_id
    left join sale_lines sl on sl.sale_id = sa.id
    where sa.status not in ('reversed', 'void')
      and (sa.sold_at at time zone 'Europe/Rome')::date between p_from and p_to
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
  where b.sale_id is not null and (b.vat_rate is null or b.line_amount is null)
    and exists (select 1 from sale_lines x where x.sale_id = b.sale_id)
  group by b.month
  union all
  -- scontrini del mese
  select t.month, 'sales_receipts', null, null, sum(t.total_amount), null, null, count(*)::int, 0
  from (select distinct month, sale_id, total_amount from sale_base) t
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

comment on function public.vat_monthly(date, date) is
  'Righe grezze del riepilogo IVA mensile dell''organizzazione corrente (vendite per aliquota, acquisti da fatture e note di credito). Stima gestionale: non è la liquidazione IVA.';
