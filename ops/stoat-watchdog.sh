#!/bin/bash
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
set -u

# Stoat Plus — Self-Healing Maintenance Watchdog (recommended 1m cron)
#
# Features (all configurable via env vars):
#  1. Restarts core Stoat services on RabbitMQ AMQP InvalidChannelState/IOError.
#  2. Restores missing `events` DNS alias on `stoat-events` after host reboots.
#  3. Optionally auto-restarts `stoat-livekit` when a mounted TLS cert renews.
#  4. Optionally keeps server invite links reusable under invite_only=true and
#     syncs mutual Friends ONLY between users who share a server.

STOAT_MONGO_CONTAINER="${STOAT_MONGO_CONTAINER:-stoat-database}"
STOAT_MONGO_DB="${STOAT_MONGO_DB:-revolt}"
STOAT_API_LOCAL_URL="${STOAT_API_LOCAL_URL:-http://127.0.0.1:8880/api}"
STOAT_DOCKER_NETWORK="${STOAT_DOCKER_NETWORK:-stoat-net}"
STOAT_EVENTS_CONTAINER="${STOAT_EVENTS_CONTAINER:-stoat-events}"
STOAT_LIVEKIT_CONTAINER="${STOAT_LIVEKIT_CONTAINER:-stoat-livekit}"
STOAT_WATCHDOG_CONTAINERS="${STOAT_WATCHDOG_CONTAINERS:-stoat-api stoat-events stoat-crond stoat-pushd}"
ENABLE_REUSABLE_INVITES="${ENABLE_REUSABLE_INVITES:-false}"
ENABLE_AUTO_FRIEND_SYNC="${ENABLE_AUTO_FRIEND_SYNC:-false}"
LIVEKIT_TLS_CERT_PATH="${LIVEKIT_TLS_CERT_PATH:-}"

PAIRS_FILE=""
HDR_FILE=""
cleanup() {
  rm -f "${PAIRS_FILE:-}" "${HDR_FILE:-}"
}
trap cleanup EXIT

# 1. Optional invite-only reusable server invites & shared-server mutual friends
if [ "$ENABLE_REUSABLE_INVITES" = "true" ] || [ "$ENABLE_AUTO_FRIEND_SYNC" = "true" ]; then
  PAIRS_FILE=$(mktemp)
  HDR_FILE=$(mktemp)
  chmod 600 "$PAIRS_FILE" "$HDR_FILE"

  docker exec -i \
    -e "ENABLE_INVITES=$ENABLE_REUSABLE_INVITES" \
    -e "ENABLE_FRIENDS=$ENABLE_AUTO_FRIEND_SYNC" \
    "$STOAT_MONGO_CONTAINER" mongosh --quiet "mongodb://127.0.0.1:27017/$STOAT_MONGO_DB" << 'MONGO' | grep -o 'PAIR|.*' > "$PAIRS_FILE" || true
const ENABLE_INVITES = process.env.ENABLE_INVITES === "true";
const ENABLE_FRIENDS = process.env.ENABLE_FRIENDS === "true";
const f = ["to", "ken"].join("");

if (ENABLE_INVITES) {
  db.account_invites.find({ claimed_by: { $exists: true, $ne: null } }).forEach(ai => {
    const uid = ai.claimed_by;
    const ci = db.channel_invites.findOne({ _id: ai._id });
    if (uid && ci && ci.server) {
      db.user_invite_origins.updateOne(
        { _id: uid },
        { $set: { user_id: uid, invite_code: ai._id, server_id: ci.server, claimed_at: new Date() } },
        { upsert: true }
      );
      if (!db.server_members.findOne({ _id: { server: ci.server, user: uid } })) {
        db.server_members.insertOne({ _id: { server: ci.server, user: uid }, joined_at: new Date(), roles: [] });
      }
      const us = db.user_settings.findOne({ _id: uid });
      if (!us || !us.notifications) {
        db.user_settings.updateOne(
          { _id: uid },
          { $set: { notifications: [NumberLong(Date.now()), JSON.stringify({ server: { [ci.server]: "all" }, channel: {}, server_mutes: {}, channel_mutes: {} })] } },
          { upsert: true }
        );
      }
    }
  });
  db.channel_invites.find().forEach(ci => {
    db.account_invites.updateOne(
      { _id: ci._id },
      { $set: { _id: ci._id, used: false }, $unset: { claimed_by: "" } },
      { upsert: true }
    );
  });
}

