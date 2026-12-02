#!/usr/bin/env bash
# =============================================================================
# scripts/telegram/bench.sh — collaudo dal telefono, su Telegram, TUTTO IN LOCALE.
#
# Telegram serve solo per provare: al lancio il canale dei clienti è WhatsApp.
# Questo script avvia sulla tua macchina un ambiente di prova completo e isolato:
#   • uno stack Supabase LOCALE tutto suo (progetto bakeryos-telegram, porte
#     55320-55324): non è la produzione e non è lo stack della suite e2e;
#   • una pasticceria di prova sintetica con fornitori, ricette, giacenze e due
#     ordini inviati (Bianchi Latticini: burro 10 kg, latte 6 l · Molino Verdi).
#     Il burro parte da zero: dopo la prima prova il sito mostra il carico esatto;
#   • il sito di prova su http://localhost:3100, dove vedi l'effetto di ogni conferma;
#   • un ricevitore FINTO degli invii ai fornitori: nessuna email parte davvero;
#   • il ponte con Telegram (getUpdates): niente webhook pubblico, niente tunnel.
# Il bot risponde solo alla chat che abbini tu e solo su quella pasticceria.
#
#   bash scripts/telegram/bench.sh pair         # una volta: abbina la TUA chat al bot
#   bash scripts/telegram/bench.sh up           # avvia tutto da zero (dati di prova nuovi)
#   bash scripts/telegram/bench.sh credentials  # indirizzo, email e password del sito di prova
#   bash scripts/telegram/bench.sh outbox       # invii ai fornitori simulati finora
#   bash scripts/telegram/bench.sh status | logs | down
#
# Prima di tutto crea il file .env.telegram (ignorato da git) nella radice del repo:
#   TELEGRAM_BOT_TOKEN=...        obbligatorio: il token di un bot DEDICATO al collaudo (BotFather)
#   OPENCODE_BASE_URL=...         facoltativi: servono per vocali e foto (MiMo). Senza,
#   OPENCODE_API_KEY=...          il testo funziona e il bot dice che la lettura non è attiva.
#   OPENCODE_AUDIO_FORMAT=...     facoltativo
#   TELEGRAM_API_URL=http://127.0.0.1:…  solo per provare QUESTO script con un Telegram finto locale
# Di quel file si leggono solo queste chiavi. `.env.local` non viene mai letto.
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="${BAKERYOS_TELEGRAM_HOME:-$HOME/.bakeryos-telegram}"
SECRETS="${TELEGRAM_BENCH_SECRETS:-$ROOT/.env.telegram}"
PORT="${TELEGRAM_BENCH_PORT:-3100}"
OUTBOX_PORT="${TELEGRAM_BENCH_OUTBOX_PORT:-4794}"
CHAT_FILE="$WORK/chat-id"
OUTBOX_FILE="$WORK/invii-fornitori.jsonl"
LOCAL="$ROOT/scripts/e2e/local.sh"

# Secondo stack, isolato da quello della suite e2e (scripts/e2e/local.sh).
export BAKERYOS_E2E_HOME="$WORK"
export E2E_PROJECT_ID="bakeryos-telegram"
export E2E_API_PORT=55321 E2E_DB_PORT=55322 E2E_SHADOW_PORT=55320 E2E_SMTP_PORT=55324
export E2E_PORT="$PORT"
export E2E_ENV_FILE="$ROOT/.env.telegram.local"
ENV_FILE="$E2E_ENV_FILE"

for d in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin; do
  [[ -x "$d/node" ]] && PATH="$d:$PATH" && break
done
export PATH

log() { printf '\033[1m── %s\033[0m\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }
rand() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('hex'))"; }

