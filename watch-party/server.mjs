#!/usr/bin/env node
/**
 * Stoat Plus — Generic Watch Party Room Sync Server
 *
 * Pure Node.js (zero npm dependencies). Provides isolated per-room play/pause/
 * seek/queue synchronization for direct MP4/WebM URLs, HLS (.m3u8) streams,
 * and YouTube links. Media is loaded directly by clients (never proxied).
 */

import http from "node:http";
import crypto from "node:crypto";

const PORT = parseInt(process.env.PORT || "14720", 10) || 14720;
const HOST = process.env.HOST || "0.0.0.0";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const STOAT_API_URL = (process.env.STOAT_API_URL || "").replace(/\/+$/, "");
const STOAT_AUTH_REQUIRED = (process.env.STOAT_AUTH_REQUIRED || "false").toLowerCase() === "true";
const MAX_BODY_BYTES = 32 * 1024;
const MAX_QUEUE_LEN = 50;
const AUTH_CACHE_TTL_MS = 60_000;

const rooms = new Map();
const tokenCache = new Map();

function sanitizeRoomId(raw) {
  const cleaned = String(raw || "default").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned || "default";
}

function getOrCreateRoom(roomId) {
  const id = sanitizeRoomId(roomId);
  let room = rooms.get(id);
  if (!room) {
    room = {
      room: id,
      active: false,
      url: "",
      type: "",
      title: "",
      paused: true,
      positionSec: 0,
      updatedAtMs: Date.now(),
      updatedBy: "",
      seq: 0,
      queue: []
    };
    rooms.set(id, room);
  }
  return room;
}

function computePositionSec(room, nowMs) {
  if (!room.active) return 0;
  if (room.paused) return Math.max(0, room.positionSec);
  const elapsed = Math.max(0, (nowMs - room.updatedAtMs) / 1000);
  return Math.max(0, room.positionSec + elapsed);
}

function serializeRoom(room) {
  const nowMs = Date.now();
  return {
    ok: true,
    room: room.room,
    active: room.active,
    url: room.url,
    type: room.type,
    title: room.title,
    paused: room.paused,
    positionSec: Number(computePositionSec(room, nowMs).toFixed(3)),
    updatedAtMs: room.updatedAtMs,
    updatedBy: room.updatedBy,
    seq: room.seq,
    queue: room.queue,
    serverTimeMs: nowMs
  };
}

function parseMediaUrl(rawUrl) {
  if (typeof rawUrl !== "string") return { error: "URL is required" };
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return { error: "Invalid URL length" };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: "Malformed URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: "Only http:// and https:// URLs are allowed" };
  }

  const host = parsed.hostname.toLowerCase();
  const pathLower = parsed.pathname.toLowerCase();

  let type = "mp4";
  let youtubeId = "";
  if (host === "youtu.be") {
    youtubeId = parsed.pathname.replace(/^\/+/, "").split("/")[0] || "";
  } else if (
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "www.youtube-nocookie.com"
  ) {
    if (parsed.searchParams.has("v")) {
      youtubeId = parsed.searchParams.get("v") || "";
    } else if (pathLower.startsWith("/embed/")) {
      youtubeId = parsed.pathname.slice("/embed/".length).split("/")[0] || "";
    } else if (pathLower.startsWith("/shorts/")) {
      youtubeId = parsed.pathname.slice("/shorts/".length).split("/")[0] || "";
    } else if (pathLower.startsWith("/live/")) {
      youtubeId = parsed.pathname.slice("/live/".length).split("/")[0] || "";
    }
  }

  if (youtubeId && /^[a-zA-Z0-9_-]{6,20}$/.test(youtubeId)) {
    type = "youtube";
  } else if (pathLower.endsWith(".m3u8") || parsed.search.toLowerCase().includes(".m3u8")) {
    type = "hls";
  }

  const defaultTitle = type === "youtube"
    ? `YouTube (${youtubeId})`
    : decodeURIComponent((parsed.pathname.split("/").pop() || host)).slice(0, 120);

  return { url: parsed.toString(), type, youtubeId, defaultTitle };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Headers": "Content-Type, x-session-token",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

async function resolveAuthUser(req, fallbackName) {
  const token = String(req.headers["x-session-token"] || "").trim();
  if (token && STOAT_API_URL) {
    const cached = tokenCache.get(token);
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: true, user: cached.user };
    }
    try {
      const r = await fetch(`${STOAT_API_URL}/users/@me`, {
        headers: { "x-session-token": token },
        signal: AbortSignal.timeout(4000)
      });
      if (r.ok) {
        const u = await r.json();
        const name = String(u.display_name || u.username || "Member").slice(0, 64);
        tokenCache.set(token, { user: name, expiresAt: Date.now() + AUTH_CACHE_TTL_MS });
        if (tokenCache.size > 500) {
          const oldest = tokenCache.keys().next().value;
          if (oldest) tokenCache.delete(oldest);
        }
        return { ok: true, user: name };
      }
    } catch {}
  }

  if (STOAT_AUTH_REQUIRED) {
    return { ok: false, error: "Valid Stoat x-session-token required" };
  }
  const safeName = String(fallbackName || "Guest").trim().slice(0, 64) || "Guest";
  return { ok: true, user: safeName };
}

