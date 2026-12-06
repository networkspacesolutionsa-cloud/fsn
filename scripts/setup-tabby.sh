#!/usr/bin/env bash
# Tabby setup for the Supabase project behind netspacesol.com. Run again when switching from the test
# (sandbox) keys to the live keys: it uploads the keys, redeploys, and registers the webhook for them.
#
# Before running:
#   1. Run supabase/tabby.sql in Supabase → SQL Editor (after tamara.sql and tuwaiqpay.sql).
#   2. Log the CLI into the Supabase account that owns the project:  supabase login
#   3. Create supabase/.env.tabby (not in git):
#        TABBY_SECRET_KEY=sk_test_...        (live: sk_...)
#        TABBY_MERCHANT_CODE=...
#        TABBY_API_URL=https://api.tabby.sa
#      The script adds TABBY_WEBHOOK_SECRET to it the first time.
#
# Usage:  bash scripts/setup-tabby.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT_REF=uolbribimnkvsqzjxfgg
ENV_FILE=supabase/.env.tabby
WEBHOOK_URL="https://${PROJECT_REF}.supabase.co/functions/v1/tabby-webhook"
# Must match TABBY_WEBHOOK_HEADER in supabase/functions/_shared/tabby.ts
WEBHOOK_HEADER=x-fsn-webhook-secret

[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE (see the comments at the top of this script)"; exit 1; }
for name in TABBY_SECRET_KEY TABBY_MERCHANT_CODE; do
  grep -q "^$name=." "$ENV_FILE" || { echo "$name is missing in $ENV_FILE"; exit 1; }
done
if ! grep -q '^TABBY_WEBHOOK_SECRET=.' "$ENV_FILE"; then
  echo "TABBY_WEBHOOK_SECRET=$(openssl rand -hex 32)" >> "$ENV_FILE"
  echo "→ Generated a webhook secret in $ENV_FILE"
fi

echo "→ Uploading Tabby secrets to Supabase"
supabase secrets set --project-ref "$PROJECT_REF" --env-file "$ENV_FILE"

echo "→ Deploying edge functions"
# Starts Tamara, TuwaiqPay and Tabby checkouts
supabase functions deploy tamara-checkout --project-ref "$PROJECT_REF"
# Tabby can't send a Supabase key: the webhook checks the secret header registered below instead
supabase functions deploy tabby-webhook --project-ref "$PROJECT_REF" --no-verify-jwt

echo "→ Registering the webhook with Tabby (once per key)"
python3 -I - "$ENV_FILE" "$WEBHOOK_URL" "$WEBHOOK_HEADER" <<'PY'
import json, sys, urllib.request
env_file, url, header = sys.argv[1:4]
env = dict(l.rstrip('\n').split('=', 1) for l in open(env_file, encoding='utf-8') if '=' in l)
api = (env.get('TABBY_API_URL') or 'https://api.tabby.sa').rstrip('/')
headers = {
    'Authorization': 'Bearer ' + env['TABBY_SECRET_KEY'],
    'X-Merchant-Code': env['TABBY_MERCHANT_CODE'],
    'Content-Type': 'application/json',
    # Tabby's firewall rejects Python's default User-Agent (Cloudflare error 1010)
    'User-Agent': 'fsn-netspacesol-setup/1.0',
}
def call(method, body=None):
    req = urllib.request.Request(api + '/api/v1/webhooks', method=method, headers=headers,
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]
status, existing = call('GET')
if status == 200 and isinstance(existing, list) and any(w.get('url') == url for w in existing):
    print('   already registered:', url)
    sys.exit(0)
status, body = call('POST', {'url': url, 'header': {'title': header, 'value': env['TABBY_WEBHOOK_SECRET']}})
print('   HTTP', status, '— registered' if status in (200, 201) else body)
sys.exit(0 if status in (200, 201) else 1)
PY
echo "✓ Done"
