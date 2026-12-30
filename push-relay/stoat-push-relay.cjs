#!/usr/bin/env node
"use strict";

/**
 * Stoat Plus — "All Messages" & Voice-Join WebPush Relay
 *
 * Connects directly to MongoDB, Valkey/Redis (RESP over TCP), and RabbitMQ
 * Management HTTP API over the Docker network — zero docker.sock or shell exec.
 */

const fs = require("fs");
const net = require("net");
const { MongoClient } = require("mongodb");

const BASE_URL = (process.env.STOAT_PUBLIC_URL || "").replace(/\/+$/, "");
if (!BASE_URL) {
  console.error("[stoat-push-relay] ERROR: STOAT_PUBLIC_URL is required (e.g. https://chat.example.com)");
  process.exit(1);
}

const RABBIT_URL = (process.env.STOAT_RABBIT_URL || "http://stoat-rabbit:15672").replace(/\/+$/, "");
const RABBIT_USER = process.env.STOAT_RABBIT_USER || "rabbituser";
const RABBIT_PASS = process.env.STOAT_RABBIT_PASS || "";
if (!RABBIT_PASS) {
  console.error("[stoat-push-relay] ERROR: STOAT_RABBIT_PASS is required");
  process.exit(1);
}

const RABBIT_EXCHANGE = process.env.STOAT_RABBIT_EXCHANGE || "revolt.notifications";
const RABBIT_ROUTING_KEY = process.env.STOAT_RABBIT_ROUTING_KEY || "notifications.origin.message-prd";
const MONGO_URL = process.env.STOAT_MONGO_URL || "mongodb://stoat-database:27017";
const MONGO_DB = process.env.STOAT_MONGO_DB || "revolt";
const REDIS_HOST = process.env.STOAT_REDIS_HOST || "stoat-redis";
const REDIS_PORT = Math.max(1, parseInt(process.env.STOAT_REDIS_PORT || "6379", 10) || 6379);
const REDIS_PASSWORD = process.env.STOAT_REDIS_PASSWORD || "";
const DEFAULT_SERVER_ID = (process.env.STOAT_DEFAULT_SERVER_ID || "").trim();
const STATE_FILE = process.env.STOAT_STATE_FILE || "/data/stoat-push-relay-state.json";
const POLL_INTERVAL_MS = Math.max(500, parseInt(process.env.STOAT_POLL_INTERVAL_MS || "2000", 10) || 2000);
const ENABLE_VOICE_ALERTS = (process.env.STOAT_ENABLE_VOICE_ALERTS || "true").toLowerCase() !== "false";
const VOICE_COOLDOWN_MS = Math.max(1000, parseInt(process.env.STOAT_VOICE_COOLDOWN_MS || String(10 * 60 * 1000), 10) || 600000);
const IGNORE_BOT_CHANNELS = new Set(
  (process.env.STOAT_IGNORE_BOT_CHANNELS || "customization")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);
const DEFAULT_ICON_URL = process.env.STOAT_DEFAULT_ICON_URL || `${BASE_URL}/assets/web/android-chrome-192x192.png`;

let mongoClient = null;
let db = null;
let stopping = false;
let voiceInitialized = false;
const activeVoiceMembers = new Map();
const voiceCooldownUntil = new Map();

function loadLastId() {
  try {
    const st = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return typeof st.lastMessageId === "string" ? st.lastMessageId : "";
  } catch {
    return "";
  }
}

function saveLastId(id) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ lastMessageId: id, updatedAt: Date.now() }), { mode: 0o600 });
  } catch {}
}

function isMuted(val) {
  if (val === true) return true;
  if (typeof val === "number") return val > Date.now();
  if (typeof val === "string" && val !== "") {
    if (val === "forever") return true;
    const ts = Date.parse(val);
    return Number.isFinite(ts) && ts > Date.now();
  }
  return false;
}

// --- Minimal zero-dependency RESP2 client for Valkey/Redis TCP ---
function encodeResp(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const s = String(a);
    out += `$${Buffer.byteLength(s, "utf8")}\r\n${s}\r\n`;
  }
  return out;
}

