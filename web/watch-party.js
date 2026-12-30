(function () {
  "use strict";
  if (window.__stoatWatchPartyLoaded) return;
  window.__stoatWatchPartyLoaded = true;

  const CFG = window.STOAT_PLUS_CONFIG || {};
  const API_BASE = String(CFG.watchPartyApiBase || "/watch-party/api").replace(/\/+$/, "");
  const HLS_JS_URL = CFG.hlsJsUrl || "https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js";
  const DRIFT_THRESHOLD_SEC = 2.5;
  const POLL_MS = 2000;

  let activeRoom = "";
  let activeLabel = "";
  let activeSeq = -1;
  let pollTimer = null;
  let hlsInstance = null;
  let suppressVideoEvents = false;
  let hlsScriptPromise = null;

  function getAuthToken() {
    try {
      const raw = localStorage.getItem("auth");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.session && parsed.session.token) return parsed.session.token;
        if (parsed && parsed.token) return parsed.token;
      }
    } catch {}
    return "";
  }

  function formatSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  }

  function extractYouTubeId(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      if (host === "youtu.be") return u.pathname.replace(/^\/+/, "").split("/")[0] || "";
      if (u.searchParams.has("v")) return u.searchParams.get("v") || "";
      const m = u.pathname.match(/\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{6,20})/);
      return m ? m[1] : "";
    } catch {
      return "";
    }
  }

  function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsScriptPromise) return hlsScriptPromise;
    hlsScriptPromise = new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = HLS_JS_URL;
      s.onload = () => resolve(window.Hls || null);
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
    return hlsScriptPromise;
  }

  function destroyHls() {
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch {}
      hlsInstance = null;
    }
  }

  function ensureStyles() {
    if (document.getElementById("stoat-wp-styles")) return;
    const st = document.createElement("style");
    st.id = "stoat-wp-styles";
    st.textContent = [
      "#stoat-watch-party-modal{position:fixed;inset:0;z-index:2147483640;background:rgba(4,6,14,0.84);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif;color:#f1f5f9;}",
      ".stoat-wp-shell{width:min(960px,98vw);max-height:94vh;background:#0d111a;border:1px solid rgba(148,163,184,0.22);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 24px 70px rgba(0,0,0,0.82);}",
      ".stoat-wp-hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:rgba(255,255,255,0.03);border-bottom:1px solid rgba(148,163,184,0.14);}",
      ".stoat-wp-titlewrap{display:flex;align-items:center;gap:8px;min-width:0;font-size:14px;font-weight:700;}",
      ".stoat-wp-badge{font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;letter-spacing:.04em;text-transform:uppercase;background:rgba(148,163,184,0.2);color:#cbd5e1;}",
      ".stoat-wp-badge.live{background:rgba(16,185,129,0.2);color:#6ee7b7;}",
      ".stoat-wp-badge.paused{background:rgba(245,158,11,0.2);color:#fde68a;}",
      ".stoat-wp-stage{position:relative;width:100%;aspect-ratio:16/9;background:#000;display:flex;align-items:center;justify-content:center;}",
      ".stoat-wp-stage video,.stoat-wp-stage iframe{width:100%;height:100%;border:0;background:#000;display:block;}",
      ".stoat-wp-empty{padding:24px;text-align:center;color:#94a3b8;font-size:13.5px;max-width:420px;line-height:1.5;}",
      ".stoat-wp-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid rgba(148,163,184,0.14);background:rgba(255,255,255,0.02);}",
      ".stoat-wp-btn{padding:6px 11px;border-radius:8px;border:1px solid rgba(148,163,184,0.24);background:rgba(255,255,255,0.06);color:#f1f5f9;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;}",
      ".stoat-wp-btn:hover{background:rgba(255,255,255,0.12);}",
      ".stoat-wp-btn.primary{background:#38bdf8;color:#06121f;border-color:transparent;}",
      ".stoat-wp-btn.danger{color:#fca5a5;border-color:rgba(239,68,68,0.35);}",
      ".stoat-wp-input{flex:1;min-width:170px;background:#141a28;color:#f1f5f9;border:1px solid rgba(148,163,184,0.25);border-radius:8px;padding:7px 10px;font-size:12.5px;outline:none;}",
      ".stoat-wp-input.title{flex:0.6;min-width:120px;}",
      ".stoat-wp-queue{max-height:150px;overflow-y:auto;padding:8px 14px 12px;border-top:1px solid rgba(148,163,184,0.12);display:flex;flex-direction:column;gap:6px;}",
      ".stoat-wp-qitem{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:8px;background:rgba(255,255,255,0.04);font-size:12px;}",
      ".stoat-wp-toast{font-size:12px;color:#cbd5e1;margin-left:auto;}"
    ].join("\n");
    document.head.appendChild(st);
  }

  async function apiGetState(room) {
    const res = await fetch(`${API_BASE}/state?room=${encodeURIComponent(room)}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, payload) {
    const headers = { "Content-Type": "application/json" };
    const tok = getAuthToken();
    if (tok) headers["x-session-token"] = tok;
    const res = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) throw new Error("Sign in to Stoat to control Watch Party");
      if (res.status === 429) throw new Error("Too many requests — slow down a moment");
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function showToast(msg) {
    const el = document.getElementById("stoat-wp-toast");
    if (el) el.textContent = msg;
  }

  function renderQueue(queue) {
    const wrap = document.getElementById("stoat-wp-queue");
    if (!wrap) return;
    if (!Array.isArray(queue) || queue.length === 0) {
      wrap.style.display = "none";
      wrap.innerHTML = "";
      return;
    }
    wrap.style.display = "flex";
    wrap.innerHTML = "";
    const hdr = document.createElement("div");
    hdr.style.cssText = "font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.05em;";
    hdr.textContent = `Up Next (${queue.length})`;
    wrap.appendChild(hdr);
    for (const item of queue) {
      const row = document.createElement("div");
      row.className = "stoat-wp-qitem";
      const label = document.createElement("span");
      label.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;";
      label.textContent = `[${String(item.type || "mp4").toUpperCase()}] ${item.title || item.url}`;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "stoat-wp-btn danger";
      rm.textContent = "Remove";
      rm.onclick = async () => {
        try {
          const st = await apiPost("/queue", { room: activeRoom, action: "remove", id: item.id });
          applyState(st);
        } catch (e) { showToast(`Error: ${e.message}`); }
      };
      row.appendChild(label);
      row.appendChild(rm);
      wrap.appendChild(row);
    }
  }

  async function mountMedia(st) {
    const stage = document.getElementById("stoat-wp-stage");
    if (!stage) return;
    destroyHls();
    stage.innerHTML = "";

    if (!st.active || !st.url) {
      const empty = document.createElement("div");
      empty.className = "stoat-wp-empty";
      empty.textContent = "Nothing is playing in this room yet. Paste a direct MP4/WebM URL, HLS (.m3u8) stream, or YouTube link below to start watching together.";
      stage.appendChild(empty);
      return;
    }

    if (st.type === "youtube") {
      const ytId = extractYouTubeId(st.url);
      if (!ytId) {
        stage.textContent = "Invalid YouTube URL";
        return;
      }
      const start = Math.max(0, Math.floor(Number(st.positionSec) || 0));
      const iframe = document.createElement("iframe");
      iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytId)}?start=${start}&autoplay=${st.paused ? 0 : 1}&enablejsapi=1&rel=0`;
      iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      iframe.allowFullscreen = true;
      stage.appendChild(iframe);
      return;
    }

    const video = document.createElement("video");
    video.id = "stoat-wp-video";
    video.controls = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    stage.appendChild(video);

    video.addEventListener("play", () => {
      if (suppressVideoEvents) return;
      apiPost("/control", { room: activeRoom, action: "play", positionSec: video.currentTime }).then(applyState).catch(() => {});
    });
    video.addEventListener("pause", () => {
      if (suppressVideoEvents || video.ended) return;
      apiPost("/control", { room: activeRoom, action: "pause", positionSec: video.currentTime }).then(applyState).catch(() => {});
    });
    video.addEventListener("seeked", () => {
      if (suppressVideoEvents) return;
      apiPost("/control", { room: activeRoom, action: "seek", positionSec: video.currentTime }).then(applyState).catch(() => {});
    });

    const targetPos = Math.max(0, Number(st.positionSec) || 0);
    const seekOnReady = () => {
      suppressVideoEvents = true;
      try { if (targetPos > 0.5) video.currentTime = targetPos; } catch {}
      if (!st.paused) {
        video.play().catch(() => showToast("Tap play to start audio/video"));
      }
      setTimeout(() => { suppressVideoEvents = false; }, 350);
    };

    if (st.type === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
      const Hls = await loadHlsJs();
      if (Hls && Hls.isSupported()) {
        hlsInstance = new Hls();
        hlsInstance.loadSource(st.url);
        hlsInstance.attachMedia(video);
        hlsInstance.on(Hls.Events.MANIFEST_PARSED, seekOnReady);
        return;
      }
    }

    video.src = st.url;
    video.addEventListener("loadedmetadata", seekOnReady, { once: true });
  }

  function applyState(st) {
    if (!st || !st.ok) return;

    const badge = document.getElementById("stoat-wp-badge");
    const titleEl = document.getElementById("stoat-wp-title");
    const timeEl = document.getElementById("stoat-wp-time");
    if (badge) {
      badge.className = "stoat-wp-badge" + (st.active ? (st.paused ? " paused" : " live") : "");
      badge.textContent = st.active ? (st.paused ? "PAUSED" : "SYNCED") : "IDLE";
    }
    if (titleEl) {
      titleEl.textContent = st.active ? st.title : (activeLabel || "Watch Party");
    }
    if (timeEl) {
      timeEl.textContent = st.active ? `${formatSec(st.positionSec)}${st.updatedBy ? " · " + st.updatedBy : ""}` : "";
    }

    renderQueue(st.queue || []);

    if (st.seq !== activeSeq) {
      activeSeq = st.seq;
      mountMedia(st);
      return;
    }

    const video = document.getElementById("stoat-wp-video");
    if (video && st.active && st.type !== "youtube") {
      suppressVideoEvents = true;
      const drift = Math.abs((video.currentTime || 0) - (Number(st.positionSec) || 0));
      if (drift > DRIFT_THRESHOLD_SEC && video.readyState >= 2) {
        try { video.currentTime = Number(st.positionSec) || 0; } catch {}
      }
      if (st.paused && !video.paused) video.pause();
      else if (!st.paused && video.paused) video.play().catch(() => {});
      setTimeout(() => { suppressVideoEvents = false; }, 250);
    }
  }

  async function pollOnce() {
    if (!activeRoom) return;
    try {
      const st = await apiGetState(activeRoom);
      applyState(st);
    } catch (e) {
      showToast(`Sync offline (${e.message})`);
    }
  }

  function closeModal() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    destroyHls();
    activeRoom = "";
    activeSeq = -1;
    const m = document.getElementById("stoat-watch-party-modal");
    if (m) m.remove();
  }

  function openModal(roomId, roomLabel) {
    ensureStyles();
    closeModal();
    activeRoom = String(roomId || "default").trim() || "default";
    activeLabel = roomLabel ? `${roomLabel} — Watch Party` : "Watch Party";
    activeSeq = -1;

    const modal = document.createElement("div");
    modal.id = "stoat-watch-party-modal";
    modal.dataset.room = activeRoom;
    modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

    modal.innerHTML = [
      '<div class="stoat-wp-shell" role="dialog" aria-modal="true" aria-label="Watch Party">',
      '  <div class="stoat-wp-hdr">',
      '    <div class="stoat-wp-titlewrap">',
      '      <span id="stoat-wp-badge" class="stoat-wp-badge">IDLE</span>',
      '      <span id="stoat-wp-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Watch Party</span>',
      '      <span id="stoat-wp-time" style="font-size:11.5px;font-weight:500;color:#94a3b8;white-space:nowrap;"></span>',
      '    </div>',
      '    <div style="display:flex;gap:6px;align-items:center;">',
      '      <button type="button" class="stoat-wp-btn" id="stoat-wp-sync">Sync</button>',
      '      <button type="button" class="stoat-wp-btn" id="stoat-wp-next">Next</button>',
      '      <button type="button" class="stoat-wp-btn danger" id="stoat-wp-stop">Stop</button>',
      '      <button type="button" class="stoat-wp-btn" id="stoat-wp-close">✕</button>',
      '    </div>',
      '  </div>',
      '  <div class="stoat-wp-stage" id="stoat-wp-stage"></div>',
      '  <div class="stoat-wp-controls">',
      '    <input id="stoat-wp-url" class="stoat-wp-input" type="url" placeholder="Paste MP4, HLS (.m3u8), or YouTube URL…" />',
      '    <input id="stoat-wp-title-in" class="stoat-wp-input title" type="text" placeholder="Title (optional)" />',
      '    <button type="button" class="stoat-wp-btn primary" id="stoat-wp-load">Load Now</button>',
      '    <button type="button" class="stoat-wp-btn" id="stoat-wp-addq">+ Queue</button>',
      '    <span id="stoat-wp-toast" class="stoat-wp-toast"></span>',
      '  </div>',
      '  <div class="stoat-wp-queue" id="stoat-wp-queue" style="display:none;"></div>',
      '</div>'
    ].join("\n");

    document.body.appendChild(modal);
    modal.querySelector("#stoat-wp-close").onclick = closeModal;
    modal.querySelector("#stoat-wp-sync").onclick = async () => {
      activeSeq = -1;
      await pollOnce();
      showToast("Synced to room");
    };
    modal.querySelector("#stoat-wp-next").onclick = async () => {
      try { applyState(await apiPost("/control", { room: activeRoom, action: "next" })); }
      catch (e) { showToast(`Error: ${e.message}`); }
    };
    modal.querySelector("#stoat-wp-stop").onclick = async () => {
      try { applyState(await apiPost("/control", { room: activeRoom, action: "stop" })); }
      catch (e) { showToast(`Error: ${e.message}`); }
    };

    const urlIn = modal.querySelector("#stoat-wp-url");
    const titleIn = modal.querySelector("#stoat-wp-title-in");

    modal.querySelector("#stoat-wp-load").onclick = async () => {
      const url = urlIn.value.trim();
      if (!url) return showToast("Enter a video URL first");
      try {
        const st = await apiPost("/load", { room: activeRoom, url, title: titleIn.value.trim() });
        urlIn.value = "";
        titleIn.value = "";
        showToast("Loaded for room");
        applyState(st);
      } catch (e) { showToast(`Error: ${e.message}`); }
    };
    modal.querySelector("#stoat-wp-addq").onclick = async () => {
      const url = urlIn.value.trim();
      if (!url) return showToast("Enter a video URL first");
      try {
        const st = await apiPost("/queue", { room: activeRoom, action: "add", url, title: titleIn.value.trim() });
        urlIn.value = "";
        titleIn.value = "";
        showToast("Added to queue");
        applyState(st);
      } catch (e) { showToast(`Error: ${e.message}`); }
    };

    pollOnce();
    pollTimer = setInterval(pollOnce, POLL_MS);
  }

  window.__stoatWatchParty = {
    open: openModal,
    close: closeModal,
    getState: apiGetState
  };
})();
