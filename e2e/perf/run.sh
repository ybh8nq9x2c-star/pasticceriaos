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
#   e2e/perf/run.sh nav base|work <etichetta> <ritardo-ms> <rtt-client-ms> desktop|mobile   # nav.spec.ts
#
# PERF_STACK=nav sposta TUTTO su un secondo stack dedicato (sessione «navigazione rapida»):
# project_id bakeryos-nav, porte 583xx, proxy :58399, app :3401/:3402, ~/.bakeryos-nav,
# .env.nav*.local. PERF_STACK=rel è lo stack dei collaudi di rilascio (porte 563xx, proxy :56399,
# app :3601/:3602, ~/.bakeryos-rel). Senza PERF_STACK i valori restano quelli dello stack perf.
# PERF_STACK=fluida è lo stack della suite finale del turno fluido (porte 503xx, app :3901/:3902/:3909, ~/.bakeryos-fluida).
# PERF_STACK=banco è lo stack dei pezzi liberi al Banco (porte 513xx, app :3701/:3702/:3709, ~/.bakeryos-banco).
#   e2e/perf/run.sh delay <ms>                 # ritardo del proxy di misura di questo stack
#   e2e/perf/run.sh home                       # cartella di lavoro di questo stack (log, misure)
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
for d in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin; do [[ -x "$d/node" ]] && PATH="$d:$PATH" && break; done
export PATH
case "${PERF_STACK:-perf}" in
  perf) P=57; A=33; NAME=perf ;;
  nav)  P=58; A=34; NAME=nav ;;
  rel)  P=56; A=36; NAME=rel ;;
  banco) P=51; A=37; NAME=banco ;;
  fluida) P=50; A=39; NAME=fluida ;;
  *) echo "PERF_STACK sconosciuto: ${PERF_STACK}" >&2; exit 2 ;;
esac
export E2E_PROJECT_ID=bakeryos-$NAME E2E_API_PORT=${P}321 E2E_DB_PORT=${P}322 E2E_SHADOW_PORT=${P}320 E2E_SMTP_PORT=${P}324
SEED_ENV="$ROOT/.env.$NAME.local"
PERF_HOME="${BAKERYOS_PERF_HOME:-$HOME/.bakeryos-$NAME}"
PROXY_PORT=${P}399
BASE_PORT=${A}01 WORK_PORT=${A}02 SEED_PORT=${A}09

derive() {
  local kind="$1" port="$2"
  local out="$ROOT/.env.$NAME.$kind.local"
  umask 077
  sed -e "s#^NEXT_PUBLIC_SUPABASE_URL=.*#NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:$PROXY_PORT#" \
      -e "s#^NEXT_PUBLIC_APP_URL=.*#NEXT_PUBLIC_APP_URL=http://localhost:$port#" \
      -e "s#^BAKERYOS_E2E_BASE_URL=.*#BAKERYOS_E2E_BASE_URL=http://localhost:$port#" "$SEED_ENV" >"$out"
  echo "$out"
}

