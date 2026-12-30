#!/bin/bash
# Stoat Plus — Uploaded Video Optimizer & Poster Generator
# Transcodes uploaded Stoat videos to universal 8-bit H.264 (avc1 yuv420p,
# color_range tv, start_time 0.000000) + AAC with +faststart and extracts
# poster.jpg into fast-media/attachments/<id>/ for instant HTTP 206 playback.

set -u

LOCK_FILE="${STOAT_LOCK_FILE:-/tmp/stoat-media-opt.lock}"
exec 9>"$LOCK_FILE"
flock -n 9 || exit 0

STOAT_FAST_MEDIA_DIR="${STOAT_FAST_MEDIA_DIR:-/opt/stoat/web-dist/fast-media}"
STOAT_MONGO_CONTAINER="${STOAT_MONGO_CONTAINER:-stoat-database}"
STOAT_MONGO_DB="${STOAT_MONGO_DB:-revolt}"
STOAT_AUTUMN_CONTAINER="${STOAT_AUTUMN_CONTAINER:-stoat-autumn}"
STOAT_AUTUMN_PORT="${STOAT_AUTUMN_PORT:-14704}"
STOAT_FFMPEG_IMAGE="${STOAT_FFMPEG_IMAGE:-lscr.io/linuxserver/ffmpeg:latest}"
STOAT_ENABLE_VAAPI="${STOAT_ENABLE_VAAPI:-auto}"

FAST_ROOT="$STOAT_FAST_MEDIA_DIR/attachments"
WORK_DIR="$STOAT_FAST_MEDIA_DIR/.work"
mkdir -p "$FAST_ROOT" "$WORK_DIR"

