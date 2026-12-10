#!/usr/bin/env bash
# =============================================================================
# scripts/channel-ai/run.sh — banco di misura del canale con Claude, in LOCALE.
#
#   bash scripts/channel-ai/run.sh dry                 # nessuna chiamata a pagamento
#   CHANNEL_BENCH_CAP_USD=10 bash scripts/channel-ai/run.sh paid claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5
#   bash scripts/channel-ai/run.sh report              # reports/channel-ai/RISULTATI.md dai dati raccolti
#   CHANNEL_BENCH_ROUNDS=3 bash scripts/channel-ai/run.sh replay   # risposte salvate dei modelli, sul codice di adesso: zero chiamate
#   bash scripts/channel-ai/run.sh quality             # reports/channel-ai/QUALITA.md: esiti salvati contro replay
#
# Serve lo stack Supabase locale dei collaudi (scripts/e2e/local.sh stack + seed) o uno
# isolato: valgono le stesse variabili E2E_* di scripts/e2e/local.sh. `.env.local` non viene mai letto.
# Per le chiamate vere serve il file .env.channel-ai (ignorato da git) nella radice del repo:
#   CHANNEL_ANTHROPIC_API_KEY=...   chiave server dell'organizzazione che paga
#   CHANNEL_ANTHROPIC_WORKSPACE_ID=...  solo se la chiave non è legata a un'area di lavoro
# Facoltativo, per misurare anche la lettura attuale (MiMo) di foto e vocale: nello stesso file
#   OPENCODE_BASE_URL=...  OPENCODE_API_KEY=...   (oppure CHANNEL_BENCH_MIMO_ENV=/percorso/di/un/altro/file)
# Di quei file si leggono solo queste chiavi, mai stampate. Il tetto è obbligatorio.
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${E2E_ENV_FILE:-$ROOT/.env.e2e.local}"
SECRETS="${CHANNEL_BENCH_SECRETS:-$ROOT/.env.channel-ai}"
for d in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin; do [[ -x "$d/node" ]] && PATH="$d:$PATH" && break; done
die() { printf '✗ %s\n' "$*" >&2; exit 1; }
# Solo la chiave richiesta, letta come testo: il file non viene mai eseguito.
secret() { [[ -f "$2" ]] || return 0; sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$2" | tail -1 | sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }

MODE="${1:-dry}"
if [[ "$MODE" == quality ]]; then exec node "$ROOT/scripts/channel-ai/quality.mjs" "${2:-$ROOT/reports/channel-ai}"; fi
if [[ "$MODE" == report ]]; then exec node "$ROOT/scripts/channel-ai/report.mjs" "${2:-$ROOT/reports/channel-ai}"; fi
[[ "$MODE" == dry || "$MODE" == paid || "$MODE" == replay ]] || die "uso: $0 dry | paid <modelli separati da virgola> | replay | report | quality"
[[ -f "$ENV_FILE" ]] || die "manca $ENV_FILE: avvia lo stack locale (scripts/e2e/local.sh stack && seed)"

vars=(PATH="$PATH" HOME="$HOME" NODE_ENV=test CHANNEL_BENCH_MODE="$MODE")
while IFS= read -r line; do
  [[ "$line" =~ ^[A-Z_][A-Z0-9_]*= ]] || continue
  case "$line" in E2E_*|BAKERYOS_E2E_*|CHANNEL_*|ANTHROPIC_*|GEMINI_*|OPENCODE_*) continue ;; esac
  vars+=("${line//\"/}")
done <"$ENV_FILE"
printf '%s\n' "${vars[@]}" | grep -q '^NEXT_PUBLIC_SUPABASE_URL=http://\(127\.0\.0\.1\|localhost\)' || die "lo stack in $ENV_FILE non è locale"
for name in CHANNEL_BENCH_ROUNDS CHANNEL_BENCH_PARTS CHANNEL_BENCH_LABEL CHANNEL_BENCH_HOME CHANNEL_BENCH_OUT CHANNEL_BENCH_SKIP_BASELINE CHANNEL_BENCH_SMOKE CHANNEL_BENCH_REAL_PHOTO CHANNEL_BENCH_REPLAY; do
  [[ -n "${!name:-}" ]] && vars+=("$name=${!name}")
done
if [[ "$MODE" == paid ]]; then
  [[ -n "${CHANNEL_BENCH_CAP_USD:-}" ]] || die "manca il tetto: CHANNEL_BENCH_CAP_USD=<dollari>"
  KEY="$(secret CHANNEL_ANTHROPIC_API_KEY "$SECRETS")"
  [[ -n "$KEY" ]] || die "manca CHANNEL_ANTHROPIC_API_KEY in $SECRETS"
  WORKSPACE="$(secret CHANNEL_ANTHROPIC_WORKSPACE_ID "$SECRETS")"; [[ -n "$WORKSPACE" ]] && vars+=("CHANNEL_ANTHROPIC_WORKSPACE_ID=$WORKSPACE")
  vars+=("CHANNEL_ANTHROPIC_API_KEY=$KEY" "CHANNEL_BENCH_CAP_USD=$CHANNEL_BENCH_CAP_USD" "CHANNEL_BENCH_MODELS=${2:-claude-sonnet-5-5}")
  for name in OPENCODE_BASE_URL OPENCODE_API_KEY OPENCODE_AUDIO_FORMAT; do
    value="$(secret "$name" "${CHANNEL_BENCH_MIMO_ENV:-$SECRETS}")"; [[ -n "$value" ]] && vars+=("$name=$value")
  done
fi
cd "$ROOT" && exec env -i "${vars[@]}" node node_modules/vitest/vitest.mjs run --config vitest.channel-ai.config.ts
