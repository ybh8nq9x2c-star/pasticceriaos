-- 137. Un solo scontrino per vendita anche senza righe o con più aliquote.
begin;
insert into auth.users(instance_id,id,aud,role,email)
values ('00000000-0000-0000-0000-000000000000','13700000-0000-4000-8000-000000000001',
  'authenticated','authenticated','vat137@test.local');
insert into public.organizations(id,name,slug,account_type)
select ('13700000-1111-4000-8000-00000000000'||i)::uuid,'Pasticceria '||i,'vat137-'||i,'customer'
from generate_series(1,2) i;
insert into public.org_members(organization_id,user_id,role)
values ('13700000-1111-4000-8000-000000000001','13700000-0000-4000-8000-000000000001','owner');

-- Il 29 marzo 2026 in Italia dura 23 ore.
insert into public.sales(organization_id,external_sale_id,source,sold_at,total_amount,status)
select ('13700000-1111-4000-8000-00000000000'||org)::uuid,ref,'manual',ts::timestamptz,amount,st::public.sale_status
from (values
  (1,'inizio','2026-03-28 23:00:00+00',15,'processed'),
  (1,'senza-righe','2026-03-29 21:59:59+00',5,'processed'),
  (1,'domani','2026-03-29 22:00:00+00',90,'processed'),
  (1,'prima','2026-03-28 22:59:59+00',90,'processed'),
  (1,'annullata','2026-03-29 10:00:00+00',90,'void'),
  (2,'estranea','2026-03-29 10:00:00+00',90,'processed')
) v(org,ref,ts,amount,st);

insert into public.sale_lines(sale_id,organization_id,external_product_ref,product_name_snapshot,quantity,line_amount,vat_rate)
select s.id,s.organization_id,ref,ref,1,amount,rate
from public.sales s cross join (values ('A',11,10),('B',4,null)) v(ref,amount,rate)
where s.organization_id in ('13700000-1111-4000-8000-000000000001','13700000-1111-4000-8000-000000000002')
  and s.external_sale_id <> 'senza-righe';
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"13700000-0000-4000-8000-000000000001"}',true);
do $$
declare d date := '2026-03-29';
begin
  assert exists(select 1 from public.vat_monthly(d,d) where side='sales_receipts' and items=2 and gross=20);
  assert exists(select 1 from public.vat_monthly(d,d) where side='sales' and items=1 and gross=11 and vat_rate=10);
  assert exists(select 1 from public.vat_monthly(d,d) where side='sales_missing' and items=1 and gross=4);
  assert (select count(*)=3 from public.vat_monthly(d,d));
  assert not has_function_privilege('anon','public.vat_monthly(date,date)','execute');
end $$;
rollback;