case "${1:-}" in
  local) shift; BAKERYOS_E2E_HOME="$PERF_HOME" E2E_PORT=$SEED_PORT E2E_ENV_FILE="$SEED_ENV" exec bash "$ROOT/scripts/e2e/local.sh" "$@" ;;
  derive) derive base $BASE_PORT; derive work $WORK_PORT ;;
  delay) curl -sf -X POST "http://127.0.0.1:$PROXY_PORT/__perf/delay?ms=${2:?ms}" >/dev/null ;;
  home) echo "$PERF_HOME" ;;
  proxy) mkdir -p "$PERF_HOME"; exec node "$ROOT/e2e/perf/proxy.mjs" --listen $PROXY_PORT --target http://127.0.0.1:$E2E_API_PORT --log "$PERF_HOME/requests.jsonl" --delay-ms "${2:-0}" ;;
  app)
    kind="${2:?base|work}"; port=$WORK_PORT; [[ "$kind" == base ]] && port=$BASE_PORT
    BAKERYOS_E2E_HOME="$PERF_HOME/$kind" E2E_PORT=$port E2E_ENV_FILE="$ROOT/.env.$NAME.$kind.local" exec bash "$ROOT/scripts/e2e/local.sh" app ;;
  test)
    kind="${2:?base|work}"; shift 2; port=$WORK_PORT; [[ "$kind" == base ]] && port=$BASE_PORT
    BAKERYOS_E2E_HOME="$PERF_HOME/$kind" E2E_PORT=$port E2E_ENV_FILE="$ROOT/.env.$NAME.$kind.local" exec bash "$ROOT/scripts/e2e/local.sh" test "$@" ;;
  flows)
    # e2e/perf/run.sh flows base|work <etichetta> <delay-ms> [args playwright]
    kind="${2:?base|work}" label="${3:?etichetta}" delay="${4:-0}"; shift 4 || shift $#
    port=$WORK_PORT; [[ "$kind" == base ]] && port=$BASE_PORT
    set -a; source "$ROOT/.env.$NAME.$kind.local"; set +a
    mkdir -p "$PERF_HOME/flows"
    cd "$ROOT/e2e" && exec env -i PATH="$PATH" HOME="$HOME" NODE_PATH=./node_modules \
      BAKERYOS_E2E_BASE_URL="http://localhost:$port" E2E_BAKERY_EMAIL="$E2E_BAKERY_EMAIL" E2E_BAKERY_PASSWORD="$E2E_BAKERY_PASSWORD" \
      PERF_LABEL="$label" PERF_DELAY_MS="$delay" PERF_RUNS="${PERF_RUNS:-10}" PERF_OUT="$PERF_HOME/flows" PERF_SEARCH="${PERF_SEARCH:-}" PERF_RECEIPT="${PERF_RECEIPT:-}" PERF_ORG="${PERF_ORG:-}" \
      npx playwright test --config=./perf/playwright.config.ts "$@" ;;
  nav)
    # e2e/perf/run.sh nav base|work <etichetta> <ritardo-server-ms> <rtt-client-ms> desktop|mobile [args playwright]
    kind="${2:?base|work}" label="${3:?etichetta}" delay="${4:-0}" rtt="${5:-0}" device="${6:-desktop}"; shift 6 || shift $#
    port=$WORK_PORT; [[ "$kind" == base ]] && port=$BASE_PORT
    set -a; source "$ROOT/.env.$NAME.$kind.local"; set +a
    mkdir -p "$PERF_HOME/nav"
    cd "$ROOT/e2e" && exec env -i PATH="$PATH" HOME="$HOME" NODE_PATH=./node_modules \
      BAKERYOS_E2E_BASE_URL="http://localhost:$port" E2E_BAKERY_EMAIL="$E2E_BAKERY_EMAIL" E2E_BAKERY_PASSWORD="$E2E_BAKERY_PASSWORD" \
      E2E_SUPPLIER_EMAIL="${E2E_SUPPLIER_EMAIL:-}" E2E_SUPPLIER_PASSWORD="${E2E_SUPPLIER_PASSWORD:-}" PERF_DDT_LINES="${PERF_DDT_LINES:-}" \
      PERF_LABEL="$label" PERF_DELAY_MS="$delay" PERF_CLIENT_RTT_MS="$rtt" PERF_DEVICE="$device" PERF_PROXY="http://127.0.0.1:$PROXY_PORT" \
      PERF_RUNS="${PERF_RUNS:-12}" PERF_ONLY="${PERF_ONLY:-}" PERF_PAUSE_MS="${PERF_PAUSE_MS:-1000}" PERF_OUT="$PERF_HOME/nav" PERF_SEARCH="${PERF_SEARCH:-}" PERF_DEBUG_MUT="${PERF_DEBUG_MUT:-}" PERF_DB_CONTAINER="supabase_db_$E2E_PROJECT_ID" \
      npx playwright test --config=./perf/nav.config.ts --project="$device" "$@" ;;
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