function parseResp(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const type = String.fromCharCode(buf[offset]);
  const lineEnd = buf.indexOf("\r\n", offset + 1);
  if (lineEnd === -1) return null;
  const head = buf.slice(offset + 1, lineEnd).toString("utf8");
  const next = lineEnd + 2;

  if (type === "+" || type === ":") return { value: head, next };
  if (type === "-") return { error: new Error(head), next };
  if (type === "$") {
    const len = parseInt(head, 10);
    if (len < 0) return { value: null, next };
    if (next + len + 2 > buf.length) return null;
    return { value: buf.slice(next, next + len).toString("utf8"), next: next + len + 2 };
  }
  if (type === "*") {
    const count = parseInt(head, 10);
    if (count < 0) return { value: null, next };
    const arr = [];
    let cur = next;
    for (let i = 0; i < count; i++) {
      const parsed = parseResp(buf, cur);
      if (!parsed) return null;
      if (parsed.error) return parsed;
      arr.push(parsed.value);
      cur = parsed.next;
    }
    return { value: arr, next: cur };
  }
  return { error: new Error(`Unsupported RESP prefix: ${type}`), next: buf.length };
}

function redisCommandBatch(commands, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const allCmds = REDIS_PASSWORD ? [["AUTH", REDIS_PASSWORD], ...commands] : commands;
    const sock = net.createConnection({ host: REDIS_HOST, port: REDIS_PORT });
    let buffer = Buffer.alloc(0);
    const results = [];
    let done = false;

    const finish = (err, val) => {
      if (done) return;
      done = true;
      sock.destroy();
      if (err) reject(err);
      else resolve(val);
    };

    sock.setTimeout(timeoutMs, () => finish(new Error("Redis TCP timeout")));
    sock.on("error", (err) => finish(err));
    sock.on("connect", () => {
      for (const cmd of allCmds) sock.write(encodeResp(cmd));
    });
    sock.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (results.length < allCmds.length) {
        const parsed = parseResp(buffer, 0);
        if (!parsed) break;
        if (parsed.error) return finish(parsed.error);
        results.push(parsed.value);
        buffer = buffer.slice(parsed.next);
      }
      if (results.length === allCmds.length) {
        finish(null, REDIS_PASSWORD ? results.slice(1) : results);
      }
    });
  });
}

async function scanVoiceKeys() {
  const keys = new Set();
  let cursor = "0";
  for (let i = 0; i < 20; i++) {
    const [res] = await redisCommandBatch([["SCAN", cursor, "MATCH", "vc_members:*", "COUNT", "100"]]);
    if (!Array.isArray(res) || res.length < 2) break;
    cursor = String(res[0]);
    const batch = Array.isArray(res[1]) ? res[1] : [];
    for (const k of batch) {
      if (typeof k === "string" && k.startsWith("vc_members:")) keys.add(k);
    }
    if (cursor === "0") break;
  }
  return Array.from(keys);
}

async function publishNotification(msgPayload) {
  const pubBody = {
    properties: { content_type: "application/json", delivery_mode: 2 },
    routing_key: RABBIT_ROUTING_KEY,
    payload: JSON.stringify(msgPayload),
    payload_encoding: "string"
  };
  const exchangeEsc = encodeURIComponent(RABBIT_EXCHANGE);
  const res = await fetch(`${RABBIT_URL}/api/exchanges/%2F/${exchangeEsc}/publish`, {
    method: "POST",
    headers: {
      "Authorization": "Basic " + Buffer.from(`${RABBIT_USER}:${RABBIT_PASS}`).toString("base64"),
      "Content-Type": "application/json"
    },
    body: JSON.stringify(pubBody),
    signal: AbortSignal.timeout(5000)
  });
  if (!res.ok) {
    throw new Error(`RabbitMQ publish HTTP ${res.status}`);
  }
}

async function loadNotificationContext() {
  const [subSessions, settingsDocs] = await Promise.all([
    db.collection("sessions").find(
      { "subscription.endpoint": { $exists: true } },
      { projection: { user_id: 1, "subscription.endpoint": 1 } }
    ).toArray(),
    db.collection("user_settings").find({}, { projection: { _id: 1, notifications: 1 } }).toArray()
  ]);

  const subUsers = Array.from(
    new Set(subSessions.filter((s) => s.subscription && s.subscription.endpoint && s.user_id).map((s) => s.user_id))
  );
  const mutedByUser = {};
  for (const us of settingsDocs) {
    try {
      if (us.notifications && us.notifications[1]) {
        mutedByUser[us._id] = JSON.parse(us.notifications[1]);
      }
    } catch {}
  }
  return { subUsers, mutedByUser };
}

