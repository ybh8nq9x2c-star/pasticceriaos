#!/usr/bin/env bash
# =============================================================================
# counter_close_two_devices.sh — Chiusura P0, P5 (migration 077), DUE sessioni reali.
# Gira SOLO su DB effimero (CHAIN_TEST_BOOTSTRAP=1).
#   D1  due dispositivi contano lo stesso prodotto (saldo 6, 6 scartati) con chiavi
#       diverse, in contemporanea: A tiene la transazione 2 s, B attende il lock e
#       fallisce con P0053 → UN solo scarico, saldo 0 (prima della 077: due
#       scarichi, saldo −6).
# =============================================================================
set -euo pipefail
: "${DATABASE_URL:?}"
P=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -At)

ORG=9f000000-0000-0000-0000-00000000000a
USR=9f000000-0000-0000-0000-0000000000a1
REC=9f000000-0000-0000-0000-0000000007a1
AS="set role authenticated; select set_config('request.jwt.claims', json_build_object('sub','$USR','role','authenticated')::text, false);"

cleanup() {
  "${P[@]}" <<SQL >/dev/null
delete from finished_goods_movements where organization_id = '$ORG';
delete from finished_goods_levels where organization_id = '$ORG';
delete from organizations where id = '$ORG';
delete from auth.users where id = '$USR';
SQL
}
fail() { echo "✗ counter_close_two_devices: $*" >&2; cleanup; exit 1; }

cleanup
"${P[@]}" <<SQL >/dev/null
insert into auth.users (instance_id, id, aud, role, email)
values ('00000000-0000-0000-0000-000000000000', '$USR', 'authenticated', 'authenticated', 'p5c@test.local');
insert into organizations (id, name, slug, account_type) values ('$ORG', 'P5 Conc', 'p5-conc', 'customer');
insert into org_members (organization_id, user_id, role) values ('$ORG', '$USR', 'baker');
insert into recipes (id, organization_id, name, base_portions) values ('$REC', '$ORG', 'Cornetti C', 10);
insert into finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type)
values ('$ORG', '$REC', 'production_output', 6, 'production_plan');
SQL

line() { echo "jsonb_build_array(jsonb_build_object('key','$1','recipe_id','$REC','quantity',6,'expected_balance',6))"; }
tmp="$(mktemp -d)"
"${P[@]}" -c "$AS begin; select public.close_counter_batch($(line 11111111-0000-4000-8000-00000000000a), null)->0->>'status'; select pg_sleep(2); commit;" > "$tmp/a" &
sleep 0.3
"${P[@]}" -c "$AS select public.close_counter_batch($(line 22222222-0000-4000-8000-00000000000b), null)->0->>'code';" > "$tmp/b"
wait
grep -qx 'recorded' "$tmp/a" || fail "D1 il primo dispositivo non ha registrato: $(cat "$tmp/a")"
grep -qx 'P0053' "$tmp/b" || fail "D1 il secondo dispositivo doveva fallire con P0053: $(cat "$tmp/b")"
n=$("${P[@]}" -c "select count(*) from finished_goods_movements where organization_id = '$ORG' and movement_type = 'waste';")
q=$("${P[@]}" -c "select current_quantity from finished_goods_levels where organization_id = '$ORG' and recipe_id = '$REC';")
[[ "$n" == "1" ]] || fail "D1 attesi 1 scarico, trovati $n"
[[ "${q%%.*}" == "0" ]] || fail "D1 saldo atteso 0, trovato $q"
echo "  D1 OK: due dispositivi sullo stesso conteggio → uno scarico, il secondo rifiutato (P0053)"
cleanup