function normalizePath(pathname) {
  if (pathname === "/watch-party") return "/";
  if (pathname.startsWith("/watch-party/")) {
    return pathname.slice("/watch-party".length);
  }
  return pathname;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Content-Type, x-session-token",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
    });
    res.end();
    return;
  }

  let reqUrl;
  try {
    reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    sendJson(res, 400, { ok: false, error: "Invalid request URL" });
    return;
  }

  const path = normalizePath(reqUrl.pathname);

  if (req.method === "GET" && path === "/health") {
    sendJson(res, 200, { ok: true, rooms: rooms.size, authRequired: STOAT_AUTH_REQUIRED });
    return;
  }

  if (req.method === "GET" && path === "/api/state") {
    const room = getOrCreateRoom(reqUrl.searchParams.get("room"));
    sendJson(res, 200, serializeRoom(room));
    return;
  }

  if (req.method === "POST" && (path === "/api/load" || path === "/api/control" || path === "/api/queue")) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      sendJson(res, e.message === "BODY_TOO_LARGE" ? 413 : 400, { ok: false, error: e.message });
      return;
    }

    const auth = await resolveAuthUser(req, body.user);
    if (!auth.ok) {
      sendJson(res, 401, { ok: false, error: auth.error });
      return;
    }

    const room = getOrCreateRoom(body.room);
    const nowMs = Date.now();

    if (path === "/api/load") {
      const parsed = parseMediaUrl(body.url);
      if (parsed.error) {
        sendJson(res, 400, { ok: false, error: parsed.error });
        return;
      }
      room.active = true;
      room.url = parsed.url;
      room.type = parsed.type;
      room.title = String(body.title || parsed.defaultTitle).trim().slice(0, 140) || parsed.defaultTitle;
      room.paused = Boolean(body.paused);
      room.positionSec = Math.max(0, Number(body.positionSec) || 0);
      room.updatedAtMs = nowMs;
      room.updatedBy = auth.user;
      room.seq += 1;
      sendJson(res, 200, serializeRoom(room));
      return;
    }

    if (path === "/api/control") {
      const action = String(body.action || "").toLowerCase();
      if (action === "play") {
        if (!room.active) {
          sendJson(res, 400, { ok: false, error: "Nothing is currently loaded" });
          return;
        }
        room.positionSec = Number.isFinite(Number(body.positionSec))
          ? Math.max(0, Number(body.positionSec))
          : computePositionSec(room, nowMs);
        room.paused = false;
        room.updatedAtMs = nowMs;
        room.updatedBy = auth.user;
      } else if (action === "pause") {
        if (!room.active) {
          sendJson(res, 400, { ok: false, error: "Nothing is currently loaded" });
          return;
        }
        room.positionSec = Number.isFinite(Number(body.positionSec))
          ? Math.max(0, Number(body.positionSec))
          : computePositionSec(room, nowMs);
        room.paused = true;
        room.updatedAtMs = nowMs;
        room.updatedBy = auth.user;
      } else if (action === "seek") {
        if (!room.active) {
          sendJson(res, 400, { ok: false, error: "Nothing is currently loaded" });
          return;
        }
        const pos = Number(body.positionSec);
        if (!Number.isFinite(pos) || pos < 0) {
          sendJson(res, 400, { ok: false, error: "Invalid positionSec" });
          return;
        }
        room.positionSec = pos;
        room.updatedAtMs = nowMs;
        room.updatedBy = auth.user;
      } else if (action === "stop") {
        room.active = false;
        room.url = "";
        room.type = "";
        room.title = "";
        room.paused = true;
        room.positionSec = 0;
        room.updatedAtMs = nowMs;
        room.updatedBy = auth.user;
        room.seq += 1;
      } else if (action === "next") {
        const nextItem = room.queue.shift();
        if (nextItem) {
          room.active = true;
          room.url = nextItem.url;
          room.type = nextItem.type;
          room.title = nextItem.title;
          room.paused = false;
          room.positionSec = 0;
        } else {
          room.active = false;
          room.url = "";
          room.type = "";
          room.title = "";
          room.paused = true;
          room.positionSec = 0;
        }
        room.updatedAtMs = nowMs;
        room.updatedBy = auth.user;
        room.seq += 1;
      } else {
        sendJson(res, 400, { ok: false, error: "Unknown action" });
        return;
      }
      sendJson(res, 200, serializeRoom(room));
      return;
    }

    if (path === "/api/queue") {
      const action = String(body.action || "").toLowerCase();
      if (action === "add") {
        if (room.queue.length >= MAX_QUEUE_LEN) {
          sendJson(res, 400, { ok: false, error: `Queue limit reached (${MAX_QUEUE_LEN})` });
          return;
        }
        const parsed = parseMediaUrl(body.url);
        if (parsed.error) {
          sendJson(res, 400, { ok: false, error: parsed.error });
          return;
        }
        const item = {
          id: crypto.randomBytes(6).toString("hex"),
          url: parsed.url,
          type: parsed.type,
          title: String(body.title || parsed.defaultTitle).trim().slice(0, 140) || parsed.defaultTitle,
          addedBy: auth.user
        };
        room.queue.push(item);
      } else if (action === "remove") {
        const targetId = String(body.id || "");
        room.queue = room.queue.filter((it) => it.id !== targetId);
      } else if (action === "clear") {
        room.queue = [];
      } else {
        sendJson(res, 400, { ok: false, error: "Unknown queue action" });
        return;
      }
      sendJson(res, 200, serializeRoom(room));
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(PORT, HOST, () => {
  console.log(`[stoat-watch-party] Listening on http://${HOST}:${PORT} (authRequired=${STOAT_AUTH_REQUIRED})`);
});