async function tickVoiceJoins() {
  if (!ENABLE_VOICE_ALERTS || !db) return;

  let keys;
  try {
    keys = await scanVoiceKeys();
  } catch {
    return;
  }

  const currentMap = new Map();
  if (keys.length > 0) {
    try {
      const memResults = await redisCommandBatch(keys.map((k) => ["SMEMBERS", k]));
      for (let i = 0; i < keys.length; i++) {
        const chId = keys[i].slice("vc_members:".length);
        const members = Array.isArray(memResults[i]) ? memResults[i].filter(Boolean) : [];
        if (chId && members.length > 0) currentMap.set(chId, new Set(members));
      }
    } catch {
      return;
    }
  }

  if (!voiceInitialized) {
    activeVoiceMembers.clear();
    for (const [k, v] of currentMap.entries()) activeVoiceMembers.set(k, v);
    voiceInitialized = true;
    return;
  }

  const newStarts = [];
  const now = Date.now();
  for (const [chId, members] of currentMap.entries()) {
    const prev = activeVoiceMembers.get(chId);
    const prevSize = prev ? prev.size : 0;
    if (prevSize === 0 && members.size > 0 && now >= (voiceCooldownUntil.get(chId) || 0)) {
      const firstUser = members.values().next().value;
      if (firstUser) newStarts.push({ channelId: chId, userId: firstUser });
    }
  }

  activeVoiceMembers.clear();
  for (const [k, v] of currentMap.entries()) activeVoiceMembers.set(k, v);
  if (!newStarts.length) return;

  const { subUsers, mutedByUser } = await loadNotificationContext();
  if (!subUsers.length) return;

  for (const ev of newStarts) {
    voiceCooldownUntil.set(ev.channelId, Date.now() + VOICE_COOLDOWN_MS);
    const [ch, u] = await Promise.all([
      db.collection("channels").findOne({ _id: ev.channelId }),
      db.collection("users").findOne(
        { _id: ev.userId },
        { projection: { _id: 1, username: 1, display_name: 1, avatar: 1, bot: 1 } }
      )
    ]);
    if (!ch || !ch.server || !u || u.bot) continue;

    const srvId = ch.server;
    const [srv, memberDocs] = await Promise.all([
      db.collection("servers").findOne({ _id: srvId }, { projection: { _id: 1, name: 1 } }),
      db.collection("server_members").find({ "_id.server": srvId }, { projection: { _id: 1 } }).toArray()
    ]);

    const memberSet = new Set(memberDocs.map((sm) => sm._id && sm._id.user).filter(Boolean));
    const recipients = subUsers.filter((uid) => {
      if (uid === ev.userId || !memberSet.has(uid)) return false;
      const prefs = mutedByUser[uid];
      const chPref = prefs && prefs.channel && prefs.channel[ch._id];
      const srvPref = prefs && prefs.server && prefs.server[srvId];
      const chMuted = isMuted(prefs && prefs.channel_mutes && prefs.channel_mutes[ch._id]);
      const srvMuted = isMuted(prefs && prefs.server_mutes && prefs.server_mutes[srvId]);

      if (chPref === "none" || chPref === "muted" || chPref === "mention") return false;
      if (chMuted) return false;
      if (!chPref && (srvPref === "none" || srvPref === "muted" || srvPref === "mention" || srvMuted)) return false;
      return true;
    });
    if (!recipients.length) continue;

    const authorName = u.display_name || u.username || "Someone";
    const iconUrl = (u.avatar && u.avatar._id) ? `${BASE_URL}/autumn/avatars/${u.avatar._id}` : DEFAULT_ICON_URL;
    const chName = ch.name || "voice";
    const channelLabel = "#" + chName + (srv && srv.name ? " · " + srv.name : "");
    const bodyText = /party/i.test(chName)
      ? `Started ${chName} — tap to join!`
      : `Joined ${chName} — tap to hop in!`;

    try {
      await publishNotification({
        notification: {
          author: authorName,
          icon: iconUrl,
          body: bodyText,
          tag: "voice-" + ch._id + "-" + Math.floor(Date.now() / 60000),
          timestamp: Math.floor(Date.now() / 1000),
          url: `${BASE_URL}/server/${srvId}/channel/${ch._id}`,
          channel: { channel_type: "TextChannel", _id: ch._id, server: srvId, name: channelLabel }
        },
        users: recipients
      });
      console.log("[push-relay] Sent voice-join alert for", authorName, "in", channelLabel, "to", recipients.length, "users");
    } catch (e) {
      console.error("[push-relay] Voice-join publish error:", e.message);
    }
  }
}

