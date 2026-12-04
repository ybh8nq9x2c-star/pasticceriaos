#!/usr/bin/env bash
# =============================================================================
# team_access_concurrency.sh — migration 095, DUE sessioni reali per ogni caso.
# Gira SOLO su DB effimero (CHAIN_TEST_BOOTSTRAP=1).
#   T1  lo stesso codice di collegamento consumato da due richieste nello stesso
#       istante: una collega, l'altra trova il codice già usato;
#   T2  due persone con due codici diversi e la STESSA identità del canale: un
#       solo collegamento attivo, l'altro riceve «mittente già collegato»;
#   T3  lo stesso invito accettato due volte in contemporanea: una appartenenza;
#   T4  due titolari che si declassano a vicenda nello stesso istante: ne passa
#       uno, la pasticceria resta con un titolare.
# =============================================================================
set -euo pipefail
: "${DATABASE_URL:?}"
P=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -At)

ORG=9e000000-0000-4000-8000-00000000000a
U1=9e000000-0000-4000-8000-0000000000a1
U2=9e000000-0000-4000-8000-0000000000a2
U3=9e000000-0000-4000-8000-0000000000a3
H1=$(printf '1%.0s' $(seq 1 64))
H2=$(printf '2%.0s' $(seq 1 64))
H3=$(printf '3%.0s' $(seq 1 64))
H4=$(printf '4%.0s' $(seq 1 64))
as() { echo "set role authenticated; select set_config('request.jwt.claims', json_build_object('sub','$1','role','authenticated')::text, false);"; }

cleanup() {
  "${P[@]}" <<SQL >/dev/null
delete from whatsapp_link_attempts;
delete from organizations where id = '$ORG';
delete from auth.users where id in ('$U1', '$U2', '$U3');
SQL
}
fail() { echo "✗ team_access_concurrency: $*" >&2; cleanup; exit 1; }

cleanup
"${P[@]}" <<SQL >/dev/null
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000000', '$U1', 'authenticated', 'authenticated', 'conc-owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '$U2', 'authenticated', 'authenticated', 'conc-baker@example.test', now()),
  ('00000000-0000-0000-0000-000000000000', '$U3', 'authenticated', 'authenticated', 'conc-nuova@example.test', now());
insert into organizations (id, name, slug, account_type) values ('$ORG', 'Team Conc', 'team-conc', 'customer');
insert into org_members (organization_id, user_id, role) values ('$ORG', '$U1', 'owner'), ('$ORG', '$U2', 'baker');
SQL
tmp="$(mktemp -d)"

# ── T1: stesso codice, due richieste ─────────────────────────────────────────
"${P[@]}" -c "$(as "$U1") select public.channel_link_start('telegram', '$H1');" >/dev/null
"${P[@]}" -c "begin; select public.channel_link_claim('telegram', '$H1', 'telegram:9001', null, 'telegram', 'A') ->> 'outcome'; select pg_sleep(2); commit;" > "$tmp/a" &
sleep 0.4
"${P[@]}" -c "select public.channel_link_claim('telegram', '$H1', 'telegram:9002', null, 'telegram', 'B') ->> 'outcome';" > "$tmp/b"
wait
grep -qx 'linked' "$tmp/a" || fail "T1 la prima richiesta doveva collegare: $(cat "$tmp/a")"
grep -qx 'unknown_code' "$tmp/b" || fail "T1 la seconda doveva trovare il codice già usato: $(cat "$tmp/b")"
n=$("${P[@]}" -c "select count(*) from whatsapp_links where user_id = '$U1' and status = 'active';")
[[ "$n" == "1" ]] || fail "T1 atteso 1 collegamento attivo, trovati $n"
who=$("${P[@]}" -c "select wa_user_id from whatsapp_links where user_id = '$U1' and status = 'active';")
[[ "$who" == "telegram:9001" ]] || fail "T1 il collegamento doveva restare alla prima identità, trovato $who"
echo "  T1 OK: stesso codice consumato in contemporanea → un solo collegamento"

