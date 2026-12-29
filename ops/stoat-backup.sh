#!/bin/bash
set -euo pipefail

# Stoat Plus — Nightly MongoDB + Config + Hardlinked MinIO Backup

LOCK_FILE="${STOAT_BACKUP_LOCK:-/var/lock/stoat-backup.lock}"
exec 9>"$LOCK_FILE"
flock -n 9 || exit 0

STOAT_APP_DIR="${STOAT_APP_DIR:-/opt/stoat}"
BACKUP_DIR="${STOAT_BACKUP_DIR:-$STOAT_APP_DIR/backups}"
MIRROR_DIR="${STOAT_MIRROR_DIR:-}"
MONGO_CONTAINER="${STOAT_MONGO_CONTAINER:-stoat-database}"
MONGO_DB="${STOAT_MONGO_DB:-revolt}"
RETENTION_DAYS="${STOAT_RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y-%m-%d_%H%M)

# 1. MongoDB dump
umask 077
docker exec "$MONGO_CONTAINER" mongodump --quiet --db="$MONGO_DB" --archive --gzip > "$BACKUP_DIR/revolt-$STAMP.gz"
chmod 600 "$BACKUP_DIR/revolt-$STAMP.gz"

# 2. Custom scripts & non-secret config archive (excludes secrets*, data/, backups/, fast-media/)
TARGETS=()
for f in \
  "$STOAT_APP_DIR"/*.sh \
  "$STOAT_APP_DIR"/*.cjs \
  "$STOAT_APP_DIR"/self-hosted/Caddyfile \
  "$STOAT_APP_DIR"/self-hosted/Revolt.toml \
  "$STOAT_APP_DIR"/self-hosted/livekit.yml \
  "$STOAT_APP_DIR"/self-hosted/.env.web \
  "$STOAT_APP_DIR"/self-hosted/stoat.json \
  "$STOAT_APP_DIR"/self-hosted/compose.yml \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/custom-themes.js \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/discord-ux.js \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/watch-party.js \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/stoat-plus.config.js \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/index.html \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/manifest.webmanifest \
  "$STOAT_APP_DIR"/self-hosted/web-dist/app/dist/themes; do
  [ -e "$f" ] && TARGETS+=("$f")
done

if [ "${#TARGETS[@]}" -gt 0 ]; then
  umask 077
  tar -czf "$BACKUP_DIR/configs-$STAMP.tar.gz" --ignore-failed-read "${TARGETS[@]}" 2>/dev/null
  chmod 600 "$BACKUP_DIR/configs-$STAMP.tar.gz"
fi

# 3. Hardlinked incremental MinIO/Silo media & asset snapshot
MINIO_SRC="${STOAT_MINIO_DIR:-$STOAT_APP_DIR/self-hosted/data/minio}"
MINIO_SNAP_ROOT="$BACKUP_DIR/minio-snapshots"
MINIO_LATEST="$BACKUP_DIR/minio-latest"
if [ -d "$MINIO_SRC" ]; then
  mkdir -p "$MINIO_SNAP_ROOT"
  SNAP_DIR="$MINIO_SNAP_ROOT/$STAMP"
  if [ -d "$MINIO_LATEST" ]; then
    rsync -a --delete --link-dest="$(readlink -f "$MINIO_LATEST")" "$MINIO_SRC/" "$SNAP_DIR/"
  else
    rsync -a --delete "$MINIO_SRC/" "$SNAP_DIR/"
  fi
  touch "$SNAP_DIR"
  ln -sfn "minio-snapshots/$STAMP" "$MINIO_LATEST"
  find "$MINIO_SNAP_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +"$RETENTION_DAYS" -exec rm -rf {} +
fi

# 4. Retention cleanup
find "$BACKUP_DIR" -name 'revolt-*.gz' -mtime +"$RETENTION_DAYS" -delete
find "$BACKUP_DIR" -name 'configs-*.tar.gz' -mtime +"$RETENTION_DAYS" -delete

# 5. Optional mirror to secondary/parity-protected storage (preserves hardlinks)
if [ -n "$MIRROR_DIR" ]; then
  mkdir -p -m 700 "$MIRROR_DIR"
  chmod 700 "$MIRROR_DIR"
  rsync -aH --delete "$BACKUP_DIR/" "$MIRROR_DIR/"
fi
