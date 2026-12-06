#!/usr/bin/env bash
# Hook E2E_APP_PREBUILD per scripts/e2e/local.sh: modifica la COPIA ($1) dell'app.
#   B1_REPRO=instrument           log di debug (rende B1/B2 deterministici senza la correzione)
#   B1_REPRO=unfixed              ripristina il codice React difettoso (prima dell'ADR 010)
#   B1_REPRO=instrument+unfixed   entrambi: il banco che riproduce B1/B2
# Senza B1_REPRO la copia ha la correzione ADR 010 (applicata da postinstall nel repo).
#   F0_REPRO=unfixed              ripristina il reducer originale del server patch di Next (prima dell'ADR 018):
#                                 la prova «rossa» del fermo F0 (spec 60-f0-… e 997-…, e2e/perf/stall.sh)
set -euo pipefail
APP="$1"; HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
case "${B1_REPRO:-}" in
  *unfixed*) node "$HERE/../../patches/react-render-phase-ping.mjs" --revert "$APP" ;;
esac
case "${B1_REPRO:-}" in
  *instrument*) python3 "$HERE/instrument.py" "$APP/node_modules" ;;
esac
case "${F0_REPRO:-}" in
  unfixed) node "$HERE/../../patches/next-stale-server-patch.mjs" --revert "$APP" ;;
esac