# ── T2: due codici, stessa identità ──────────────────────────────────────────
"${P[@]}" -c "$(as "$U1") select public.channel_link_revoke('telegram'); select public.channel_link_start('telegram', '$H2');" >/dev/null
"${P[@]}" -c "$(as "$U2") select public.channel_link_start('telegram', '$H3');" >/dev/null
"${P[@]}" -c "begin; select public.channel_link_claim('telegram', '$H2', 'telegram:9100', null, 'telegram', 'A') ->> 'outcome'; select pg_sleep(2); commit;" > "$tmp/a" &
sleep 0.4
"${P[@]}" -c "select public.channel_link_claim('telegram', '$H3', 'telegram:9100', null, 'telegram', 'B') ->> 'outcome';" > "$tmp/b"
wait
grep -qx 'linked' "$tmp/a" || fail "T2 la prima persona doveva collegare: $(cat "$tmp/a")"
grep -qx 'sender_already_linked' "$tmp/b" || fail "T2 la seconda doveva essere respinta: $(cat "$tmp/b")"
n=$("${P[@]}" -c "select count(*) from whatsapp_links where wa_user_id = 'telegram:9100' and status = 'active';")
[[ "$n" == "1" ]] || fail "T2 atteso 1 collegamento attivo per l'identità, trovati $n"
echo "  T2 OK: stessa identità chiesta da due persone → un solo collegamento valido"

# ── T3: stesso invito accettato due volte ────────────────────────────────────
"${P[@]}" -c "$(as "$U1") select public.team_invite_create('conc-nuova@example.test', 'baker', '$H4');" >/dev/null
"${P[@]}" -c "$(as "$U3") begin; select public.team_invite_accept('$H4') ->> 'outcome'; select pg_sleep(2); commit;" > "$tmp/a" &
sleep 0.4
"${P[@]}" -c "$(as "$U3") select public.team_invite_accept('$H4') ->> 'outcome';" > "$tmp/b"
wait
grep -qx 'accepted' "$tmp/a" || fail "T3 la prima accettazione doveva riuscire: $(cat "$tmp/a")"
grep -qx 'already_accepted' "$tmp/b" || fail "T3 la seconda doveva trovare l'invito già usato: $(cat "$tmp/b")"
n=$("${P[@]}" -c "select count(*) from org_members where user_id = '$U3';")
[[ "$n" == "1" ]] || fail "T3 attesa 1 appartenenza, trovate $n"
echo "  T3 OK: invito accettato in contemporanea → una sola appartenenza"

# ── T4: due titolari si declassano a vicenda ─────────────────────────────────
"${P[@]}" -c "$(as "$U1") select public.team_member_set_role('$U2', 'owner');" >/dev/null
"${P[@]}" -c "$(as "$U1") begin; select public.team_member_set_role('$U2', 'baker'); select 'fatto'; select pg_sleep(2); commit;" > "$tmp/a" &
sleep 0.4
set +e
"${P[@]}" -c "$(as "$U2") select public.team_member_set_role('$U1', 'baker'); select 'fatto';" > "$tmp/b" 2> "$tmp/b.err"
set -e
wait
grep -q 'fatto' "$tmp/a" || fail "T4 il primo titolare doveva riuscire: $(cat "$tmp/a")"
grep -q 'fatto' "$tmp/b" && fail "T4 anche il secondo è riuscito: nessun titolare"
grep -q 'Solo il titolare' "$tmp/b.err" || fail "T4 il secondo doveva essere respinto perché non più titolare: $(cat "$tmp/b.err")"
n=$("${P[@]}" -c "select count(*) from org_members where organization_id = '$ORG' and role = 'owner';")
[[ "$n" == "1" ]] || fail "T4 atteso 1 titolare, trovati $n"
echo "  T4 OK: due titolari che si declassano a vicenda → ne resta uno"

rm -rf "$tmp"
cleanup
