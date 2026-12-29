#!/usr/bin/env node
"use strict";

/**
 * Stoat Plus — "All Messages" & Voice-Join WebPush Relay
 *
 * Bridges Stoat's upstream push gap (TextChannel messages only notifying on
 * @mentions/DMs) by polling MongoDB for new messages and optional Valkey/Redis
 * voice channel joins, respecting each user's per-channel/per-server mute and
 * notification preferences, and publishing slim payloads to RabbitMQ.
 */

const { execFileSync } = require("child_process");
const fs = require("fs");

const BASE_URL = (process.env.STOAT_PUBLIC_URL || "").replace(/\/+$/, "");
if (!BASE_URL) {
  console.error("[stoat-push-relay] ERROR: STOAT_PUBLIC_URL is required (e.g. https://chat.example.com)");
  process.exit(1);
}

const DEFAULT_SERVER_ID = (process.env.STOAT_DEFAULT_SERVER_ID || "").trim();
const STATE_FILE = process.env.STOAT_STATE_FILE || "/tmp/stoat-push-relay-state.json";
const MONGO_CONTAINER = process.env.STOAT_MONGO_CONTAINER || "stoat-database";
const MONGO_DB = process.env.STOAT_MONGO_DB || "revolt";
const REDIS_CONTAINER = process.env.STOAT_REDIS_CONTAINER || "stoat-redis";
const RABBIT_CONTAINER = process.env.STOAT_RABBIT_CONTAINER || "stoat-rabbit";
const RABBIT_URL = (process.env.STOAT_RABBIT_URL || "").replace(/\/+$/, "");
const RABBIT_USER = process.env.STOAT_RABBIT_USER || "rabbituser";
const RABBIT_PASS = process.env.STOAT_RABBIT_PASS || "";
const RABBIT_EXCHANGE = process.env.STOAT_RABBIT_EXCHANGE || "revolt.notifications";
const RABBIT_ROUTING_KEY = process.env.STOAT_RABBIT_ROUTING_KEY || "notifications.origin.message-prd";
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

if (!RABBIT_PASS) {
  console.error("[stoat-push-relay] ERROR: STOAT_RABBIT_PASS is required");
  process.exit(1);
}

let voiceInitialized = false;
const activeVoiceMembers = new Map();
const voiceCooldownUntil = new Map();

function isContainerRunning(name) {
  try {
    const out = execFileSync("docker", [
      "inspect", "-f", "{{.State.Running}}", name
    ], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out === "true";
  } catch {
    return false;
  }
}

function getRabbitBaseUrl() {
  if (RABBIT_URL) return RABBIT_URL;
  try {
    const ip = execFileSync("docker", [
      "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", RABBIT_CONTAINER
    ], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return ip ? `http://${ip}:15672` : "";
  } catch {
    return "";
  }
}

function loadLastId() {
  try {
    const st = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return st.lastMessageId || "";
  } catch {
    return "";
  }
}

function saveLastId(id) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ lastMessageId: id, updatedAt: Date.now() }));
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

async function publishNotification(rabbitBaseUrl, msgPayload) {
  const pubBody = {
    properties: { content_type: "application/json", delivery_mode: 2 },
    routing_key: RABBIT_ROUTING_KEY,
    payload: JSON.stringify(msgPayload),
    payload_encoding: "string"
  };
  const exchangeEsc = encodeURIComponent(RABBIT_EXCHANGE);
  const res = await fetch(`${rabbitBaseUrl}/api/exchanges/%2F/${exchangeEsc}/publish`, {
    method: "POST",
    headers: {
      "Authorization": "Basic " + Buffer.from(`${RABBIT_USER}:${RABBIT_PASS}`).toString("base64"),
      "Content-Type": "application/json"
    },
    body: JSON.stringify(pubBody)
  });
  if (!res.ok) {
    throw new Error(`RabbitMQ publish HTTP ${res.status}`);
  }
}

