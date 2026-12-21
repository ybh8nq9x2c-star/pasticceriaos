#!/usr/bin/env bash
# Due operatori, due chiavi di richiesta. Il secondo conferma da una scheda non aggiornata.
# Il runner di chain.sh riserva questa prova a un database effimero.
set -euo pipefail
[[ "${CHAIN_TEST_BOOTSTRAP:-0}" == 1 ]] || { echo "Serve un database di prova effimero" >&2; exit 1; }
: "${DATABASE_URL:?}"
sql=(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=verbose)
tmp=$(mktemp -d)
IFS='|' read -r org owner baker cake < <("${sql[@]}" -c 'select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()')
cleanup() {
  rm -f "$tmp/ready" "$tmp/error"
  rmdir "$tmp"
  "${sql[@]}" <<SQL
begin;
delete from public.customer_order_sales where organization_id='$org';
delete from public.customer_payments where organization_id='$org';
delete from public.customer_quotes where organization_id='$org';
delete from public.customer_orders where organization_id='$org';
delete from public.production_plans where organization_id='$org';
delete from public.sales where organization_id='$org';
delete from public.organizations where id='$org';
delete from auth.users where id in ('$owner','$baker');
commit;
SQL
}
trap cleanup EXIT
"${sql[@]}" <<SQL
insert into auth.users(instance_id,id,aud,role,email)
  select '00000000-0000-0000-0000-000000000000',u,'authenticated','authenticated',u::text||'@test.invalid'
  from unnest(array['$owner'::uuid,'$baker'::uuid]) u;
insert into public.organizations(id,name,slug,account_type) values('$org','Prova','test-$org','customer');
insert into public.org_members(organization_id,user_id,role) values('$org','$owner','owner'),('$org','$baker','baker');
insert into public.recipes(id,organization_id,name,base_portions,yield_quantity,yield_unit)
  values('$cake','$org','Torta',10,1,'pz');
insert into public.finished_goods_movements(organization_id,recipe_id,movement_type,quantity_delta)
  values('$org','$cake','production_output',10);
SQL

actor() { printf "set role authenticated; set request.jwt.claims = '{\"sub\":\"%s\",\"role\":\"authenticated\"}';" "$1"; }
concurrent() {
  local label=$1 query=$2 pid i
  rm -f "$tmp/ready"
  # La prima sessione segnala quando ha scritto e tiene aperta la transazione.
  "${sql[@]}" >/dev/null <<SQL &
begin;
$(actor "$owner")
$query;
\! touch "$tmp/ready"
select pg_sleep(0.6);
commit;
SQL
  pid=$!
  for ((i=0;i<200;i++)); do
    if [[ -f "$tmp/ready" ]]; then break; fi
    sleep 0.025
  done
  [[ -f "$tmp/ready" ]] || { wait "$pid"; return 1; }
  if "${sql[@]}" -c "$(actor "$baker") $query" >/dev/null 2>"$tmp/error"; then
    wait "$pid"
    echo "Doppia conferma accettata per $label" >&2
    return 1
  fi
  wait "$pid"
  grep -q 'P0290' "$tmp/error" || { cat "$tmp/error" >&2; return 1; }
  echo "  $label: bloccata la seconda conferma"
}

# La 131 usa le scorte già pronte solo per i ritiri di oggi a Roma.
# Due giorni civili mantengono il ritiro futuro anche se tra le sessioni scatta mezzanotte.
quote=$("${sql[@]}" -c "$(actor "$owner")
  select public.save_customer_quote(null,null,jsonb_build_object('customer_name','Prova','pickup_date',
    (now() at time zone 'Europe/Rome')::date + 2,
    'deposit_requested',40,'items',jsonb_build_array(jsonb_build_object(
      'recipe_id','$cake','description','Torta','quantity',1,'unit_price',120))),gen_random_uuid())->>'id'")
concurrent "Preventivo" "select public.decide_customer_quote('$quote',1,true,gen_random_uuid())"
booking=$("${sql[@]}" -c "select id from public.customer_orders where organization_id='$org'")
concurrent "Acconto" "select public.record_customer_payment('$booking','deposit',40,0,gen_random_uuid())"
"${sql[@]}" -c "update public.customer_orders set status='ready' where id='$booking'"
concurrent "Vendita con saldo" "select public.register_pickup_sale('$booking',jsonb_build_object(
  'source','manual','external_sale_id',gen_random_uuid(),'sold_at',now(),'lines',jsonb_build_array(
    jsonb_build_object('recipe_id','$cake','quantity',1,'unit_price',120))),40,80,gen_random_uuid())"
"${sql[@]}" <<SQL
do \$\$
begin
  assert (select pickup_date=(created_at at time zone 'Europe/Rome')::date + 2
          from public.customer_quotes where id='$quote');
  assert (select status='delivered' from public.customer_orders where id='$booking');
  assert (select sum(batch_count)=1 from public.production_plan_items where recipe_id='$cake');
  assert (select count(*)=2 and sum(amount)=120 from public.customer_payments where order_id='$booking');
  assert (select count(*)=1 and sum(total_amount)=120 from public.sales where organization_id='$org');
  assert (select current_quantity=9 from public.finished_goods_levels where recipe_id='$cake');
end \$\$;
SQL
