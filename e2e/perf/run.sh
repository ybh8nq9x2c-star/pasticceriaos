#!/usr/bin/env bash
# =============================================================================
# e2e/perf/run.sh — unico ingresso della sessione prestazioni allo stack LOCALE
# dedicato (project_id bakeryos-perf, porte 573xx). Fissa SEMPRE le variabili:
# una chiamata a scripts/e2e/local.sh senza di esse azzererebbe lo stack
# predefinito (bakeryos-e2e) di un'altra sessione.
#
#   e2e/perf/run.sh local <args local.sh>      # stack/seed/test… sullo stack perf
#   e2e/perf/run.sh derive                     # env delle due app via proxy (dopo ogni seed)
#   e2e/perf/run.sh proxy [delay-ms]           # avvia il proxy di misura su :57399
#   e2e/perf/run.sh app base|work              # build+start: base :3301 (ce72e58), work :3302
#   e2e/perf/run.sh itest [args vitest]        # collaudi repository→DB (vitest.perf-db.config.ts)
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
for d in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin; do [[ -x "$d/node" ]] && PATH="$d:$PATH" && break; done
export PATH
export E2E_PROJECT_ID=bakeryos-perf E2E_API_PORT=57321 E2E_DB_PORT=57322 E2E_SHADOW_PORT=57320 E2E_SMTP_PORT=57324
SEED_ENV="$ROOT/.env.perf.local"
PERF_HOME="${BAKERYOS_PERF_HOME:-$HOME/.bakeryos-perf}"
PROXY_PORT=57399

derive() {
  local kind="$1" port="$2"
  local out="$ROOT/.env.perf.$kind.local"
  umask 077
  sed -e "s#^NEXT_PUBLIC_SUPABASE_URL=.*#NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:$PROXY_PORT#" \
      -e "s#^NEXT_PUBLIC_APP_URL=.*#NEXT_PUBLIC_APP_URL=http://localhost:$port#" \
      -e "s#^BAKERYOS_E2E_BASE_URL=.*#BAKERYOS_E2E_BASE_URL=http://localhost:$port#" "$SEED_ENV" >"$out"
  echo "$out"
}

case "${1:-}" in
  local) shift; BAKERYOS_E2E_HOME="$PERF_HOME" E2E_PORT=3309 E2E_ENV_FILE="$SEED_ENV" exec bash "$ROOT/scripts/e2e/local.sh" "$@" ;;
  derive) derive base 3301; derive work 3302 ;;
  proxy) mkdir -p "$PERF_HOME"; exec node "$ROOT/e2e/perf/proxy.mjs" --listen $PROXY_PORT --target http://127.0.0.1:57321 --log "$PERF_HOME/requests.jsonl" --delay-ms "${2:-0}" ;;
  app)
    kind="${2:?base|work}"; port=3302; [[ "$kind" == base ]] && port=3301
    BAKERYOS_E2E_HOME="$PERF_HOME/$kind" E2E_PORT=$port E2E_ENV_FILE="$ROOT/.env.perf.$kind.local" exec bash "$ROOT/scripts/e2e/local.sh" app ;;
  test)
    kind="${2:?base|work}"; shift 2; port=3302; [[ "$kind" == base ]] && port=3301
    BAKERYOS_E2E_HOME="$PERF_HOME/$kind" E2E_PORT=$port E2E_ENV_FILE="$ROOT/.env.perf.$kind.local" exec bash "$ROOT/scripts/e2e/local.sh" test "$@" ;;
  flows)
    # e2e/perf/run.sh flows base|work <etichetta> <delay-ms> [args playwright]
    kind="${2:?base|work}" label="${3:?etichetta}" delay="${4:-0}"; shift 4 || shift $#
    port=3302; [[ "$kind" == base ]] && port=3301
    set -a; source "$ROOT/.env.perf.$kind.local"; set +a
    mkdir -p "$PERF_HOME/flows"
    cd "$ROOT/e2e" && exec env -i PATH="$PATH" HOME="$HOME" NODE_PATH=./node_modules \
      BAKERYOS_E2E_BASE_URL="http://localhost:$port" E2E_BAKERY_EMAIL="$E2E_BAKERY_EMAIL" E2E_BAKERY_PASSWORD="$E2E_BAKERY_PASSWORD" \
      PERF_LABEL="$label" PERF_DELAY_MS="$delay" PERF_RUNS="${PERF_RUNS:-10}" PERF_OUT="$PERF_HOME/flows" PERF_SEARCH="${PERF_SEARCH:-}" PERF_RECEIPT="${PERF_RECEIPT:-}" PERF_ORG="${PERF_ORG:-}" \
      npx playwright test --config=./perf/playwright.config.ts "$@" ;;
  itest)
    # Solo le variabili dello stack perf (mai .env.local) e il container del suo DB.
    shift
    vars=(PATH="$PATH" HOME="$HOME" NODE_ENV=test BAKERYOS_PERF_DB_CONTAINER=supabase_db_$E2E_PROJECT_ID)
    while IFS= read -r line; do
      [[ "$line" =~ ^[A-Z_][A-Z0-9_]*= ]] || continue
      case "$line" in E2E_*|BAKERYOS_E2E_*) continue ;; esac
      vars+=("${line//\"/}")
    done <"$SEED_ENV"
    cd "$ROOT" && exec env -i "${vars[@]}" node node_modules/vitest/vitest.mjs run --config vitest.perf-db.config.ts "$@" ;;
  *) sed -n 2,15p "$0"; exit 2 ;;
esac
