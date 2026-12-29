#!/bin/bash
# Stoat Plus — Admin CLI Password Reset (no SMTP required)
# Usage: ./stoat-reset-password.sh <username_or_email> <new_password>
set -e

MONGO_CONTAINER="${STOAT_MONGO_CONTAINER:-stoat-database}"
MONGO_DB="${STOAT_MONGO_DB:-revolt}"
API_URL="${STOAT_API_LOCAL_URL:-http://127.0.0.1:8880/api}"

TARGET="${1:-}"
NEW_PASS="${2:-}"
if [ -z "$TARGET" ] || [ -z "$NEW_PASS" ]; then
  echo "Usage: $0 <username_or_email> <new_password>"
  exit 1
fi

RESET_CODE="rst_$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
USER_ID=$(docker exec "$MONGO_CONTAINER" mongosh --quiet "$MONGO_DB" --eval "
  let u = db.users.findOne({ username: { \$regex: '^' + '$TARGET' + '\$', \$options: 'i' } });
  let a = u ? db.accounts.findOne({ _id: u._id }) : db.accounts.findOne({ email_normalised: '$TARGET'.toLowerCase() });
  if (!a) { print('NOT_FOUND'); } else {
    db.accounts.updateOne({ _id: a._id }, { \$set: { password_reset: { token: '$RESET_CODE', expiry: new Date(Date.now() + 300000).toISOString() } } });
    print(a._id);
  }
")

if [ "$USER_ID" = "NOT_FOUND" ] || [ -z "$USER_ID" ]; then
  echo "Error: User or email '$TARGET' not found in Stoat."
  exit 1
fi

HTTP_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$API_URL/auth/account/reset_password" \
  -H 'Content-Type: application/json' \
  -d "{\"token\":\"$RESET_CODE\",\"password\":\"$NEW_PASS\"}")

if [ "$HTTP_CODE" = "204" ]; then
  echo "Password successfully reset for '$TARGET' (Account ID: $USER_ID)."
else
  echo "Error: stoat-api returned HTTP $HTTP_CODE when resetting password."
  exit 1
fi
