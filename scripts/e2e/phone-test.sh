#!/usr/bin/env bash
# =============================================================================
# scripts/e2e/phone-test.sh — ambiente per la prova manuale del microfono dal telefono (solo stack LOCALE).
#
#   E2E_PROJECT_ID=<stack> E2E_PORT=<porta app> bash scripts/e2e/phone-test.sh
#
# 1. crea (o aggiorna) un accesso sintetico dedicato, titolare di una pasticceria di prova con tre ingredienti;
#    la password è generata qui e scritta SOLO in prova-telefono.secrets (ignorato da git), mai a schermo;
# 2. avvia l'ascolto simulato (scripts/e2e/fake-listen.mjs) e l'inoltro HTTPS sulla rete locale
#    (scripts/e2e/phone-https.mjs). Resta in primo piano: Ctrl-C ferma entrambi.
# Passi della prova: docs/agent-web-operations.md §4.
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT_ID="${E2E_PROJECT_ID:-bakeryos-e2e}"
DB="supabase_db_$PROJECT_ID"
PORT="${E2E_PORT:-3000}"
HTTPS_PORT="${E2E_PHONE_PORT:-3543}"
OUT="$ROOT/prova-telefono.secrets"
EMAIL="prova.telefono@example.test"
for d in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin; do [[ -x "$d/node" ]] && PATH="$d:$PATH" && break; done

docker inspect "$DB" >/dev/null 2>&1 || { echo "✗ stack locale $PROJECT_ID non acceso" >&2; exit 1; }
curl -sf -o /dev/null "http://localhost:$PORT/login" || { echo "✗ app locale non raggiungibile su :$PORT" >&2; exit 1; }

PW="$(openssl rand -hex 6)"
docker exec -i "$DB" psql -U postgres -q -v ON_ERROR_STOP=1 -v email="$EMAIL" -v pw="$PW" >/dev/null <<'SQL'
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', :'email', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
where not exists (select 1 from auth.users where email = :'email');
update auth.users set encrypted_password = extensions.crypt(:'pw', extensions.gen_salt('bf')), updated_at = now() where email = :'email';
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true), 'email', now(), now(), now()
from auth.users u where u.email = :'email' and not exists (select 1 from auth.identities i where i.user_id = u.id);

insert into public.organizations (name, slug, city, account_type)
select 'Pasticceria Prova Telefono', 'prova-telefono', 'Torino', 'customer'
where not exists (select 1 from public.organizations where slug = 'prova-telefono');
insert into public.org_members (organization_id, user_id, role)
select o.id, u.id, 'owner' from public.organizations o, auth.users u
where o.slug = 'prova-telefono' and u.email = :'email' and not exists (select 1 from public.org_members m where m.user_id = u.id);
insert into public.suppliers (organization_id, name, email)
select o.id, 'Molino Prova', 'molino.prova@example.test' from public.organizations o
where o.slug = 'prova-telefono' and not exists (select 1 from public.suppliers s where s.organization_id = o.id);
with fresh as (
  insert into public.ingredient_products (organization_id, supplier_id, name, unit, unit_price)
  select o.id, s.id, v.name, 'kg', v.price from public.organizations o join public.suppliers s on s.organization_id = o.id,
    (values ('Burro', 8.5), ('Zucchero', 1.2), ('Farina', 0.9)) as v(name, price)
  where o.slug = 'prova-telefono' and not exists (select 1 from public.ingredient_products p where p.organization_id = o.id)
  returning id, organization_id, name)
insert into public.inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by)
select f.organization_id, f.id, 'initial_stock', case f.name when 'Burro' then 12 when 'Zucchero' then 20 else 50 end, 'kg', 'prova dal telefono',
  (select id from auth.users where email = :'email') from fresh f;
SQL
umask 077
printf 'Prova dal telefono — accesso sintetico, valido solo sullo stack locale %s\nEmail: %s\nPassword: %s\n' "$PROJECT_ID" "$EMAIL" "$PW" >"$OUT"
echo "✓ accesso di prova pronto: email e password in $(basename "$OUT") (non nel repo)"

node "$ROOT/scripts/e2e/fake-listen.mjs" &
LISTEN=$!
trap 'kill $LISTEN 2>/dev/null || true' EXIT
node "$ROOT/scripts/e2e/phone-https.mjs" "$PORT" "$HTTPS_PORT"