function runMongoEval(script) {
  const raw = execFileSync("docker", [
    "exec", MONGO_CONTAINER, "mongosh", "--quiet", MONGO_DB, "--eval", script
  ], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (!raw) return null;
  return JSON.parse(raw.split("\n").pop());
}

async function tickVoiceJoins() {
  if (!ENABLE_VOICE_ALERTS) return;
  if (!isContainerRunning(REDIS_CONTAINER) || !isContainerRunning(MONGO_CONTAINER)) return;

  let keysRaw = "";
  try {
    keysRaw = execFileSync("docker", [
      "exec", REDIS_CONTAINER, "valkey-cli", "--raw", "KEYS", "vc_members:*"
    ], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return;
  }

  const keys = keysRaw ? keysRaw.split(/\r?\n/).map((k) => k.trim()).filter((k) => k.startsWith("vc_members:")) : [];
  const currentMap = new Map();

  for (const key of keys) {
    const chId = key.slice("vc_members:".length);
    if (!chId) continue;
    try {
      const memRaw = execFileSync("docker", [
        "exec", REDIS_CONTAINER, "valkey-cli", "--raw", "SMEMBERS", key
      ], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      const mems = memRaw ? memRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
      if (mems.length > 0) currentMap.set(chId, new Set(mems));
    } catch {}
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
  const rabbitBaseUrl = getRabbitBaseUrl();
  if (!rabbitBaseUrl) return;

  for (const ev of newStarts) {
    voiceCooldownUntil.set(ev.channelId, Date.now() + VOICE_COOLDOWN_MS);
    const q = `
      const ch = db.channels.findOne({_id: ${JSON.stringify(ev.channelId)}});
      const u = db.users.findOne({_id: ${JSON.stringify(ev.userId)}}, {_id:1, username:1, display_name:1, avatar:1, bot:1});
      if (!ch || !ch.server || !u) {
        print(JSON.stringify({ skip: true }));
      } else {
        const srv = db.servers.findOne({_id: ch.server}, {_id:1, name:1});
        const memberIds = [];
        db.server_members.find({"_id.server": ch.server}, {_id:1}).forEach(sm => {
          if (sm._id && sm._id.user) memberIds.push(sm._id.user);
        });
        const subUsers = new Set();
        db.sessions.find({ "subscription.endpoint": { $exists: true } }).forEach(s => {
          if (s.subscription && s.subscription.endpoint) subUsers.add(s.user_id);
        });
        const mutedByUser = {};
        db.user_settings.find({}).forEach(us => {
          try {
            if (us.notifications && us.notifications[1]) {
              mutedByUser[us._id] = JSON.parse(us.notifications[1]);
            }
          } catch {}
        });
        print(JSON.stringify({ ch, u, srvName: srv ? srv.name : "", memberIds, subUsers: Array.from(subUsers), mutedByUser }));
      }
    `;

    let data;
    try { data = runMongoEval(q); } catch { continue; }
    if (!data || data.skip || !data.ch || !data.u || data.u.bot) continue;

    const ch = data.ch;
    const srvId = ch.server;
    const authorName = data.u.display_name || data.u.username || "Someone";
    const iconUrl = (data.u.avatar && data.u.avatar._id)
      ? `${BASE_URL}/autumn/avatars/${data.u.avatar._id}`
      : DEFAULT_ICON_URL;
    const memberSet = new Set(data.memberIds || []);

    const recipients = (data.subUsers || []).filter((uid) => {
      if (uid === ev.userId || !memberSet.has(uid)) return false;
      const prefs = data.mutedByUser && data.mutedByUser[uid];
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

    const chName = ch.name || "voice";
    const channelLabel = "#" + chName + (data.srvName ? " · " + data.srvName : "");
    const bodyText = /party/i.test(chName)
      ? `Started ${chName} — tap to join!`
      : `Joined ${chName} — tap to hop in!`;

    const msgPayload = {
      notification: {
        author: authorName,
        icon: iconUrl,
        body: bodyText,
        tag: "voice-" + ch._id + "-" + Math.floor(Date.now() / 60000),
        timestamp: Math.floor(Date.now() / 1000),
        url: `${BASE_URL}/server/${srvId}/channel/${ch._id}`,
        channel: {
          channel_type: "TextChannel",
          _id: ch._id,
          server: srvId,
          name: channelLabel
        }
      },
      users: recipients
    };

    try {
      await publishNotification(rabbitBaseUrl, msgPayload);
      console.log("[push-relay] Sent voice-join alert for", authorName, "in", channelLabel, "to", recipients.length, "users");
    } catch (e) {
      console.error("[push-relay] Voice-join publish error:", e.message);
    }
  }
}

async function tick() {
  if (!isContainerRunning(MONGO_CONTAINER)) return;
  const rabbitBaseUrl = getRabbitBaseUrl();
  if (!rabbitBaseUrl) return;

  const lastId = loadLastId();
  const mongoQuery = `
    const lastId = ${JSON.stringify(lastId)};
    const latest = db.messages.find({}).sort({_id: -1}).limit(1).toArray();
    if (!latest.length) {
      print(JSON.stringify({ init: true, lastId: "" }));
    } else if (!lastId) {
      print(JSON.stringify({ init: true, lastId: latest[0]._id }));
    } else {
      const msgs = db.messages.find({ _id: { $gt: lastId } }).sort({ _id: 1 }).limit(15).toArray();
      if (!msgs.length) {
        print(JSON.stringify({ empty: true }));
      } else {
        const users = {};
        db.users.find({}, {_id:1, username:1, display_name:1, avatar:1, bot:1}).forEach(u => { users[u._id] = u; });
        const channels = {};
        db.channels.find({}).forEach(c => { channels[c._id] = c; });
        const servers = {};
        db.servers.find({}, {_id:1, name:1}).forEach(s => { servers[s._id] = s.name; });
        const serverMembers = {};
        db.server_members.find({}).forEach(sm => {
          const sid = sm._id && sm._id.server;
          const uid = sm._id && sm._id.user;
          if (sid && uid) {
            if (!serverMembers[sid]) serverMembers[sid] = [];
            serverMembers[sid].push(uid);
          }
        });
        const replyIds = [];
        msgs.forEach(m => {
          if (Array.isArray(m.replies)) {
            m.replies.forEach(r => {
              const rid = typeof r === "string" ? r : (r && r.id);
              if (rid) replyIds.push(rid);
            });
          }
        });
        const replyAuthors = {};
        if (replyIds.length) {
          db.messages.find({ _id: { $in: replyIds } }, { _id: 1, author: 1 }).forEach(rm => {
            if (rm._id && rm.author) replyAuthors[rm._id] = rm.author;
          });
        }
        const subUsers = new Set();
        db.sessions.find({ "subscription.endpoint": { $exists: true } }).forEach(s => {
          if (s.subscription && s.subscription.endpoint) subUsers.add(s.user_id);
        });
        const mutedByUser = {};
        db.user_settings.find({}).forEach(us => {
          try {
            if (us.notifications && us.notifications[1]) {
              mutedByUser[us._id] = JSON.parse(us.notifications[1]);
            }
          } catch {}
        });
        print(JSON.stringify({
          msgs,
          users,
          channels,
          servers,
          serverMembers,
          replyAuthors,
          subUsers: Array.from(subUsers),
          mutedByUser
        }));
      }
    }
  `;

  let data;
  try { data = runMongoEval(mongoQuery); } catch { return; }
  if (!data) return;

  if (data.init) {
    if (data.lastId) saveLastId(data.lastId);
    return;
  }
  if (data.empty || !Array.isArray(data.msgs) || !data.msgs.length) return;

  for (const m of data.msgs) {
    saveLastId(m._id);
    const ch = data.channels[m.channel];
    if (!ch) continue;
    const authorUser = data.users[m.author] || {};
    const authorName = (m.masquerade && m.masquerade.name) || authorUser.display_name || authorUser.username || "Stoat";
    const iconUrl = (authorUser.avatar && authorUser.avatar._id)
      ? `${BASE_URL}/autumn/avatars/${authorUser.avatar._id}`
      : DEFAULT_ICON_URL;

    let bodyText = (m.content || "").trim();
    if (!bodyText && Array.isArray(m.attachments) && m.attachments.length > 0) {
      bodyText = "Sent an attachment: " + (m.attachments[0].filename || "file");
    }
    if (!bodyText) continue;
    if (bodyText.length > 240) bodyText = bodyText.slice(0, 240) + "…";

    bodyText = bodyText.replace(/<@([0-9A-Z]{26})>/g, (_, uid) => {
      const u = data.users[uid];
      return "@" + (u ? (u.display_name || u.username) : "user");
    });

    const rawContent = m.content || "";
    const massMention = /@(everyone|online)\b/i.test(rawContent);
    const replyAuthorSet = new Set();
    if (Array.isArray(m.replies) && data.replyAuthors) {
      for (const r of m.replies) {
        const rid = typeof r === "string" ? r : (r && r.id);
        if (rid && data.replyAuthors[rid]) replyAuthorSet.add(data.replyAuthors[rid]);
      }
    }

    let recipients = [];
    if (ch.channel_type === "DirectMessage" || ch.channel_type === "Group") {
      const chRecips = Array.isArray(ch.recipients) ? ch.recipients : [];
      recipients = data.subUsers.filter((uid) => {
        if (uid === m.author || !chRecips.includes(uid)) return false;
        const prefs = data.mutedByUser[uid];
        const chPref = prefs && prefs.channel && prefs.channel[ch._id];
        if (chPref === "none" || chPref === "muted") return false;
        if (isMuted(prefs && prefs.channel_mutes && prefs.channel_mutes[ch._id])) return false;
        return true;
      });
    } else if (ch.channel_type === "TextChannel") {
      const srvId = ch.server || DEFAULT_SERVER_ID;
      if (!srvId) continue;
      const srvMemberSet = new Set((data.serverMembers && data.serverMembers[srvId]) || []);
      const isIgnoredBotChatter = Boolean(
        authorUser.bot && (IGNORE_BOT_CHANNELS.has(ch._id) || IGNORE_BOT_CHANNELS.has(ch.name || ""))
      );

      recipients = data.subUsers.filter((uid) => {
        if (uid === m.author || !srvMemberSet.has(uid)) return false;

        const isMentioned =
          (Array.isArray(m.mentions) && m.mentions.includes(uid)) ||
          rawContent.includes("<@" + uid + ">") ||
          massMention ||
          replyAuthorSet.has(uid);

        if (isIgnoredBotChatter) return isMentioned;

        const prefs = data.mutedByUser[uid];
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
    const srvName = (srvId && data.servers && data.servers[srvId]) || "";
    const channelLabel = "#" + (ch.name || "chat") + (srvName ? " · " + srvName : "");

    const slimChannel = ch.channel_type === "TextChannel"
      ? { channel_type: "TextChannel", _id: ch._id, server: srvId, name: channelLabel }
      : { channel_type: ch.channel_type, _id: ch._id, active: true, recipients: ch.recipients || [] };

    const url = ch.channel_type === "TextChannel"
      ? `${BASE_URL}/server/${srvId}/channel/${ch._id}`
      : `${BASE_URL}/channel/${ch._id}`;

    const msgPayload = {
      notification: {
        author: authorName,
        icon: iconUrl,
        body: bodyText,
        tag: m._id,
        timestamp: Math.floor(Date.now() / 1000),
        url,
        message: {
          _id: m._id,
          channel: m.channel,
          author: m.author,
          content: bodyText
        },
        channel: slimChannel
      },
      users: recipients
    };

    try {
      await publishNotification(rabbitBaseUrl, msgPayload);
      console.log("[push-relay] Sent push for msg", m._id, "in", channelLabel, "to", recipients.length, "users");
    } catch (e) {
      console.error("[push-relay] Publish error:", e.message);
    }
  }
}

async function main() {
  console.log("[stoat-push-relay] Watching messages + voice alerts (multi-server isolated, mention/mute-aware)...");
  while (true) {
    try {
      await tick();
      await tickVoiceJoins();
    } catch (e) {
      console.error("[push-relay] Loop error:", e.message);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

main();
