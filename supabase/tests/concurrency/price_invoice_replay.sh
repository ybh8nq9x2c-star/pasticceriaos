#!/usr/bin/env bash
# =============================================================================
# price_invoice_replay.sh — Chiusura P0, P4 (migration 076) con DUE sessioni reali.
# Gira SOLO su DB effimero (CHAIN_TEST_BOOTSTRAP=1): fixture committate e rimosse.
#   R1  due applicazioni simultanee della STESSA riga di fattura verificata:
#       A tiene la transazione 2 s, B parte quando A è nel pg_sleep → B attende e riceve lo
#       STESSO evento (prima della 076: errore di unicità). Un solo evento.
# =============================================================================
set -euo pipefail
: "${DATABASE_URL:?}"
P=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -At)

ORG=9e000000-0000-0000-0000-00000000000a
USR=9e000000-0000-0000-0000-0000000000a1
ING=9e000000-0000-0000-0000-0000000001a1
DOC=9e000000-0000-0000-0000-0000000000d1
LIN=9e000000-0000-0000-0000-0000000000e1
AS="set role authenticated; select set_config('request.jwt.claims', json_build_object('sub','$USR','role','authenticated')::text, false);"

cleanup() {
  "${P[@]}" <<SQL >/dev/null
delete from commercial_documents where organization_id = '$ORG';
delete from organizations where id = '$ORG';
delete from auth.users where id = '$USR';
SQL
}
fail() { echo "✗ price_invoice_replay: $*" >&2; cleanup; exit 1; }

cleanup
"${P[@]}" <<SQL >/dev/null
insert into auth.users (instance_id, id, aud, role, email)
values ('00000000-0000-0000-0000-000000000000', '$USR', 'authenticated', 'authenticated', 'p4c@test.local');
insert into organizations (id, name, slug, account_type) values ('$ORG', 'P4 Conc', 'p4-conc', 'customer');
insert into org_members (organization_id, user_id, role) values ('$ORG', '$USR', 'owner');
insert into ingredient_products (id, organization_id, name, unit) values ('$ING', '$ORG', 'Burro C', 'kg');
insert into commercial_documents (id, organization_id, document_type, document_status, document_number, document_date)
  values ('$DOC', '$ORG', 'invoice', 'matched', 'C-1', current_date);
insert into document_line_items (id, document_id, ingredient_product_id, description, quantity, unit, unit_price)
  values ('$LIN', '$DOC', '$ING', 'Burro', 10, 'kg', 9.2);
SQL

tmp="$(mktemp -d)"
CALL="select public.record_ingredient_price('$ING', 9.2, 'kg', 'invoice', '$LIN');"
"${P[@]}" -c "$AS begin; $CALL select pg_sleep(2); commit;" 2>"$tmp/ea" | grep -E '^[0-9a-f-]{36}$' > "$tmp/a" &
# P4 (note dello spot-check): niente `sleep` fisso. B parte solo quando A è DENTRO la sua
# transazione, dopo il writer (in pg_sleep): così B trova davvero il lock, anche sotto carico.
ready=0
for _ in $(seq 1 100); do
  n=$("${P[@]}" -c "select count(*) from pg_stat_activity where pid <> pg_backend_pid() and state = 'active' and query like '%pg_sleep(2)%' and query like '%record_ingredient_price%';")
  [[ "$n" == "1" ]] && { ready=1; break; }
  sleep 0.05
done
[[ "$ready" == "1" ]] || fail "R1 la sessione A non è entrata nella transazione entro 5 s"
"${P[@]}" -c "$AS $CALL" 2>"$tmp/eb" | grep -E '^[0-9a-f-]{36}$' > "$tmp/b" || true
wait
[[ -s "$tmp/b" ]] || fail "R1 il secondo concorrente non ha ricevuto l'evento: $(cat "$tmp/eb")"
[[ "$(cat "$tmp/a")" == "$(cat "$tmp/b")" ]] || fail "R1 eventi diversi: $(cat "$tmp/a") vs $(cat "$tmp/b")"
n=$("${P[@]}" -c "select count(*) from ingredient_price_events where source = 'invoice' and source_id = '$LIN';")
[[ "$n" == "1" ]] || fail "R1 attesi 1 evento, trovati $n"
echo "  R1 OK: applicazioni simultanee della stessa riga → stesso evento $(cat "$tmp/a")"
cleanup
