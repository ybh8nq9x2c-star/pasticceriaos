#!/usr/bin/env bash
# =============================================================================
# scripts/db/upgrade-check.sh — prova di UPGRADE (Chiusura P0, verifica 2):
#   1. DB usa-e-getta supabase/postgres (come local.sh) + bootstrap di test;
#   2. catena della BASE STORICA (001→057, estratta con git, *_down esclusi);
#   3. dati rappresentativi nello schema della base (upgrade-baseline.sql);
#   4. migration successive alla 057, in ordine CHAIN (058→ultima);
#   5. post-check sui dati (upgrade-postcheck.sql) e SUITE SQL completa.
# Mai contro un DB reale: il container è locale ed effimero.
#   bash scripts/db/upgrade-check.sh [REF_BASE=b74f31c]
# La base predefinita è lo SHA fisso dell'ultimo `main` PRIMA della remediation
# (b74f31c, schema fermo alla 057): dopo il merge del 29/11 `main` contiene già
# 058→084 e non è più una base storica (prima il default era `main` e lo script
# falliva al caricamento dei dati).
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE="${1:-b74f31c}"
NAME=bakeryos-upgrade
IMAGE="${BAKERYOS_SQLTEST_IMAGE:-supabase/postgres:15.20.0.005}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"; docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

git -C "$ROOT" rev-parse --verify --quiet "$BASE^{commit}" >/dev/null || { echo "✗ base «$BASE» non trovata nel repo" >&2; exit 2; }
git -C "$ROOT" archive "$BASE" supabase/migrations_v2 | tar -x -C "$WORK"
if ls "$WORK/supabase/migrations_v2" | grep -qE '^058_'; then
  echo "✗ la base «$BASE» contiene già la 058: non è una base storica (usa b74f31c o un commit precedente alla remediation)" >&2
  exit 2
fi
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=postgres -v "$ROOT:/repo:ro" -v "$WORK:/base:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 2; done
sleep 3
URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres
ADMIN=postgresql://supabase_admin:postgres@127.0.0.1:5432/postgres
P() { docker exec "$NAME" psql "$URL" -v ON_ERROR_STOP=1 -X -q "$@"; }

for b in "$ROOT"/supabase/tests/bootstrap/*.sql; do
  docker exec "$NAME" psql "$ADMIN" -v ON_ERROR_STOP=1 -X -q -f "/repo/supabase/tests/bootstrap/$(basename "$b")"
done

echo "── base $BASE: migration 001→057"
n=0
for f in $(ls "$WORK/supabase/migrations_v2" | grep -E '^[0-9].*\.sql$' | grep -v '_down\.sql$' | sort); do
  P -f "/base/supabase/migrations_v2/$f" >/dev/null 2>&1 || { echo "✗ base: $f" >&2; P -f "/base/supabase/migrations_v2/$f" >/dev/null; exit 1; }
  n=$((n + 1))
done
echo "✓ base applicata: $n migration"
BASE_LIST="$(ls "$WORK/supabase/migrations_v2" | grep -E '^[0-9].*\.sql$')"

echo "── dati rappresentativi nello schema di $BASE"
P -f /repo/scripts/db/upgrade-baseline.sql >/dev/null
echo "✓ baseline caricata"

echo "── upgrade: migration del branch dopo la base"
m=0
while read -r f; do
  [[ -z "$f" || "$f" == !* ]] && continue
  grep -qxF "$f" <<<"$BASE_LIST" && continue
  out="$(P -f "/repo/supabase/migrations_v2/$f" 2>&1)" || { echo "$out" >&2; echo "✗ upgrade: $f" >&2; exit 1; }
  grep -i "warning" <<<"$out" | sed "s/^/   [$f] /" || true
  m=$((m + 1))
done < <(sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$ROOT/supabase/migrations_v2/CHAIN")
echo "✓ upgrade applicato: $m migration"

P -f /repo/scripts/db/upgrade-postcheck.sql | grep -q 'UPGRADE POSTCHECK OK' && echo "✓ post-check sui dati di base"

echo "── SUITE SQL sul DB aggiornato"
docker exec -e DATABASE_URL="$URL" -e CHAIN_TEST_BOOTSTRAP=1 -e BOOTSTRAP_DATABASE_URL="$ADMIN" "$NAME" bash /repo/scripts/db/chain.sh test