# Solo le chiavi previste, lette come testo: il file non viene mai eseguito.
secret() {
  [[ -f "$SECRETS" ]] || return 0
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$SECRETS" | tail -1 | sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}
env_value() { sed -n "s/^$1=//p" "$ENV_FILE" 2>/dev/null | tail -1 | sed 's/^"\(.*\)"$/\1/'; }

need_token() {
  [[ -f "$SECRETS" ]] || die "manca $SECRETS: crealo con dentro TELEGRAM_BOT_TOKEN=<token del bot di collaudo> (vedi l'intestazione di questo script)"
  TOKEN="$(secret TELEGRAM_BOT_TOKEN)"
  [[ "$TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || die "TELEGRAM_BOT_TOKEN in $SECRETS mancante o non valido"
  # Solo per provare questo script senza Telegram vero: un finto server su questa macchina.
  API_URL="$(secret TELEGRAM_API_URL)"
  if [[ -n "$API_URL" && ! "$API_URL" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]+)?/?$ ]]; then
    die "TELEGRAM_API_URL in $SECRETS deve essere un indirizzo di questa macchina (o va tolto)"
  fi
  # Il ponte (poll.mjs) lo legge dall'ambiente; senza, parla con Telegram vero.
  if [[ -n "$API_URL" ]]; then export TELEGRAM_API_URL="$API_URL"; else unset TELEGRAM_API_URL; fi
}

stop_pid() {
  local file="$WORK/$1.pid"
  if [[ -f "$file" ]]; then kill "$(cat "$file")" 2>/dev/null || true; rm -f "$file"; fi
}

cmd_pair() {
  need_token
  mkdir -p "$WORK"
  stop_pid poller   # un solo lettore di getUpdates alla volta
  TELEGRAM_BOT_TOKEN="$TOKEN" TELEGRAM_BENCH_CHAT_FILE="$CHAT_FILE" node "$ROOT/scripts/telegram/poll.mjs" pair
}

cmd_up() {
  need_token
  mkdir -p "$WORK"
  [[ -f "$CHAT_FILE" ]] || die "nessuna chat abbinata: esegui prima '$0 pair'"
  local chat; chat="$(tr -d '[:space:]' <"$CHAT_FILE")"
  [[ "$chat" =~ ^[1-9][0-9]*$ ]] || die "chat abbinata non valida: rilancia '$0 pair'"

  stop_pid poller; stop_pid outbox
  bash "$LOCAL" stack
  bash "$LOCAL" env

  # L'env generato porta i valori finti della suite e2e (Graph, OpenCode, Telegram):
  # qui Telegram e MiMo sono quelli veri del collaudo, tutto il resto resta locale.
  log "variabili del banco di prova"
  local kept; kept="$(mktemp)"
  grep -Ev '^(OPENCODE_|TELEGRAM_|ORDER_DISPATCH_WEBHOOK_URL=|E2E_BENCH_)' "$ENV_FILE" >"$kept"
  umask 077
  {
    cat "$kept"
    echo "# ── Banco di prova Telegram (scripts/telegram/bench.sh) ──"
    echo "TELEGRAM_TEST_ENGINE=1"
    echo "TELEGRAM_BOT_TOKEN=$TOKEN"
    echo "TELEGRAM_WEBHOOK_SECRET=$(rand 24)"
    echo "TELEGRAM_TEST_CHAT_ID=$chat"
    [[ -n "$API_URL" ]] && echo "TELEGRAM_API_URL=$API_URL"
    echo "ORDER_DISPATCH_WEBHOOK_URL=http://127.0.0.1:$OUTBOX_PORT/ordini"
    echo "E2E_BENCH_EMAIL=titolare.telegram@example.test"
    echo "E2E_BENCH_PASSWORD=$(rand 12)"
    local name value
    for name in OPENCODE_BASE_URL OPENCODE_API_KEY OPENCODE_AUDIO_FORMAT OPENCODE_TIMEOUT_MS; do
      value="$(secret "$name")"
      [[ -n "$value" ]] && echo "$name=$value"
    done
  } >"$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"; rm -f "$kept"
  if [[ -n "$(env_value OPENCODE_BASE_URL)" && -n "$(env_value OPENCODE_API_KEY)" ]]; then
    echo "✓ MiMo/OpenCode configurato: vocali e foto vengono letti davvero"
  else
    echo "• MiMo/OpenCode non configurato: il testo funziona, per vocali e foto il bot dirà che la lettura non è attiva"
  fi

  log "ricevitore finto degli invii ai fornitori (:$OUTBOX_PORT)"
  : >"$OUTBOX_FILE"
  TELEGRAM_BENCH_OUTBOX="$OUTBOX_FILE" TELEGRAM_BENCH_OUTBOX_PORT="$OUTBOX_PORT" nohup node "$ROOT/scripts/telegram/outbox.mjs" >"$WORK/outbox.log" 2>&1 </dev/null &
  echo $! >"$WORK/outbox.pid"

  log "pasticceria di prova (servizi veri sullo stack locale)"
  local vars=(PATH="$PATH" HOME="$HOME" NODE_ENV=test) line out
  out="$(mktemp)"
  while IFS= read -r line; do
    [[ "$line" =~ ^[A-Z_][A-Z0-9_]*= ]] || continue
    vars+=("${line//\"/}")
  done <"$ENV_FILE"
  (cd "$ROOT" && env -i "${vars[@]}" TELEGRAM_BENCH_OUT="$out" node node_modules/vitest/vitest.mjs run --config scripts/telegram/vitest.seed.config.ts) >"$WORK/seed.log" 2>&1 \
    || { tail -30 "$WORK/seed.log"; die "preparazione della pasticceria di prova fallita (log: $WORK/seed.log)"; }
  local org; org="$(sed -n 's/^TELEGRAM_TEST_ORG_ID=//p' "$out")"; rm -f "$out"
  [[ "$org" =~ ^[0-9a-f-]{36}$ ]] || die "la preparazione non ha restituito la pasticceria di prova"
  echo "TELEGRAM_TEST_ORG_ID=$org" >>"$ENV_FILE"
  # Il registro degli invii simulati parte vuoto: conta solo ciò che confermi tu dalla chat.
  : >"$OUTBOX_FILE"
  echo "✓ pasticceria di prova pronta, chat abbinata collegata"

  bash "$LOCAL" app

  log "ponte con Telegram"
  TELEGRAM_BOT_TOKEN="$TOKEN" TELEGRAM_WEBHOOK_SECRET="$(env_value TELEGRAM_WEBHOOK_SECRET)" \
    TELEGRAM_BENCH_TARGET="http://127.0.0.1:$PORT/api/webhooks/telegram" \
    nohup node "$ROOT/scripts/telegram/poll.mjs" run >"$WORK/poller.log" 2>&1 </dev/null &
  echo $! >"$WORK/poller.pid"
  sleep 3
  kill -0 "$(cat "$WORK/poller.pid")" 2>/dev/null || { tail -5 "$WORK/poller.log"; die "il ponte con Telegram non è partito"; }

  echo
  echo "✓ Banco di prova pronto. Scrivi al bot dal telefono."
  cmd_credentials
  echo "  Invii ai fornitori simulati: bash scripts/telegram/bench.sh outbox"
  echo "  Per fermare tutto:           bash scripts/telegram/bench.sh down"
}

cmd_credentials() {
  [[ -f "$ENV_FILE" ]] || die "ambiente di prova non avviato: esegui '$0 up'"
  echo "  Sito di prova: http://localhost:$PORT"
  echo "  Email:         $(env_value E2E_BENCH_EMAIL)"
  echo "  Password:      $(env_value E2E_BENCH_PASSWORD)"
}

cmd_outbox() {
  [[ -s "$OUTBOX_FILE" ]] || { echo "Nessun invio ai fornitori simulato finora."; return 0; }
  cat "$OUTBOX_FILE"
}

cmd_status() {
  bash "$LOCAL" status
  local name
  for name in poller outbox; do
    if [[ -f "$WORK/$name.pid" ]] && kill -0 "$(cat "$WORK/$name.pid")" 2>/dev/null; then echo "$name: in esecuzione"; else echo "$name: fermo"; fi
  done
}

cmd_logs() {
  local name
  for name in poller outbox app; do
    [[ -f "$WORK/$name.log" ]] && { log "$name"; tail -"${1:-20}" "$WORK/$name.log"; }
  done
}

cmd_down() {
  stop_pid poller; stop_pid outbox
  bash "$LOCAL" down
  # Il file generato contiene il token del bot: non resta in giro a banco spento.
  rm -f "$ENV_FILE"
  echo "✓ banco di prova Telegram fermato (dati di prova eliminati)"
}

case "${1:-}" in
  pair)        cmd_pair ;;
  up)          cmd_up ;;
  credentials) cmd_credentials ;;
  outbox)      cmd_outbox ;;
  status)      cmd_status ;;
  logs)        shift; cmd_logs "${1:-20}" ;;
  down)        cmd_down ;;
  *) echo "uso: $0 pair|up|credentials|outbox|status|logs|down" >&2; exit 2 ;;
esac
