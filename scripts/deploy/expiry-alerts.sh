#!/usr/bin/env bash
# =============================================================================
# scripts/deploy/expiry-alerts.sh — deploy della Edge Function expiry-alerts.
# P7 (Chiusura P0): RIFIUTA di pubblicare se CRON_SECRET non è tra i Function
# Secrets del progetto (la funzione è comunque fail-closed: senza segreto
# risponde 500 e non scrive nulla). Nessun valore viene stampato.
#
#   SUPABASE_PROJECT_REF=<ref> bash scripts/deploy/expiry-alerts.sh
#
# Dopo il deploy: il segreto nel Vault 'expiry_alerts_cron_secret' (034/071) deve
# essere lo STESSO valore di CRON_SECRET (PRODUCTION_ROLLOUT §19).
# =============================================================================
set -euo pipefail
: "${SUPABASE_PROJECT_REF:?serve SUPABASE_PROJECT_REF}"
command -v supabase >/dev/null || { echo "✗ manca la Supabase CLI" >&2; exit 1; }
# La CLI ≥ 3 risponde in JSON ({"secrets":[{"name":…}]}), le precedenti con una tabella: si accettano entrambe.
secrets_out="$(supabase secrets list --project-ref "$SUPABASE_PROJECT_REF" 2>/dev/null || true)"
if ! grep -q '"name":"CRON_SECRET"' <<<"$secrets_out" && ! awk '{print $1}' <<<"$secrets_out" | grep -qx 'CRON_SECRET'; then
  echo "✗ CRON_SECRET non impostato su $SUPABASE_PROJECT_REF: deploy rifiutato." >&2
  echo "  Impostalo (≥ 32 caratteri, lo stesso del Vault expiry_alerts_cron_secret):" >&2
  echo "  supabase secrets set CRON_SECRET=… --project-ref $SUPABASE_PROJECT_REF" >&2
  exit 1
fi
supabase functions deploy expiry-alerts --project-ref "$SUPABASE_PROJECT_REF"
echo "✓ expiry-alerts pubblicata (CRON_SECRET presente)"
