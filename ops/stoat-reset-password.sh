#!/bin/bash
# Stoat Plus — Admin CLI Password Reset (no SMTP required)
# Usage: ./stoat-reset-password.sh <username_or_email> <new_password>
set -euo pipefail

MONGO_CONTAINER="${STOAT_MONGO_CONTAINER:-stoat-database}"
MONGO_DB="${STOAT_MONGO_DB:-revolt}"
API_URL="${STOAT_API_LOCAL_URL:-http://127.0.0.1:8880/api}"

TARGET="${1:-}"
NEW_PASS="${2:-}"
if [ -z "$TARGET" ] || [ -z "$NEW_PASS" ]; then
  echo "Usage: $0 <username_or_email> <new_password>" >&2
  exit 1
fi

RESET_CODE="rst_$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"

# Pass untrusted inputs via environment variables — zero JS string interpolation
USER_ID=$(docker exec \
  -e "STOAT_TARGET=$TARGET" \
  -e "STOAT_RESET_CODE=$RESET_CODE" \
  "$MONGO_CONTAINER" mongosh --quiet "$MONGO_DB" --eval '
  const target = String(process.env.STOAT_TARGET || "");
  const code = String(process.env.STOAT_RESET_CODE || "");
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const u = db.users.findOne({ username: { $regex: "^" + escaped + "$", $options: "i" } });
  const a = u ? db.accounts.findOne({ _id: u._id }) : db.accounts.findOne({ email_normalised: target.toLowerCase() });
  if (!a) {
    print("NOT_FOUND");
  } else {
    db.accounts.updateOne(
      { _id: a._id },
      { $set: { password_reset: { token: code, expiry: new Date(Date.now() + 300000).toISOString() } } }
    );
    print(a._id);
  }
')

if [ "$USER_ID" = "NOT_FOUND" ] || [ -z "$USER_ID" ]; then
  echo "Error: User or email '$TARGET' not found in Stoat." >&2
  exit 1
fi

if command -v jq >/dev/null 2>&1; then
  PAYLOAD=$(jq -nc --arg tok "$RESET_CODE" --arg pw "$NEW_PASS" '{token: $tok, password: $pw}')
elif command -v python3 >/dev/null 2>&1; then
  PAYLOAD=$(STOAT_TOK="$RESET_CODE" STOAT_PW="$NEW_PASS" python3 -c 'import json,os; print(json.dumps({"token": os.environ["STOAT_TOK"], "password": os.environ["STOAT_PW"]}))')
else
  echo "Error: jq or python3 is required to encode JSON safely." >&2
  exit 1
fi

HTTP_CODE=$(printf '%s' "$PAYLOAD" | curl -s -o /dev/null -w '%{http_code}' \
  -X PATCH "$API_URL/auth/account/reset_password" \
  -H 'Content-Type: application/json' \
  --data-binary @-)

if [ "$HTTP_CODE" = "204" ]; then
  echo "Password successfully reset for '$TARGET' (Account ID: $USER_ID)."
else
  echo "Error: stoat-api returned HTTP $HTTP_CODE when resetting password." >&2
  exit 1
fi
