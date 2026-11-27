#!/usr/bin/env bash
# One-time TuwaiqPay setup for the Supabase project behind netspacesol.com.
#
# Before running:
#   1. Run supabase/tamara.sql (if not done yet), then supabase/tuwaiqpay.sql in Supabase → SQL Editor.
#   2. Log the CLI into the Supabase account that owns the project:  supabase login
#   3. Create supabase/.env.tuwaiqpay (not in git) with the TuwaiqPay merchant login:
#        TUWAIQPAY_USERNAME=+9665XXXXXXXX        (or the account email)
#        TUWAIQPAY_PASSWORD=...
#        TUWAIQPAY_API_URL=https://onboarding-prod.tuwaiqpay.com.sa   (UAT: https://onboarding-uat.tuwaiqpay.com.sa)
#      The script adds TUWAIQPAY_WEBHOOK_SECRET to it the first time (a random value you give TuwaiqPay).
#
# Usage:  bash scripts/setup-tuwaiqpay.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT_REF=uolbribimnkvsqzjxfgg
ENV_FILE=supabase/.env.tuwaiqpay
WEBHOOK_URL="https://${PROJECT_REF}.supabase.co/functions/v1/tuwaiqpay-webhook"

[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE (see the comments at the top of this script)"; exit 1; }
grep -q '^TUWAIQPAY_USERNAME=.' "$ENV_FILE" || { echo "TUWAIQPAY_USERNAME is missing in $ENV_FILE"; exit 1; }
grep -q '^TUWAIQPAY_PASSWORD=.' "$ENV_FILE" || { echo "TUWAIQPAY_PASSWORD is missing in $ENV_FILE"; exit 1; }

if ! grep -q '^TUWAIQPAY_WEBHOOK_SECRET=.' "$ENV_FILE"; then
  echo "TUWAIQPAY_WEBHOOK_SECRET=$(openssl rand -hex 32)" >> "$ENV_FILE"
  echo "→ Generated a webhook secret in $ENV_FILE"
fi

echo "→ Uploading TuwaiqPay secrets to Supabase"
supabase secrets set --project-ref "$PROJECT_REF" --env-file "$ENV_FILE"

echo "→ Deploying edge functions"
# Starts both Tamara and TuwaiqPay checkouts
supabase functions deploy tamara-checkout --project-ref "$PROJECT_REF"
# TuwaiqPay can't send a Supabase key: the webhook checks the shared secret header instead
supabase functions deploy tuwaiqpay-webhook --project-ref "$PROJECT_REF" --no-verify-jwt

SECRET=$(grep '^TUWAIQPAY_WEBHOOK_SECRET=' "$ENV_FILE" | tail -1 | cut -d= -f2-)
HEADER=$(grep '^TUWAIQPAY_WEBHOOK_HEADER=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
cat <<EOF

✓ Done. Send these to the TuwaiqPay integration team:
  Webhook URL:               $WEBHOOK_URL
  Verification header name:  ${HEADER:-x-signature}
  Verification header value: $SECRET
EOF