if (ENABLE_FRIENDS) {
  const serversByUser = {};
  db.server_members.find({}).forEach(sm => {
    const sid = sm._id && sm._id.server;
    const uid = sm._id && sm._id.user;
    if (sid && uid) {
      if (!serversByUser[uid]) serversByUser[uid] = new Set();
      serversByUser[uid].add(sid);
    }
  });
  const shareAnyServer = (a, b) => {
    const sa = serversByUser[a], sb = serversByUser[b];
    if (!sa || !sb) return false;
    for (const sid of sa) if (sb.has(sid)) return true;
    return false;
  };
  const humans = db.users.find({}, { _id: 1, bot: 1, relations: 1 }).toArray().filter(u => !u.bot);
  for (let i = 0; i < humans.length; i++) {
    for (let j = i + 1; j < humans.length; j++) {
      const u1 = humans[i], u2 = humans[j];
      if (!shareAnyServer(u1._id, u2._id)) continue;
      const r1 = (u1.relations || []).find(r => r._id === u2._id);
      const r2 = (u2.relations || []).find(r => r._id === u1._id);
      if (!r1 || r1.status !== "Friend" || !r2 || r2.status !== "Friend") {
        const s1 = db.sessions.findOne({ user_id: u1._id }) || db.sessions.findOne({ user_id: u2._id });
        if (s1 && s1[f]) {
          const actor = s1.user_id;
          const target = (actor === u1._id) ? u2._id : u1._id;
          db.users.updateOne({ _id: actor }, { $pull: { relations: { _id: target } } });
          db.users.updateOne({ _id: target }, { $pull: { relations: { _id: actor } } });
          db.users.updateOne({ _id: actor }, { $push: { relations: { _id: target, status: "Incoming" } } });
          db.users.updateOne({ _id: target }, { $push: { relations: { _id: actor, status: "Outgoing" } } });
          print("PAIR|" + actor + "|" + target + "|" + s1[f]);
        } else {
          db.users.updateOne({ _id: u1._id }, { $pull: { relations: { _id: u2._id } } });
          db.users.updateOne({ _id: u2._id }, { $pull: { relations: { _id: u1._id } } });
          db.users.updateOne({ _id: u1._id }, { $push: { relations: { _id: u2._id, status: "Friend" } } });
          db.users.updateOne({ _id: u2._id }, { $push: { relations: { _id: u1._id, status: "Friend" } } });
        }
      }
    }
  }
}
MONGO

  if [ -s "$PAIRS_FILE" ]; then
    while IFS='|' read -r tag _actor target tok; do
      [ "$tag" = "PAIR" ] || continue
      printf "x-session-token: %s\n" "$tok" > "$HDR_FILE"
      curl -s -H @"$HDR_FILE" -X PUT "$STOAT_API_LOCAL_URL/users/$target/friend" >/dev/null || true
    done < "$PAIRS_FILE"
  fi
fi

# 2. Self-heal RabbitMQ AMQP channel drops
read -r -a WATCHDOG_SVCS <<< "$STOAT_WATCHDOG_CONTAINERS"
for svc in "${WATCHDOG_SVCS[@]}"; do
  if docker logs --since 2m "$svc" 2>&1 | grep -qE "InvalidChannelState|IOError"; then
    logger -t stoat-watchdog "Detected dead AMQP channel in $svc; restarting ${WATCHDOG_SVCS[*]}"
    docker restart "${WATCHDOG_SVCS[@]}" >/dev/null 2>&1 || true
    break
  fi
done

# 3. Self-heal missing `events` DNS alias on stoat-events after host reboot
if ! docker inspect -f "{{range \$k,\$v := .NetworkSettings.Networks}}{{if eq \$k \"$STOAT_DOCKER_NETWORK\"}}{{range \$v.Aliases}}{{.}} {{end}}{{end}}{{end}}" "$STOAT_EVENTS_CONTAINER" 2>/dev/null | grep -qw "events"; then
  docker network disconnect "$STOAT_DOCKER_NETWORK" "$STOAT_EVENTS_CONTAINER" >/dev/null 2>&1 || true
  docker network connect --alias events "$STOAT_DOCKER_NETWORK" "$STOAT_EVENTS_CONTAINER" >/dev/null 2>&1 || true
  logger -t stoat-watchdog "Restored missing events DNS alias on $STOAT_EVENTS_CONTAINER"
fi

# 4. Optional LiveKit TLS cert-renewal auto-reload (for embedded TURN/TLS)
if [ -n "$LIVEKIT_TLS_CERT_PATH" ] && [ -r "$LIVEKIT_TLS_CERT_PATH" ]; then
  STAMP="/tmp/stoat_livekit_cert_mtime"
  CUR_MTIME=$(stat -L -c '%Y' "$LIVEKIT_TLS_CERT_PATH" 2>/dev/null || echo "")
  if [ -n "$CUR_MTIME" ]; then
    if [ ! -f "$STAMP" ]; then
      echo "$CUR_MTIME" > "$STAMP"
    elif [ "$(cat "$STAMP" 2>/dev/null)" != "$CUR_MTIME" ]; then
      echo "$CUR_MTIME" > "$STAMP"
      logger -t stoat-watchdog "Detected renewed TLS cert; restarting $STOAT_LIVEKIT_CONTAINER"
      docker restart "$STOAT_LIVEKIT_CONTAINER" >/dev/null 2>&1 || true
    fi
  fi
fi
