#!/bin/bash
set -euo pipefail

TARGET="${1:-.}"
PATTERN='flook|effy|plex|iptv|nfl|nba|lidarr|duckdns|knifeman|openweave|art3mis|gaia|sylas|londie|eviljesus|tv123|01M6W|01MAA|192\.168\.|100\.83\.|ServerFlook|Media_Pool|BEGIN PRIVATE KEY|gbx_|/dl/|BOx6twzS3LIBfLUMcUeeZSfFZs4MkXFCLYSFaCPhOvnL5V4MN6artu'

if [ ! -d "$TARGET" ]; then
  echo "Error: target directory '$TARGET' does not exist." >&2
  exit 2
fi

HITS=$(grep -rnIE \
  --exclude-dir=.git \
  --exclude-dir=node_modules \
  --exclude=privacy-check.sh \
  --exclude=LICENSE \
  "$PATTERN" "$TARGET" || true)

if [ -n "$HITS" ]; then
  echo "PRIVACY CHECK FAILED — found disallowed references:" >&2
  echo "$HITS" >&2
  exit 1
fi

echo "PRIVACY CHECK PASSED — 0 disallowed references in $TARGET"
