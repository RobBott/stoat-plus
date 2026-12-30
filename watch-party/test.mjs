#!/usr/bin/env node
import http from "node:http";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, "server.mjs");

// Start mock Stoat API verifying x-session-token
const mockApi = http.createServer((req, res) => {
  if (req.url === "/users/@me" && req.headers["x-session-token"] === "valid-token") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ _id: "u1", username: "Alice", display_name: "Alice" }));
    return;
  }
  res.writeHead(401, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Unauthorized" }));
});
await new Promise((r) => mockApi.listen(0, "127.0.0.1", r));
const mockPort = mockApi.address().port;

async function startWatchParty(extraEnv = {}) {
  const srv = spawn("node", [serverPath], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "0",
      STOAT_API_URL: `http://127.0.0.1:${mockPort}`,
      STOAT_AUTH_REQUIRED: "true",
      ...extraEnv
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const baseUrl = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Watch Party start timeout")), 5000);
    let out = "";
    srv.stdout.on("data", (d) => {
      out += d.toString();
      const m = out.match(/Listening on (http:\/\/[^\s]+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    srv.stderr.on("data", (d) => process.stderr.write(d));
    srv.on("exit", (code) => { clearTimeout(t); reject(new Error(`Exited ${code}`)); });
  });
  return { srv, baseUrl };
}

try {
  // Suite 1: Auth enforcement, isolation, URL blocking, queue
  const s1 = await startWatchParty({ PORT: "14801", RATE_LIMIT_PER_MIN: "50" });
  try {
    const base = s1.baseUrl;
    const h = await fetch(`${base}/health`);
    assert.equal(h.status, 200);
    assert.equal(h.headers.get("x-content-type-options"), "nosniff");
    const hj = await h.json();
    assert.equal(hj.ok, true);
    assert.equal(hj.authRequired, true);

    assert.equal((await fetch(`${base}/watch-party/health`)).status, 200);

    // Unauthenticated POST -> 401
    const unauth = await fetch(`${base}/api/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room: "room-a", url: "https://example.com/demo.mp4" })
    });
    assert.equal(unauth.status, 401);

    // Invalid token -> 401
    const badTok = await fetch(`${base}/api/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": "nope" },
      body: JSON.stringify({ room: "room-a", url: "https://example.com/demo.mp4" })
    });
    assert.equal(badTok.status, 401);

    const authHeaders = { "Content-Type": "application/json", "x-session-token": "valid-token" };

    // Load room-a (MP4) & room-b (YouTube)
    const la = await (await fetch(`${base}/api/load`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "room-a", url: "https://example.com/demo.mp4", title: "Demo MP4" })
    })).json();
    assert.equal(la.type, "mp4");
    assert.equal(la.updatedBy, "Alice");

    const lb = await (await fetch(`${base}/api/load`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "room-b", url: "https://youtu.be/dQw4w9WgXcQ" })
    })).json();
    assert.equal(lb.type, "youtube");

    // Verify room isolation
    const checkA = await (await fetch(`${base}/api/state?room=room-a`)).json();
    assert.equal(checkA.url, "https://example.com/demo.mp4");

    // Control: pause, play, seek
    const paused = await (await fetch(`${base}/api/control`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "room-a", action: "pause", positionSec: 42.5 })
    })).json();
    assert.equal(paused.paused, true);
    assert.equal(paused.positionSec, 42.5);

    const sought = await (await fetch(`${base}/api/control`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "room-a", action: "seek", positionSec: 90 })
    })).json();
    assert.equal(sought.positionSec, 90);

    // Queue add + next (HLS)
    const qa = await (await fetch(`${base}/api/queue`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "room-a", action: "add", url: "https://example.com/live.m3u8", title: "Stream 2" })
    })).json();
    assert.equal(qa.queue.length, 1);
    assert.equal(qa.queue[0].type, "hls");

    const nx = await (await fetch(`${base}/api/control`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "room-a", action: "next" })
    })).json();
    assert.equal(nx.title, "Stream 2");
    assert.equal(nx.seq, 2);

    // Reject dangerous / private / loopback URLs
    for (const badUrl of [
      "javascript:alert(1)",
      "http://127.0.0.1/internal.mp4",
      "http://localhost:8080/secret.mp4",
      "http://169.254.169.254/latest/meta-data/",
      "https://user:pass@example.com/video.mp4"
    ]) {
      const r = await fetch(`${base}/api/load`, {
        method: "POST", headers: authHeaders,
        body: JSON.stringify({ room: "room-a", url: badUrl })
      });
      assert.equal(r.status, 400, `Expected 400 for ${badUrl}, got ${r.status}`);
    }
  } finally {
    s1.srv.kill("SIGTERM");
  }

  // Suite 2: Rate limiting
  const s2 = await startWatchParty({ PORT: "14802", RATE_LIMIT_PER_MIN: "3" });
  try {
    const base = s2.baseUrl;
    const authHeaders = { "Content-Type": "application/json", "x-session-token": "valid-token" };
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${base}/api/load`, {
        method: "POST", headers: authHeaders,
        body: JSON.stringify({ room: "rl", url: "https://example.com/a.mp4" })
      });
      assert.equal(r.status, 200);
    }
    const r4 = await fetch(`${base}/api/load`, {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ room: "rl", url: "https://example.com/a.mp4" })
    });
    assert.equal(r4.status, 429);
    assert.ok(r4.headers.get("retry-after"));
  } finally {
    s2.srv.kill("SIGTERM");
  }

  console.log("PASS: all Watch Party security & functional tests succeeded");
} finally {
  mockApi.close();
}
