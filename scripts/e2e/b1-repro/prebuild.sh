#!/usr/bin/env bash
# Hook E2E_APP_PREBUILD per scripts/e2e/local.sh: applica alla COPIA ($1) le
# modifiche scelte con B1_REPRO=instrument|backport|instrument+backport.
set -euo pipefail
APP="$1"; HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
case "${B1_REPRO:-}" in
  *instrument*) python3 "$HERE/instrument.py" "$APP/node_modules" ;;
esac
case "${B1_REPRO:-}" in
  *backport*) python3 "$HERE/backport.py" "$APP/node_modules" ;;
esac