process_once() {
  local AUTUMN_IP
  AUTUMN_IP=$(docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}" "$STOAT_AUTUMN_CONTAINER" 2>/dev/null)
  [ -n "$AUTUMN_IP" ] || return 0

  # 1. Garbage-collect deleted attachments from fast-media
  local dir aid ACTIVE
  for dir in "$FAST_ROOT"/*; do
    [ -d "$dir" ] || continue
    aid=$(basename "$dir")
    [[ "$aid" =~ ^[0-9A-Za-z_-]+$ ]] || continue
    ACTIVE=$(docker exec -e "STOAT_AID=$aid" "$STOAT_MONGO_CONTAINER" mongosh --quiet "$STOAT_MONGO_DB" --eval '
      const a = db.attachments.findOne({ _id: process.env.STOAT_AID });
      print(a && !a.deleted ? "1" : "0");
    ' 2>/dev/null)
    if [ "$ACTIVE" = "0" ]; then
      rm -rf "$dir"
    fi
  done

  # 2. Extract poster.jpg first, stage +faststart remux, then transcode to web H.264
  local LIST
  LIST=$(docker exec "$STOAT_MONGO_CONTAINER" mongosh --quiet "$STOAT_MONGO_DB" --eval '
    db.attachments.find({
      deleted: { $ne: true },
      $or: [
        { content_type: /video/i },
        { filename: /\.(mov|mp4|webm|m4v)$/i },
        { "metadata.type": "Video" }
      ]
    }).sort({_id: -1}).forEach(a => print("VID|" + a._id + "|" + a.filename));
  ' 2>/dev/null | grep '^VID|')

  local tag id fname OUT_DIR OUT_FILE OUT_POSTER DONE_FLAG TMP_IN TMP_POSTER TMP_FAST TMP_OUT OK
  printf '%s\n' "$LIST" | while IFS='|' read -r tag id fname; do
    [ "$tag" = "VID" ] && [ -n "$id" ] && [ -n "$fname" ] || continue
    [[ "$id" =~ ^[0-9A-Za-z_-]+$ ]] || continue
    case "$fname" in
      */*|*..*|.*) continue ;;
    esac
    OUT_DIR="$FAST_ROOT/$id"
    OUT_FILE="$OUT_DIR/$fname"
    OUT_POSTER="$OUT_DIR/poster.jpg"
    DONE_FLAG="$OUT_DIR/.transcoded_v2"
    mkdir -p "$OUT_DIR"

    if [ ! -s "$OUT_FILE" ] || [ ! -s "$OUT_POSTER" ] || [ ! -f "$DONE_FLAG" ]; then
      TMP_IN="$WORK_DIR/stoat_in_$id"
      if [ ! -f "$DONE_FLAG" ]; then
        curl -s -f "http://$AUTUMN_IP:$STOAT_AUTUMN_PORT/attachments/$id/$fname" -o "$TMP_IN" < /dev/null || { rm -f "$TMP_IN"; continue; }
      else
        TMP_IN="$OUT_FILE"
      fi

      if [ ! -s "$OUT_POSTER" ] && [ -s "$TMP_IN" ]; then
        TMP_POSTER="$WORK_DIR/stoat_poster_$id.jpg"
        docker run --rm -v "$WORK_DIR":/work "$STOAT_FFMPEG_IMAGE" \
          -y -ss 0.15 -i "/work/$(basename "$TMP_IN")" -frames:v 1 -vf "scale='min(960,iw)':-2" -q:v 3 "/work/$(basename "$TMP_POSTER")" < /dev/null >/dev/null 2>&1 || \
        docker run --rm -v "$WORK_DIR":/work "$STOAT_FFMPEG_IMAGE" \
          -y -i "/work/$(basename "$TMP_IN")" -frames:v 1 -vf "scale='min(960,iw)':-2" -q:v 3 "/work/$(basename "$TMP_POSTER")" < /dev/null >/dev/null 2>&1
        if [ -s "$TMP_POSTER" ]; then
          mv -f "$TMP_POSTER" "$OUT_POSTER"
          chmod 644 "$OUT_POSTER"
        fi
        rm -f "$TMP_POSTER"
      fi

      if [ ! -s "$OUT_FILE" ] && [ -s "$TMP_IN" ]; then
        TMP_FAST="$WORK_DIR/stoat_fast_$id.mp4"
        docker run --rm -v "$WORK_DIR":/work "$STOAT_FFMPEG_IMAGE" \
          -y -i "/work/$(basename "$TMP_IN")" -c copy -movflags +faststart "/work/$(basename "$TMP_FAST")" < /dev/null >/dev/null 2>&1
        if [ -s "$TMP_FAST" ]; then
          mv -f "$TMP_FAST" "$OUT_FILE"
          chmod 644 "$OUT_FILE"
        fi
        rm -f "$TMP_FAST"
      fi

      if [ ! -f "$DONE_FLAG" ] && [ -s "$TMP_IN" ]; then
        TMP_OUT="$WORK_DIR/stoat_out_$id.mp4"
        OK=0
        if [ "$STOAT_ENABLE_VAAPI" != "false" ] && [ -e /dev/dri/renderD128 ]; then
          docker run --rm --device=/dev/dri:/dev/dri -v "$WORK_DIR":/work "$STOAT_FFMPEG_IMAGE" \
            -y -vaapi_device /dev/dri/renderD128 -i "/work/$(basename "$TMP_IN")" \
            -vf "setpts=PTS-STARTPTS,format=nv12,hwupload,scale_vaapi=w='min(iw,1920)':h=-2:format=nv12" \
            -af "asetpts=PTS-STARTPTS" \
            -color_range tv -c:v h264_vaapi -profile:v high -qp 23 -tag:v avc1 \
            -c:a aac -b:a 128k -movflags +faststart "/work/$(basename "$TMP_OUT")" < /dev/null >/dev/null 2>&1 && OK=1
        fi
        if [ "$OK" = "0" ]; then
          docker run --rm -v "$WORK_DIR":/work "$STOAT_FFMPEG_IMAGE" \
            -y -i "/work/$(basename "$TMP_IN")" \
            -vf "setpts=PTS-STARTPTS,scale='min(iw,1920)':-2,format=yuv420p" \
            -af "asetpts=PTS-STARTPTS" \
            -color_range tv -c:v libx264 -preset fast -crf 22 -profile:v high -tag:v avc1 \
            -c:a aac -b:a 128k -movflags +faststart "/work/$(basename "$TMP_OUT")" < /dev/null >/dev/null 2>&1
        fi
        if [ -s "$TMP_OUT" ]; then
          mv -f "$TMP_OUT" "$OUT_FILE"
          chmod 644 "$OUT_FILE"
          touch "$DONE_FLAG"
        fi
        rm -f "$TMP_OUT"
      fi
      [ "$TMP_IN" != "$OUT_FILE" ] && rm -f "$TMP_IN"
    fi
  done
}

if [ "${1:-}" = "--once" ]; then
  process_once
  exit 0
fi

for _ in 1 2 3 4 5 6 7 8 9 10; do
  process_once
  sleep 5
done