async function tickMessages() {
  if (!db) return;
  const lastId = loadLastId();
  if (!lastId) {
    const latest = await db.collection("messages").find({}, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).toArray();
    if (latest.length && latest[0]._id) saveLastId(latest[0]._id);
    return;
  }

  const msgs = await db.collection("messages").find({ _id: { $gt: lastId } }).sort({ _id: 1 }).limit(25).toArray();
  if (!msgs.length) return;

  const channelIds = Array.from(new Set(msgs.map((m) => m.channel).filter(Boolean)));
  const replyIds = [];
  for (const m of msgs) {
    if (Array.isArray(m.replies)) {
      for (const r of m.replies) {
        const rid = typeof r === "string" ? r : (r && r.id);
        if (rid) replyIds.push(rid);
      }
    }
  }

  const [channelDocs, replyDocs, notifCtx] = await Promise.all([
    db.collection("channels").find({ _id: { $in: channelIds } }).toArray(),
    replyIds.length
      ? db.collection("messages").find({ _id: { $in: replyIds } }, { projection: { _id: 1, author: 1 } }).toArray()
      : Promise.resolve([]),
    loadNotificationContext()
  ]);

  const channels = new Map(channelDocs.map((c) => [c._id, c]));
  const replyAuthors = new Map(replyDocs.map((rm) => [rm._id, rm.author]));
  const serverIds = Array.from(new Set(channelDocs.map((c) => c.server || DEFAULT_SERVER_ID).filter(Boolean)));

  const userIds = new Set();
  for (const m of msgs) {
    if (m.author) userIds.add(m.author);
    for (const match of String(m.content || "").matchAll(/<@([0-9A-Z]{26})>/g)) {
      userIds.add(match[1]);
    }
  }

  const [userDocs, serverDocs, memberDocs] = await Promise.all([
    userIds.size
      ? db.collection("users").find(
          { _id: { $in: Array.from(userIds) } },
          { projection: { _id: 1, username: 1, display_name: 1, avatar: 1, bot: 1 } }
        ).toArray()
      : Promise.resolve([]),
    serverIds.length
      ? db.collection("servers").find({ _id: { $in: serverIds } }, { projection: { _id: 1, name: 1 } }).toArray()
      : Promise.resolve([]),
    serverIds.length
      ? db.collection("server_members").find({ "_id.server": { $in: serverIds } }, { projection: { _id: 1 } }).toArray()
      : Promise.resolve([])
  ]);

  const users = new Map(userDocs.map((u) => [u._id, u]));
  const servers = new Map(serverDocs.map((s) => [s._id, s.name]));
  const serverMembers = new Map();
  for (const sm of memberDocs) {
    const sid = sm._id && sm._id.server;
    const uid = sm._id && sm._id.user;
    if (!sid || !uid) continue;
    if (!serverMembers.has(sid)) serverMembers.set(sid, new Set());
    serverMembers.get(sid).add(uid);
  }

  for (const m of msgs) {
    saveLastId(m._id);
    const ch = channels.get(m.channel);
    if (!ch) continue;
    const authorUser = users.get(m.author) || {};
    const authorName = (m.masquerade && m.masquerade.name) || authorUser.display_name || authorUser.username || "Stoat";
    const iconUrl = (authorUser.avatar && authorUser.avatar._id)
      ? `${BASE_URL}/autumn/avatars/${authorUser.avatar._id}`
      : DEFAULT_ICON_URL;

    let bodyText = String(m.content || "").trim();
    if (!bodyText && Array.isArray(m.attachments) && m.attachments.length > 0) {
      bodyText = "Sent an attachment: " + (m.attachments[0].filename || "file");
    }
    if (!bodyText) continue;
    if (bodyText.length > 240) bodyText = bodyText.slice(0, 240) + "…";

    bodyText = bodyText.replace(/<@([0-9A-Z]{26})>/g, (_, uid) => {
      const u = users.get(uid);
      return "@" + (u ? (u.display_name || u.username) : "user");
    });

    const rawContent = String(m.content || "");
    const massMention = /@(everyone|online)\b/i.test(rawContent);
    const replyAuthorSet = new Set();
    if (Array.isArray(m.replies)) {
      for (const r of m.replies) {
        const rid = typeof r === "string" ? r : (r && r.id);
        const rAuthor = rid ? replyAuthors.get(rid) : null;
        if (rAuthor) replyAuthorSet.add(rAuthor);
      }
    }

    let recipients = [];
    if (ch.channel_type === "DirectMessage" || ch.channel_type === "Group") {
      const chRecips = Array.isArray(ch.recipients) ? ch.recipients : [];
      recipients = notifCtx.subUsers.filter((uid) => {
        if (uid === m.author || !chRecips.includes(uid)) return false;
        const prefs = notifCtx.mutedByUser[uid];
        const chPref = prefs && prefs.channel && prefs.channel[ch._id];
        if (chPref === "none" || chPref === "muted") return false;
        if (isMuted(prefs && prefs.channel_mutes && prefs.channel_mutes[ch._id])) return false;
        return true;
      });
    } else if (ch.channel_type === "TextChannel") {
      const srvId = ch.server || DEFAULT_SERVER_ID;
      if (!srvId) continue;
      const srvMemberSet = serverMembers.get(srvId) || new Set();
      const isIgnoredBotChatter = Boolean(
        authorUser.bot && (IGNORE_BOT_CHANNELS.has(ch._id) || IGNORE_BOT_CHANNELS.has(ch.name || ""))
      );

      recipients = notifCtx.subUsers.filter((uid) => {
        if (uid === m.author || !srvMemberSet.has(uid)) return false;

        const isMentioned =
          (Array.isArray(m.mentions) && m.mentions.includes(uid)) ||
          rawContent.includes("<@" + uid + ">") ||
          massMention ||
          replyAuthorSet.has(uid);

        if (isIgnoredBotChatter) return isMentioned;

        const prefs = notifCtx.mutedByUser[uid];
        const chPref = prefs && prefs.channel && prefs.channel[ch._id];
        const srvPref = prefs && prefs.server && prefs.server[srvId];
        const chMuted = isMuted(prefs && prefs.channel_mutes && prefs.channel_mutes[ch._id]);
        const srvMuted = isMuted(prefs && prefs.server_mutes && prefs.server_mutes[srvId]);

        if (chPref === "none" || chPref === "muted") return false;
        if (chPref === "mention") return isMentioned;
        if (chPref === "all") return !chMuted || isMentioned;

        if (chMuted) return isMentioned;
        if (srvPref === "none" || srvPref === "muted") return false;
        if (srvPref === "mention" || srvMuted) return isMentioned;
        return true;
      });
    }

    if (!recipients.length) continue;

    const srvId = ch.server || DEFAULT_SERVER_ID;
    const srvName = (srvId && servers.get(srvId)) || "";
    const channelLabel = "#" + (ch.name || "chat") + (srvName ? " · " + srvName : "");
    const slimChannel = ch.channel_type === "TextChannel"
      ? { channel_type: "TextChannel", _id: ch._id, server: srvId, name: channelLabel }
      : { channel_type: ch.channel_type, _id: ch._id, active: true, recipients: ch.recipients || [] };
    const url = ch.channel_type === "TextChannel"
      ? `${BASE_URL}/server/${srvId}/channel/${ch._id}`
      : `${BASE_URL}/channel/${ch._id}`;

    try {
      await publishNotification({
        notification: {
          author: authorName,
          icon: iconUrl,
          body: bodyText,
          tag: m._id,
          timestamp: Math.floor(Date.now() / 1000),
          url,
          message: { _id: m._id, channel: m.channel, author: m.author, content: bodyText },
          channel: slimChannel
        },
        users: recipients
      });
      console.log("[push-relay] Sent push for msg", m._id, "in", channelLabel, "to", recipients.length, "users");
    } catch (e) {
      console.error("[push-relay] Publish error:", e.message);
    }
  }
}

async function main() {
  mongoClient = new MongoClient(MONGO_URL, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 5
  });
  await mongoClient.connect();
  db = mongoClient.db(MONGO_DB);
  console.log("[stoat-push-relay] Connected directly to MongoDB (no docker.sock). Watching messages + voice alerts...");

  while (!stopping) {
    try {
      await tickMessages();
      await tickVoiceJoins();
    } catch (e) {
      console.error("[push-relay] Loop error:", e.message);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

async function shutdown() {
  stopping = true;
  if (mongoClient) {
    try { await mongoClient.close(); } catch {}
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

main().catch((err) => {
  console.error("[stoat-push-relay] Fatal:", err.message);
  process.exit(1);
});
