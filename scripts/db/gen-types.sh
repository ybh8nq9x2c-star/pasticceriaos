#!/usr/bin/env bash
# =============================================================================
# scripts/db/gen-types.sh — rigenera lib/database.generated.ts dal database.
#
# Il file è l'USCITA DEL GENERATORE (`supabase gen types`), mai ritoccata a mano.
# Si genera da un database LOCALE su cui è applicata la catena
# `supabase/migrations_v2/CHAIN` (stack di prova: `bash scripts/e2e/local.sh stack`).
# Rifiuta un database che non sia su 127.0.0.1 / localhost: i tipi non si
# generano dalla produzione.
#
#   bash scripts/db/gen-types.sh                 # stack di prova (porta 54322)
#   bash scripts/db/gen-types.sh <url-postgres>  # un altro database locale
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."

DB_URL="${1:-${TYPES_DB_URL:-postgresql://postgres:postgres@127.0.0.1:${E2E_DB_PORT:-54322}/postgres}}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "gen-types: accetto solo un database locale (127.0.0.1 o localhost)." >&2; exit 1 ;;
esac

OUT="lib/database.generated.ts"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

npx supabase gen types typescript --db-url "$DB_URL" --schema public > "$TMP"
if ! grep -q 'export type Database' "$TMP"; then
  echo "gen-types: il generatore non ha prodotto i tipi." >&2
  exit 1
fi

LAST="$(grep -v '^[[:space:]]*#' supabase/migrations_v2/CHAIN | grep -v '^[[:space:]]*$' | grep -v '^!' | tail -1)"
{
  echo '// ============================================================================='
  echo '// lib/database.generated.ts — USCITA DEL GENERATORE: non modificare a mano.'
  echo '// Comando: bash scripts/db/gen-types.sh (supabase gen types, schema public,'
  echo '// database locale con la catena supabase/migrations_v2/CHAIN).'
  echo "// Ultima migration della catena al momento della generazione: ${LAST}"
  echo '// ============================================================================='
  cat "$TMP"
} > "$OUT"
echo "gen-types: scritto $OUT ($(wc -l < "$OUT" | tr -d ' ') righe, catena fino a ${LAST})."
