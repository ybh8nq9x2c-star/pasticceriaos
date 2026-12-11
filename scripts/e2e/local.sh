#!/usr/bin/env bash
# =============================================================================
# scripts/e2e/local.sh — checkpoint e2e su uno stack Supabase LOCALE (Docker).
# Nessun dato esce dalla macchina: niente progetto cloud, niente Railway, niente
# email reali. `.env.local` (che può puntare al cloud) non viene MAI letto.
#
#   scripts/e2e/local.sh all     # da zero: stack nuovo → catena → seed → app → suite
#   scripts/e2e/local.sh stack   # stack Supabase nuovo (volumi azzerati) + catena 001→071
#   scripts/e2e/local.sh seed    # utenti/organizzazioni/collegamento/catalogo sintetici
#   scripts/e2e/local.sh app     # copia pulita dell'app, next build + next start :3000
#   scripts/e2e/local.sh test [args playwright]   # suite (o un file) contro l'app locale
#   scripts/e2e/local.sh measure before|after     # tempi e passaggi dei tre percorsi della home (non è la suite)
#   scripts/e2e/local.sh design before|after      # schermate e controlli del redesign (non è la suite)
#   scripts/e2e/local.sh whatsapp [args vitest]   # canale WhatsApp: motore reale sullo stack (serve stack+seed)
#   scripts/e2e/local.sh status  # cosa gira
#   scripts/e2e/local.sh down    # ferma app e stack (volumi eliminati)
#
# Requisiti: Docker, Supabase CLI (`brew install supabase/tap/supabase`), Node 22
# (node@22 di Homebrew o nvm), rsync, curl. Variabili opzionali:
#   BAKERYOS_E2E_HOME  cartella di lavoro FUORI dal repo (default ~/.bakeryos-e2e)
#   E2E_PORT           porta dell'app (default 3000)
# Per un SECONDO stack isolato sulla stessa macchina (banco di prova Telegram,
# scripts/telegram/bench.sh): E2E_PROJECT_ID, E2E_API_PORT, E2E_DB_PORT,
# E2E_SHADOW_PORT, E2E_SMTP_PORT, E2E_ENV_FILE. I default sono quelli della suite.
#
# Isolamento:
#   - lo stack vive in $BAKERYOS_E2E_HOME/stack (project_id bakeryos-e2e, Postgres 15);
#   - l'app gira da una COPIA in $BAKERYOS_E2E_HOME/app senza alcun file .env*:
#     Next.js caricherebbe .env.local dalla cartella del progetto, e con lui chiavi
#     cloud, chiavi AI o il webhook di invio ordini. Le variabili arrivano SOLO da
#     .env.e2e.local (generato qui, ignorato da git, valori tutti locali/sintetici);
#   - ogni comando rifiuta di partire se Supabase o l'app non sono su localhost.
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="${BAKERYOS_E2E_HOME:-$HOME/.bakeryos-e2e}"
STACK="$WORK/stack"
APP="$WORK/app"
PORT="${E2E_PORT:-3000}"
ENV_FILE="${E2E_ENV_FILE:-$ROOT/.env.e2e.local}"
PROJECT_ID="${E2E_PROJECT_ID:-bakeryos-e2e}"
API_PORT="${E2E_API_PORT:-54321}"
DB_PORT="${E2E_DB_PORT:-54322}"
SHADOW_PORT="${E2E_SHADOW_PORT:-54320}"
SMTP_PORT="${E2E_SMTP_PORT:-54324}"
DB_CONTAINER="supabase_db_$PROJECT_ID"
NETWORK="supabase_network_$PROJECT_ID"
EXCLUDED="studio,edge-runtime,logflare,vector,realtime,imgproxy,supavisor,postgres-meta"
# Il registry predefinito della CLI (public.ecr.aws) qui si blocca sui pull; Docker
# Hub ospita le stesse immagini. Sovrascrivibile.
export SUPABASE_INTERNAL_IMAGE_REGISTRY="${SUPABASE_INTERNAL_IMAGE_REGISTRY:-docker.io}"

