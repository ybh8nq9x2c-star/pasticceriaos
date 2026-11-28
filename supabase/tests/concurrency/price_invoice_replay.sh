#!/usr/bin/env bash
# =============================================================================
# price_invoice_replay.sh — Chiusura P0, P4 (migration 076) con DUE sessioni reali.
# Gira SOLO su DB effimero (CHAIN_TEST_BOOTSTRAP=1): fixture committate e rimosse.
#   R1  due applicazioni simultanee della STESSA riga di fattura verificata:
#       A tiene il lock finché B non risulta in attesa su di esso → B attende e riceve lo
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
# P4 round 3: sovrapposizione GARANTITA, non sperata.
#  1. A chiama il writer (che prende il suo lock), poi si marca «r1_a_locked»: da qui
#     A tiene il lock fino al commit;
#  2. lo script lancia B solo dopo aver visto quel marcatore;
#  3. A non fa commit finché non vede B in ATTESA DI UN LOCK (wait_event_type = 'Lock');
#     se B non entra mai in attesa entro 10 s, A fallisce e il test è rosso.
A_SQL="$AS begin; $CALL
select set_config('application_name', 'r1_a_locked', false);
reset role;  -- la transazione (e il lock) restano; da authenticated wait_event di B non è visibile
do \$\$ declare t int := 0; begin
  loop
    perform pg_stat_clear_snapshot();  -- dentro una transazione pg_stat_activity resta fermo allo snapshot
    exit when exists (select 1 from pg_stat_activity where application_name = 'r1_b' and wait_event_type = 'Lock');
    t := t + 1;
    if t > 200 then raise exception 'R1: la sessione B non è mai entrata in attesa del lock di A'; end if;
    perform pg_sleep(0.05);
  end loop;
end \$\$;
commit;"
"${P[@]}" -c "$A_SQL" 2>"$tmp/ea" | grep -E '^[0-9a-f-]{36}$' > "$tmp/a" &
apid=$!
ready=0
for _ in $(seq 1 200); do
  n=$("${P[@]}" -c "select count(*) from pg_stat_activity where application_name = 'r1_a_locked';")
  [[ "$n" == "1" ]] && { ready=1; break; }
  sleep 0.05
done
[[ "$ready" == "1" ]] || fail "R1 la sessione A non ha preso il lock del writer entro 10 s: $(cat "$tmp/ea")"
"${P[@]}" -c "$AS set application_name = 'r1_b'; $CALL" 2>"$tmp/eb" | grep -E '^[0-9a-f-]{36}$' > "$tmp/b" || true
wait "$apid" || fail "R1 sessione A: $(cat "$tmp/ea")"
[[ -s "$tmp/b" ]] || fail "R1 il secondo concorrente non ha ricevuto l'evento: $(cat "$tmp/eb")"
[[ "$(cat "$tmp/a")" == "$(cat "$tmp/b")" ]] || fail "R1 eventi diversi: $(cat "$tmp/a") vs $(cat "$tmp/b")"
n=$("${P[@]}" -c "select count(*) from ingredient_price_events where source = 'invoice' and source_id = '$LIN';")
[[ "$n" == "1" ]] || fail "R1 attesi 1 evento, trovati $n"
echo "  R1 OK: applicazioni simultanee della stessa riga → stesso evento $(cat "$tmp/a")"
cleanup