# Node 22 (W7): node@22 di Homebrew se presente, altrimenti quello nel PATH.
for d in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin; do
  [[ -x "$d/node" ]] && PATH="$d:$PATH" && break
done
export PATH

log() { printf '\033[1m── %s\033[0m\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

is_local_url() { [[ "$1" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?(/.*)?$ ]]; }

need() { command -v "$1" >/dev/null 2>&1 || die "manca '$1' nel PATH${2:+ ($2)}"; }

preflight() {
  need docker; need supabase "brew install supabase/tap/supabase"; need node; need rsync; need curl
  docker info >/dev/null 2>&1 || die "Docker non risponde"
  [[ "$(node -p 'process.versions.node.split(".")[0]')" == "22" ]] || die "serve Node 22 (trovato $(node -v)): brew install node@22"
  case "$WORK" in "$ROOT"|"$ROOT"/*) die "BAKERYOS_E2E_HOME deve stare FUORI dal repo" ;; esac
}

# ── 1. stack Supabase locale ────────────────────────────────────────────────
write_stack_config() {
  mkdir -p "$STACK/supabase"
  # Config minima: auth, PostgREST, storage, mailpit (cattura le email di GoTrue).
  # Migration e seed della CLI spenti: la catena è quella di migrations_v2/CHAIN.
  cat >"$STACK/supabase/config.jsonc" <<EOF
{
  "project_id": "$PROJECT_ID",
  "api": { "enabled": true, "port": $API_PORT, "schemas": ["public", "graphql_public"], "extra_search_path": ["public", "extensions"], "max_rows": 1000 },
  "db": { "port": $DB_PORT, "shadow_port": $SHADOW_PORT, "major_version": 15, "migrations": { "enabled": false }, "seed": { "enabled": false } },
  "realtime": { "enabled": false },
  "studio": { "enabled": false },
  "local_smtp": { "enabled": true, "port": $SMTP_PORT },
  "storage": { "enabled": true, "file_size_limit": "50MiB" },
  "auth": {
    "enabled": true,
    "site_url": "http://localhost:$PORT",
    "additional_redirect_urls": ["http://localhost:$PORT/auth/callback", "http://127.0.0.1:$PORT/auth/callback"],
    "jwt_expiry": 3600,
    "enable_signup": true,
    "minimum_password_length": 6,
    "rate_limit": { "email_sent": 100, "token_refresh": 1000, "sign_in_sign_ups": 1000, "token_verifications": 1000 },
    "email": { "enabled": true, "enable_confirmations": false, "max_frequency": "1s" }
  },
  "edge_runtime": { "enabled": false },
  "analytics": { "enabled": false }
}
EOF
}

# La CLI scrive supabase/.temp nella cartella corrente: si lancia sempre dallo stack.
sb() { (cd "$STACK" && supabase "$@" --workdir "$STACK"); }
stack_env() { sb status -o env 2>/dev/null; }
stack_var() { stack_env | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p"; }

cmd_stack() {
  preflight
  write_stack_config
  log "stack Supabase: reset completo (volumi eliminati) e avvio"
  sb stop --no-backup >/dev/null 2>&1 || true
  sb start -x "$EXCLUDED"
  local api; api="$(stack_var API_URL)"
  is_local_url "$api" || die "API_URL dello stack non locale: '$api'"

  log "catena migrations_v2 (CHAIN) sul DB dello stack, senza bootstrap di test"
  local image; image="$(docker inspect -f '{{.Config.Image}}' "$DB_CONTAINER")"
  docker run --rm --network "$NETWORK" -v "$ROOT:/repo:ro" \
    -e DATABASE_URL="postgresql://postgres:postgres@$DB_CONTAINER:5432/postgres" \
    -e CHAIN_TEST_BOOTSTRAP=0 \
    --entrypoint bash "$image" /repo/scripts/db/chain.sh apply

  # B5 (071): i job pg_cron non contengono URL; il target sta in
  # scheduled_job_targets (default = produzione). Su questo stack: url NULL,
  # cioè nessuna chiamata in uscita, senza toccare la pianificazione.
  docker exec "$DB_CONTAINER" psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c \
    "update public.scheduled_job_targets set url = null, updated_at = now() where url is not null;" >/dev/null
  if docker exec "$DB_CONTAINER" psql -U postgres -d postgres -X -Atc \
    "select (select count(*) from cron.job where command ilike '%http%') + (select count(*) from public.scheduled_job_targets where url is not null)" \
    | grep -qv '^0$'; then
    die "un job pg_cron punta ancora a un URL esterno: rifiuto di proseguire"
  fi
  echo "✓ pg_cron: job schedulati, nessun target esterno (scheduled_job_targets.url = null)"

  # PostgREST legge lo schema all'avvio: ricarica dopo la catena.
  docker exec "$DB_CONTAINER" psql -U postgres -d postgres -X -q -c "notify pgrst, 'reload schema';"

  log "bucket storage attesi dall'app"
  local service; service="$(stack_var SERVICE_ROLE_KEY)"
  local bucket="commercial-documents" code
  code="$(curl -s -o /dev/null -w '%{http_code}' "$api/storage/v1/bucket/$bucket" -H "apikey: $service" -H "Authorization: Bearer $service")"
  [[ "$code" == "200" ]] || die "bucket '$bucket' assente (031 avrebbe dovuto crearlo): HTTP $code"
  echo "✓ bucket $bucket presente"
}

# ── 2. env locale ───────────────────────────────────────────────────────────
rand() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('hex'))"; }

cmd_env() {
  local api anon service
  api="$(stack_var API_URL)"; anon="$(stack_var ANON_KEY)"; service="$(stack_var SERVICE_ROLE_KEY)"
  local jwt; jwt="$(stack_var JWT_SECRET)"
  [[ -n "$api" && -n "$anon" && -n "$service" && -n "$jwt" ]] || die "stack non avviato: esegui '$0 stack'"
  is_local_url "$api" || die "API_URL non locale: '$api'"
  # Password e segreti generati a ogni setup: sintetici, validi solo su questo stack.
  umask 077
  cat >"$ENV_FILE" <<EOF
# Generato da scripts/e2e/local.sh — SOLO stack Supabase locale. Ignorato da git.
# Rigenerato a ogni 'stack'/'env': non metterci nulla a mano.
NEXT_PUBLIC_SUPABASE_URL=$api
NEXT_PUBLIC_SUPABASE_ANON_KEY=$anon
SUPABASE_SERVICE_ROLE_KEY=$service
SUPABASE_STORAGE_BUCKET=commercial-documents
NEXT_PUBLIC_APP_URL=http://localhost:$PORT
SUPPLIER_TOKEN_SECRET=$(rand 32)
POS_WEBHOOK_MASTER_SECRET=$(rand 32)
BAKERYOS_E2E_BASE_URL=http://localhost:$PORT
E2E_BAKERY_EMAIL=pasticceria.e2e@example.test
E2E_BAKERY_PASSWORD=$(rand 16)
E2E_BAKERY_ORG_NAME="Pasticceria E2E Locale"
E2E_SUPPLIER_EMAIL=fornitore.e2e@example.test
E2E_SUPPLIER_PASSWORD=$(rand 16)
E2E_SUPPLIER_ORG_NAME="Forniture E2E Locale"
E2E_LAB_EMAIL=laboratorio.e2e@example.test
E2E_LAB_PASSWORD=$(rand 16)
E2E_BANCO_EMAIL=banco.e2e@example.test
E2E_BANCO_PASSWORD=$(rand 16)
E2E_VIEWER_EMAIL=magazzino.e2e@example.test
E2E_VIEWER_PASSWORD=$(rand 16)
E2E_OWNER2_EMAIL=titolare2.e2e@example.test
E2E_OWNER2_PASSWORD=$(rand 16)
E2E_WA_EMAIL=titolare.whatsapp.e2e@example.test
E2E_WA_PASSWORD=$(rand 16)
E2E_TG_EMAIL=titolare.telegram.e2e@example.test
E2E_TG_PASSWORD=$(rand 16)
E2E_TG_CHAT_ID=700000001
# Home del mattino (spec 87 e misure dei percorsi): pasticceria a sé, titolare + sola lettura.
E2E_HOME_EMAIL=titolare.home.e2e@example.test
E2E_HOME_PASSWORD=$(rand 16)
E2E_HOME_VIEWER_EMAIL=lettura.home.e2e@example.test
E2E_HOME_VIEWER_PASSWORD=$(rand 16)
# Persone e accessi (spec 88): titolare di una pasticceria a sé e una persona senza organizzazione.
E2E_TEAM_EMAIL=titolare.squadra.e2e@example.test
E2E_TEAM_PASSWORD=$(rand 16)
E2E_TEAM_NEW_EMAIL=nuova.collaboratrice.e2e@example.test
E2E_TEAM_NEW_PASSWORD=$(rand 16)
# Canale WhatsApp (ADR 014): segreti sintetici; Graph e OpenCode sono FINTI server
# locali avviati dai collaudi (porte 4791/4792). Nessuna chiamata esce dalla macchina.
SUPABASE_JWT_SECRET=$jwt
WHATSAPP_APP_SECRET=$(rand 32)
WHATSAPP_VERIFY_TOKEN=$(rand 16)
WHATSAPP_ACCESS_TOKEN=e2e-$(rand 16)
WHATSAPP_PHONE_NUMBER_ID=100000000000001
WHATSAPP_BUSINESS_ACCOUNT_ID=200000000000002
WHATSAPP_DISPLAY_NUMBER="+39 000 0000000"
WHATSAPP_GRAPH_URL=http://127.0.0.1:4791
OPENCODE_BASE_URL=http://127.0.0.1:4792/v1
OPENCODE_API_KEY=e2e-$(rand 16)
# Telegram come banco di prova dello stesso motore (modules/whatsapp/telegram.ts):
# token sintetico, API di Telegram FINTA su :4793. Nessuna chiamata esce dalla macchina.
# Dalla 095 l'app non legge più una chat né una pasticceria dall'ambiente: ogni mittente
# è risolto dal proprio collegamento. TELEGRAM_TEST_ORG_ID (aggiunto da 'seed') serve
# solo ai collaudi, che lo ricevono come E2E_TELEGRAM_ORG_ID.
TELEGRAM_TEST_ENGINE=1
TELEGRAM_BOT_TOKEN=700000001:e2e-$(rand 16)
TELEGRAM_WEBHOOK_SECRET=$(rand 24)
TELEGRAM_API_URL=http://127.0.0.1:4793
EOF
  echo "✓ $ENV_FILE scritto (valori locali)"
}

load_env() {
  [[ -f "$ENV_FILE" ]] || die "manca $ENV_FILE: esegui '$0 stack' e '$0 seed'"
  set -a; # shellcheck disable=SC1090
  source "$ENV_FILE"; set +a
  is_local_url "${NEXT_PUBLIC_SUPABASE_URL:-}" || die "NEXT_PUBLIC_SUPABASE_URL non locale: rifiuto di partire"
  is_local_url "${BAKERYOS_E2E_BASE_URL:-}" || die "BAKERYOS_E2E_BASE_URL non locale: rifiuto di partire"
  is_local_url "${NEXT_PUBLIC_APP_URL:-}" || die "NEXT_PUBLIC_APP_URL non locale: rifiuto di partire"
}

cmd_seed() {
  cmd_env
  load_env
  log "seed sintetico (utenti, organizzazioni, collegamento, catalogo)"
  local out; out="$(mktemp)"
  E2E_SEED_OUT="$out" node --experimental-strip-types --no-warnings "$ROOT/scripts/e2e/seed.ts"
  # La pasticceria Telegram del seed: il suo id serve solo ai collaudi (l'app non lo legge).
  local tg_org; tg_org="$(sed -n 's/^TELEGRAM_TEST_ORG_ID=//p' "$out")"; rm -f "$out"
  [[ "$tg_org" =~ ^[0-9a-f-]{36}$ ]] || die "il seed non ha restituito la pasticceria Telegram"
  echo "TELEGRAM_TEST_ORG_ID=$tg_org" >>"$ENV_FILE"
}

# ── 3. app ──────────────────────────────────────────────────────────────────
stop_app() {
  if [[ -f "$WORK/app.pid" ]]; then
    kill "$(cat "$WORK/app.pid")" 2>/dev/null || true
    rm -f "$WORK/app.pid"
  fi
  # next start può lasciare il processo figlio sulla porta
  # (next-server non ha il path nel comando: si riconosce dalla cwd nella copia)
  local p
  for p in $(lsof -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null || true); do
    if lsof -a -p "$p" -d cwd -Fn 2>/dev/null | grep -qxF "n$APP"; then kill "$p" 2>/dev/null || true; fi
  done
  sleep 1
}

cmd_app() {
  preflight
  load_env
  stop_app
  if lsof -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    die "la porta $PORT è occupata da un altro processo: liberala o usa E2E_PORT"
  fi
  log "copia pulita dell'app in $APP (nessun .env*)"
  mkdir -p "$APP"
  rsync -a --delete \
    --exclude '.git/' --exclude '.next/' --exclude 'e2e/' --exclude '.env*' \
    --exclude '*.tsbuildinfo' --exclude 'reports/' \
    "$ROOT/" "$APP/"
  if find "$APP" -maxdepth 1 -name '.env*' | grep -q .; then die "trovato un .env* nella copia: rifiuto"; fi
  # Solo per la riproduzione B1/B2 (scripts/e2e/b1-repro): modifica la COPIA prima della build.
  if [[ -n "${E2E_APP_PREBUILD:-}" ]]; then
    log "prebuild sulla copia: $E2E_APP_PREBUILD"
    bash "$E2E_APP_PREBUILD" "$APP"
  fi
  # Build sempre da zero: il checkpoint non deve dipendere da una cache di una build
  # precedente della copia (ADR 010: la cache webpack non vede i cambi in node_modules).
  rm -rf "$APP/.next"

  log "next build + next start :$PORT (solo variabili di $(basename "$ENV_FILE"))"
  # env -i: nessuna variabile della shell dell'utente arriva all'app.
  local vars=(PATH="$PATH" HOME="$HOME" NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT="$PORT")
  while IFS= read -r line; do
    [[ "$line" =~ ^[A-Z_][A-Z0-9_]*= ]] || continue
    case "$line" in E2E_*|BAKERYOS_E2E_*) continue ;; esac
    vars+=("${line//\"/}")
  done <"$ENV_FILE"
  (cd "$APP" && env -i "${vars[@]}" node node_modules/next/dist/bin/next build) >"$WORK/app-build.log" 2>&1 \
    || { tail -40 "$WORK/app-build.log"; die "next build fallito (log: $WORK/app-build.log)"; }
  # `exec`: il pid salvato è quello di next, e nessun subshell tiene aperto lo stdout.
  (cd "$APP" && exec nohup env -i "${vars[@]}" node node_modules/next/dist/bin/next start -p "$PORT" \
    >"$WORK/app.log" 2>&1 </dev/null) &
  echo $! >"$WORK/app.pid"
  for _ in $(seq 1 60); do
    curl -s -o /dev/null "http://localhost:$PORT/login" && break
    sleep 1
  done
  curl -sf -o /dev/null "http://localhost:$PORT/login" || { tail -40 "$WORK/app.log"; die "l'app non risponde su :$PORT"; }
  echo "✓ app su http://localhost:$PORT (log: $WORK/app.log)"
}

# ── 4. suite ────────────────────────────────────────────────────────────────
cmd_test() {
  load_env
  # Misure a blocchi alternati: un'altra build locale sullo stesso stack (es. la base su un'altra porta).
  if [[ -n "${E2E_TEST_BASE_URL:-}" ]]; then
    is_local_url "$E2E_TEST_BASE_URL" || die "E2E_TEST_BASE_URL non locale: rifiuto di partire"
    BAKERYOS_E2E_BASE_URL="$E2E_TEST_BASE_URL"
  fi
  curl -sf -o /dev/null "$BAKERYOS_E2E_BASE_URL/login" || die "app non raggiungibile su $BAKERYOS_E2E_BASE_URL: esegui '$0 app'"
  cd "$ROOT/e2e"
  [[ -d node_modules/@playwright/test ]] || npm ci
  npx playwright install chromium >/dev/null
  # Stato e finding del giro precedente: la suite è stateful (id ordini, URL piano).
  rm -rf artifacts/test-results artifacts/html-report artifacts/screenshots
  rm -f artifacts/state.json artifacts/*.jsonl artifacts/*.log
  rm -rf .auth
  log "playwright contro $BAKERYOS_E2E_BASE_URL"
  # Solo le variabili della suite. Le chiavi Supabase LOCALI (load_env rifiuta URL non locali) passano
  # solo con il prefisso E2E_: servono alla spec 93 per creare utenti sintetici e provare la RLS coi JWT veri.
  env -i PATH="$PATH" HOME="$HOME" NODE_PATH=./node_modules \
    BAKERYOS_E2E_BASE_URL="$BAKERYOS_E2E_BASE_URL" \
    E2E_BAKERY_EMAIL="$E2E_BAKERY_EMAIL" E2E_BAKERY_PASSWORD="$E2E_BAKERY_PASSWORD" \
    E2E_SUPPLIER_EMAIL="$E2E_SUPPLIER_EMAIL" E2E_SUPPLIER_PASSWORD="$E2E_SUPPLIER_PASSWORD" \
    E2E_SUPPLIER_ORG_NAME="$E2E_SUPPLIER_ORG_NAME" \
    E2E_LAB_EMAIL="$E2E_LAB_EMAIL" E2E_LAB_PASSWORD="$E2E_LAB_PASSWORD" \
    E2E_BANCO_EMAIL="$E2E_BANCO_EMAIL" E2E_BANCO_PASSWORD="$E2E_BANCO_PASSWORD" \
    E2E_VIEWER_EMAIL="$E2E_VIEWER_EMAIL" E2E_VIEWER_PASSWORD="$E2E_VIEWER_PASSWORD" \
    E2E_OWNER2_EMAIL="$E2E_OWNER2_EMAIL" E2E_OWNER2_PASSWORD="$E2E_OWNER2_PASSWORD" \
    E2E_WA_EMAIL="$E2E_WA_EMAIL" E2E_WA_PASSWORD="$E2E_WA_PASSWORD" \
    E2E_TG_EMAIL="$E2E_TG_EMAIL" E2E_TG_PASSWORD="$E2E_TG_PASSWORD" E2E_TG_CHAT_ID="$E2E_TG_CHAT_ID" \
    E2E_HOME_EMAIL="$E2E_HOME_EMAIL" E2E_HOME_PASSWORD="$E2E_HOME_PASSWORD" \
    E2E_HOME_VIEWER_EMAIL="$E2E_HOME_VIEWER_EMAIL" E2E_HOME_VIEWER_PASSWORD="$E2E_HOME_VIEWER_PASSWORD" \
    E2E_TEAM_EMAIL="${E2E_TEAM_EMAIL:-}" E2E_TEAM_PASSWORD="${E2E_TEAM_PASSWORD:-}" \
    E2E_TEAM_NEW_EMAIL="${E2E_TEAM_NEW_EMAIL:-}" E2E_TEAM_NEW_PASSWORD="${E2E_TEAM_NEW_PASSWORD:-}" \
    E2E_TELEGRAM_ORG_ID="${TELEGRAM_TEST_ORG_ID:-}" HOME_PATHS_MODE="${HOME_PATHS_MODE:-}" HOME_PATHS_OUT="${HOME_PATHS_OUT:-}" \
    DESIGN_SHOTS_MODE="${DESIGN_SHOTS_MODE:-}" DESIGN_SHOTS_OUT="${DESIGN_SHOTS_OUT:-}" DESIGN_ONLY="${DESIGN_ONLY:-}" DESIGN_MATRIX="${DESIGN_MATRIX:-}" DESIGN_CHECKS="${DESIGN_CHECKS:-}" \
    E2E_TELEGRAM_WEBHOOK_SECRET="$TELEGRAM_WEBHOOK_SECRET" E2E_TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" \
    E2E_TELEGRAM_CHANNEL="${TELEGRAM_CHANNEL:-}" E2E_TELEGRAM_BOT_USERNAME="${TELEGRAM_BOT_USERNAME:-}" \
    E2E_PORTAL_SIGNING_SECRET="$SUPPLIER_TOKEN_SECRET" \
    E2E_LOCAL_DB_CONTAINER="$DB_CONTAINER" \
    E2E_SUPABASE_URL="$NEXT_PUBLIC_SUPABASE_URL" E2E_SUPABASE_ANON_KEY="$NEXT_PUBLIC_SUPABASE_ANON_KEY" \
    E2E_SUPABASE_SERVICE_KEY="$SUPABASE_SERVICE_ROLE_KEY" \
    E2E_WHATSAPP_APP_SECRET="$WHATSAPP_APP_SECRET" E2E_WHATSAPP_VERIFY_TOKEN="$WHATSAPP_VERIFY_TOKEN" \
    E2E_WHATSAPP_PHONE_NUMBER_ID="$WHATSAPP_PHONE_NUMBER_ID" E2E_WHATSAPP_BUSINESS_ACCOUNT_ID="$WHATSAPP_BUSINESS_ACCOUNT_ID" \
    npx playwright test --config="${E2E_PW_CONFIG:-../playwright.config.ts}" "$@"
}

# ── 4b. misure dei percorsi della home (prima/dopo, stessi dati) ─────────────
# HOME_PATHS_MODE=before|after decide quale interfaccia si percorre; i risultati
# vanno in reports/home-paths/<modo>.json. Non fa parte della suite.
cmd_measure() {
  local mode="${1:-after}"; shift || true
  [[ "$mode" == "before" || "$mode" == "after" ]] || die "uso: $0 measure before|after"
  mkdir -p "$ROOT/reports/home-paths"
  HOME_PATHS_MODE="$mode" HOME_PATHS_OUT="$ROOT/reports/home-paths" \
    E2E_PW_CONFIG=./measure/playwright.config.ts cmd_test "$@"
}

# ── 4c. schermate del redesign (prima/dopo, stessi dati) ─────────────────────
# Le schermate intere e il rapporto dei controlli vanno FUORI dal repo
# ($BAKERYOS_E2E_HOME/design/<modo>/): in reports/design si copia solo una selezione.
cmd_design() {
  local mode="${1:-after}"; shift || true
  [[ "$mode" == "before" || "$mode" == "after" ]] || die "uso: $0 design before|after"
  DESIGN_SHOTS_MODE="$mode" DESIGN_SHOTS_OUT="${DESIGN_SHOTS_OUT:-$WORK/design}" \
    E2E_PW_CONFIG=./design/playwright.config.ts cmd_test "$@"
}

# ── 5. canale WhatsApp: collaudi d'integrazione (vitest) ─────────────────────
# Motore reale + servizi di dominio reali contro lo stack locale; Meta e OpenCode
# sono finti e in-process. Solo le variabili di .env.e2e.local arrivano ai test.
cmd_whatsapp() {
  load_env
  # Il container del database di QUESTO stack: le prove che preparano dati con `docker exec` (es. 15-giornata,
  # retrodatazione dei prezzi) non devono finire sullo stack predefinito quando ne gira uno isolato.
  local vars=(PATH="$PATH" HOME="$HOME" NODE_ENV=test BAKERYOS_E2E_DB_CONTAINER="$DB_CONTAINER")
  while IFS= read -r line; do
    [[ "$line" =~ ^[A-Z_][A-Z0-9_]*= ]] || continue
    case "$line" in E2E_*|BAKERYOS_E2E_*) continue ;; esac
    vars+=("${line//\"/}")
  done <"$ENV_FILE"
  # CHANNEL_UNDER_TEST=web: gli stessi collaudi attraverso l'adattatore del sito (parità con la chat dell'agente).
  [[ -n "${CHANNEL_UNDER_TEST:-}" ]] && vars+=(CHANNEL_UNDER_TEST="$CHANNEL_UNDER_TEST")
  # PARITY_MATRIX_OUT=<file>: rigenera la matrice di parità dalle prove lasciate nello stack (99-matrice-parita).
  [[ -n "${PARITY_MATRIX_OUT:-}" ]] && vars+=(PARITY_MATRIX_OUT="$PARITY_MATRIX_OUT")
  log "vitest (canale WhatsApp) contro $NEXT_PUBLIC_SUPABASE_URL (database: $DB_CONTAINER)"
  # Attraverso l'adattatore del sito, a suite intera: i collaudi del canale non si toccano e l'esito lo dà il
  # verdetto (scripts/e2e/web-parity-check.mjs): zero fallimenti non spiegati, esclusioni motivate nel manifesto,
  # prove equivalenti eseguite e passate nella stessa esecuzione.
  if [[ "${CHANNEL_UNDER_TEST:-}" == "web" && $# -eq 0 ]]; then
    local report="$WORK/web-parity-report.json" sha
    sha="$(cd "$ROOT" && git rev-parse --short HEAD)"
    # Con l'albero pulito il controllo non deve far uscire lo script (`set -e`).
    if [[ -n "$(cd "$ROOT" && git status --porcelain)" ]]; then sha+="+modifiche"; fi
    rm -f "$report"
    (cd "$ROOT" && env -i "${vars[@]}" node node_modules/vitest/vitest.mjs run --config vitest.whatsapp.config.ts --reporter=default --reporter=json --outputFile.json="$report") || true
    [[ -f "$report" ]] || die "nessun rapporto dei collaudi: la suite non è partita"
    (cd "$ROOT" && node scripts/e2e/web-parity-check.mjs --report "$report" --sha "$sha" ${WEB_PARITY_OUT:+--out "$WEB_PARITY_OUT"})
    return
  fi
  (cd "$ROOT" && env -i "${vars[@]}" node node_modules/vitest/vitest.mjs run --config vitest.whatsapp.config.ts "$@")
}

cmd_status() {
  sb status 2>/dev/null | sed -n '1,20p' || echo "stack fermo"
  if [[ -f "$WORK/app.pid" ]] && kill -0 "$(cat "$WORK/app.pid")" 2>/dev/null; then
    echo "app: in esecuzione (pid $(cat "$WORK/app.pid")) su :$PORT"
  else
    echo "app: ferma"
  fi
}

cmd_down() {
  stop_app
  sb stop --no-backup >/dev/null 2>&1 || true
  echo "✓ app e stack fermati (volumi eliminati)"
}

case "${1:-all}" in
  stack)  cmd_stack ;;
  env)    cmd_env ;;
  seed)   cmd_seed ;;
  app)    cmd_app ;;
  test)   shift; cmd_test "$@" ;;
  measure) shift; cmd_measure "$@" ;;
  design) shift; cmd_design "$@" ;;
  whatsapp) shift; cmd_whatsapp "$@" ;;
  status) cmd_status ;;
  down)   cmd_down ;;
  all)    shift || true; cmd_stack; cmd_seed; cmd_app; cmd_test "$@" ;;
  *) echo "uso: $0 all|stack|seed|app|test|measure|design|whatsapp|status|down" >&2; exit 2 ;;
esac
