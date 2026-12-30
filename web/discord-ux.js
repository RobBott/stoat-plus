(function () {
  "use strict";
  if (window.__stoatDiscordUxLoaded) return;
  window.__stoatDiscordUxLoaded = true;

  const SP_CFG = window.STOAT_PLUS_CONFIG || {};
  const WP_ENABLED = SP_CFG.watchPartyEnabled !== false;
  const WP_API_BASE = String(SP_CFG.watchPartyApiBase || "/watch-party/api").replace(/\/+$/, "");
  const WP_CHANNEL_NAMES = (Array.isArray(SP_CFG.watchPartyChannelNames) && SP_CFG.watchPartyChannelNames.length > 0
    ? SP_CFG.watchPartyChannelNames
    : ["watch-party", "watch party", "movie-night", "theater"]
  ).map((n) => String(n).trim().toLowerCase());

  function isWatchPartyChannelNow() {
    if (!WP_ENABLED) return false;
    const path = (location.pathname || "").toLowerCase();
    const hdr = document.querySelector("header, [class*='header'], main h1, main h2");
    const hdrText = hdr ? (hdr.textContent || "").trim().toLowerCase() : "";
    for (const nm of WP_CHANNEL_NAMES) {
      if (hdrText && (hdrText === nm || hdrText.includes("#" + nm) || hdrText.startsWith(nm + " "))) return true;
      if (path.includes(nm.replace(/\s+/g, "-"))) return true;
    }
    return false;
  }
  const SOUNDS_KEY = "stoat_sounds_enabled";
  const SOUND_PACK_KEY = "stoat_sound_pack";
  const POLL_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣"];
  const MAX_VOICE_MS = 120000;

  const SOUND_PACKS = [
    { id: "classic", name: "Discord Classic", desc: "Crisp dual-tone chime", type: "sine", join: [440, 587.33], leave: [523.25, 392.0], dur: 0.11, gap: 0.03, vol: 0.08 },
    { id: "lofi", name: "Cozy Lo-Fi", desc: "Warm soft chord notes", type: "triangle", join: [261.63, 329.63, 392.0], leave: [392.0, 329.63, 261.63], dur: 0.14, gap: 0.04, vol: 0.07 },
    { id: "arcade", name: "8-Bit Arcade", desc: "Retro level-up bleeps", type: "square", join: [523.25, 659.25, 783.99], leave: [587.33, 440.0, 329.63], dur: 0.07, gap: 0.025, vol: 0.04 },
    { id: "scifi", name: "Sci-Fi", desc: "Futuristic synth sweep", type: "sawtooth", join: [330, 660, 880], leave: [660, 330, 220], dur: 0.09, gap: 0.025, vol: 0.035 },
    { id: "muted", name: "Muted", desc: "No voice chimes", type: "sine", join: [], leave: [], dur: 0.05, gap: 0.0, vol: 0.0 }
  ];

  const isAppleWebKit = (function () {
    try {
      const ua = navigator.userAgent || "";
      return (
        /iPad|iPhone|iPod/.test(ua) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ||
        (/Safari/.test(ua) && !/Chrome|Chromium|CriOS|Android/.test(ua))
      );
    } catch {
      return false;
    }
  })();

  // ---------------- Auth & Route Helpers ----------------
  function getAuthSession() {
    try {
      const raw = localStorage.getItem("auth");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.session && parsed.session.token) {
        return parsed.session;
      }
      return null;
    } catch {
      return null;
    }
  }

  function getRouteContext() {
    const p = window.location.pathname || "";
    const srvMatch = p.match(/\/server\/([0-9A-Z]{26})/);
    const chMatch = p.match(/\/channel\/([0-9A-Z]{26})/);
    return {
      serverId: srvMatch ? srvMatch[1] : null,
      channelId: chMatch ? chMatch[1] : null,
    };
  }

  function isSafeMediaUrl(u) {
    const s = String(u || "").trim();
    if (!s) return false;
    if (s.startsWith("/") && !s.startsWith("//")) return true;
    try {
      const parsed = new URL(s);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }
  function safeUrlAttr(u) {
    return isSafeMediaUrl(u) ? escapeHtml(u) : "";
  }
  function sanitizeCssColor(c) {
    const v = String(c || "").trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : "#38bdf8";
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function cleanExtractedUrl(rawUrl) {
    return String(rawUrl || "").replace(/[.,;!?)\]`'"]+$/, "");
  }

  function renderMarkdownSafe(raw) {
    const tokens = [];
    const makeTok = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return "\u0000TOK" + idx + "\u0000";
    };

    let s = String(raw || "");

    // 1. Extract inline code spans first (linkify URLs cleanly inside code)
    s = s.replace(/`([^`\n]+)`/g, (_, inner) => {
      const trimmed = inner.trim();
      if (/^https?:\/\/[^\s<>()'"`]+$/.test(trimmed)) {
        const clean = cleanExtractedUrl(trimmed);
        return makeTok(
          '<a href="' +
            escapeHtml(clean) +
            '" target="_blank" rel="noopener noreferrer" style="color:#38bdf8;text-decoration:underline;word-break:break-all;background:rgba(56,189,248,0.1);padding:1px 5px;border-radius:5px;">' +
            escapeHtml(clean) +
            "</a>"
        );
      }
      return makeTok(
        '<code style="background:rgba(148,163,184,0.16);color:#e2e8f0;padding:1px 5px;border-radius:5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">' +
          escapeHtml(inner) +
          "</code>"
      );
    });

    // 2. Extract bare URLs (never capturing backticks or quotes)
    s = s.replace(/https?:\/\/[^\s<>()'"`]+/g, (m) => {
      const clean = cleanExtractedUrl(m);
      const tail = m.slice(clean.length);
      return (
        makeTok(
          '<a href="' +
            escapeHtml(clean) +
            '" target="_blank" rel="noopener noreferrer" style="color:#38bdf8;text-decoration:underline;word-break:break-all;">' +
            escapeHtml(clean) +
            "</a>"
        ) + escapeHtml(tail)
      );
    });

    // 3. Escape remaining text
    s = escapeHtml(s);

    // 4. Lightweight inline bold/italic formatting
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");

    // 5. Restore tokens
    s = s.replace(/\u0000TOK(\d+)\u0000/g, (_, i) => tokens[Number(i)] || "");
    return s;
  }

  function formatTime(ulidOrDate) {
    try {
      if (typeof ulidOrDate === "number") {
        return new Date(ulidOrDate).toLocaleString([], {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
      }
      if (
        typeof ulidOrDate === "string" &&
        ulidOrDate.length >= 10 &&
        /^[0-9A-HJKMNP-TV-Z]{10}/.test(ulidOrDate)
      ) {
        const chars = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
        let ts = 0;
        for (let i = 0; i < 10; i++) {
          const idx = chars.indexOf(ulidOrDate[i]);
          if (idx < 0) return "";
          ts = ts * 32 + idx;
        }
        return new Date(ts).toLocaleString([], {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
      }
    } catch {}
    return "";
  }

  function formatMMSS(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  // ---------------- Toast Helper ----------------
  function showToast(msg, color) {
    let el = document.getElementById("stoat-ux-toast");
    if (el) el.remove();
    el = document.createElement("div");
    el.id = "stoat-ux-toast";
    el.textContent = msg;
    el.style.cssText = [
      "position:fixed",
      "bottom:calc(84px + env(safe-area-inset-bottom,0px))",
      "left:50%",
      "transform:translateX(-50%)",
      "z-index:2147483647",
      "background:#111827",
      "color:#f8fafc",
      "border:1px solid " + (color || "rgba(56,189,248,0.45)"),
      "border-radius:999px",
      "padding:8px 16px",
      "font-size:13px",
      "font-weight:600",
      "box-shadow:0 12px 30px rgba(0,0,0,0.55)",
      "pointer-events:none",
      "font-family:system-ui,-apple-system,sans-serif",
      "transition:opacity 0.25s ease",
      "max-width:calc(100vw - 24px)",
      "text-align:center",
    ].join(";");
    document.body.appendChild(el);
    setTimeout(() => {
      if (el) el.style.opacity = "0";
      setTimeout(() => el && el.remove(), 260);
    }, 2400);
  }

  // ---------------- Web Audio Discord-Style Chimes & Sound Packs ----------------
  function getSoundPackId() {
    try {
      const p = localStorage.getItem(SOUND_PACK_KEY);
      if (p) return p;
      return localStorage.getItem(SOUNDS_KEY) === "0" ? "muted" : "classic";
    } catch {
      return "classic";
    }
  }

  function setSoundPackId(id) {
    try {
      localStorage.setItem(SOUND_PACK_KEY, id);
      localStorage.setItem(SOUNDS_KEY, id === "muted" ? "0" : "1");
    } catch {}
  }

  function soundsEnabled() {
    return getSoundPackId() !== "muted";
  }

  function playToneSequence(freqs, durSec, gapSec, vol, waveType) {
    if (!freqs || !freqs.length) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      let t = ctx.currentTime + 0.01;
      for (const f of freqs) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = waveType || "sine";
        osc.frequency.setValueAtTime(f, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(vol || 0.08, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + durSec);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + durSec + 0.02);
        t += durSec + gapSec;
      }
      setTimeout(() => ctx.close().catch(() => {}), Math.round((t - ctx.currentTime + 0.3) * 1000));
    } catch {}
  }

  function playPack(packId, isLeave) {
    const pack = SOUND_PACKS.find((p) => p.id === packId) || SOUND_PACKS[0];
    if (!pack || pack.id === "muted") return;
    playToneSequence(isLeave ? pack.leave : pack.join, pack.dur, pack.gap, pack.vol, pack.type);
  }

  function playJoinChime() {
    playPack(getSoundPackId(), false);
  }

  function playLeaveChime() {
    playPack(getSoundPackId(), true);
  }

  function openSoundPackModal() {
    const existing = document.getElementById("stoat-sound-modal");
    if (existing) { existing.remove(); return; }
    const overlay = document.createElement("div");
    overlay.id = "stoat-sound-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.8);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    const card = document.createElement("div");
    card.style.cssText = "width:min(420px,95vw);background:#101524;border:1px solid rgba(148,163,184,0.25);border-radius:14px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,0.8);color:#f8fafc;display:flex;flex-direction:column;gap:8px;";
    const hdr = document.createElement("div");
    hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;";
    hdr.innerHTML = '<div style="font-size:15px;font-weight:700;">🔊 Voice &amp; Sound Settings</div>';
    const xBtn = document.createElement("button");
    xBtn.type = "button"; xBtn.textContent = "×";
    xBtn.style.cssText = "background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;";
    xBtn.onclick = () => overlay.remove();
    hdr.appendChild(xBtn);
    const list = document.createElement("div");
    list.style.cssText = "display:flex;flex-direction:column;gap:6px;";
    function render() {
      const cur = getSoundPackId();
      list.innerHTML = "";
      for (const pk of SOUND_PACKS) {
        const active = pk.id === cur;
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-radius:10px;cursor:pointer;background:" + (active ? "rgba(56,189,248,0.16)" : "rgba(255,255,255,0.04)") + ";border:1px solid " + (active ? "#38bdf8" : "rgba(148,163,184,0.2)") + ";";
        row.innerHTML = '<div><div style="font-weight:700;font-size:13.5px;color:#fff;">' + (active ? "✓ " : "") + escapeHtml(pk.name) + '</div><div style="font-size:11.5px;color:#94a3b8;">' + escapeHtml(pk.desc) + '</div></div>';
        if (pk.id !== "muted") {
          const testBtn = document.createElement("button");
          testBtn.type = "button"; testBtn.textContent = "▶ Test";
          testBtn.style.cssText = "background:#1e293b;color:#e2e8f0;border:1px solid rgba(148,163,184,0.3);border-radius:8px;padding:5px 10px;font-size:11.5px;font-weight:700;cursor:pointer;";
          testBtn.onclick = (e) => { e.stopPropagation(); playPack(pk.id, false); };
          row.appendChild(testBtn);
        }
        row.onclick = () => {
          setSoundPackId(pk.id);
          if (pk.id !== "muted") playPack(pk.id, false);
          showToast("Sound pack: " + pk.name, pk.id === "muted" ? "#94a3b8" : "#10b981");
          render();
        };
        list.appendChild(row);
      }
    }
    render();
    const nsRow = document.createElement("div");
    nsRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.22));";
    function renderNsRow() {
      const enabled = voiceNoiseSupEnabled();
      nsRow.innerHTML =
        '<div><div style="font-weight:700;font-size:13px;color:var(--stoat-ui-text,#f8fafc);">🎙️ Noise Suppression</div>' +
        '<div style="font-size:11.5px;color:var(--stoat-ui-muted,#94a3b8);">WebRTC noise reduction, echo cancel &amp; AGC (applies next mic start)</div></div>' +
        '<button type="button" data-ns-toggle style="background:' + (enabled ? "rgba(34,197,94,0.18)" : "rgba(148,163,184,0.12)") + ';color:' + (enabled ? "#86efac" : "#cbd5e1") + ';border:1px solid ' + (enabled ? "rgba(34,197,94,0.45)" : "rgba(148,163,184,0.28)") + ';border-radius:999px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer;">' + (enabled ? "ON" : "OFF") + "</button>";
      nsRow.querySelector("[data-ns-toggle]").onclick = () => {
        setVoiceNoiseSupEnabled(!enabled);
        showToast("Voice Noise Suppression: " + (!enabled ? "ON" : "OFF"), !enabled ? "#10b981" : "#94a3b8");
        renderNsRow();
      };
    }
    renderNsRow();
    const hkRow = document.createElement("div");
    hkRow.style.cssText = "padding:8px 12px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--stoat-ui-border,rgba(148,163,184,0.16));font-size:12px;color:var(--stoat-ui-muted,#94a3b8);line-height:1.5;";
    hkRow.innerHTML = "<strong style='color:var(--stoat-ui-text,#e2e8f0);'>⌨️ Voice Hotkeys:</strong> <code>Ctrl+Shift+M</code> / <code>Alt+M</code> Mute &middot; <code>Ctrl+Shift+D</code> / <code>Alt+D</code> Deafen";
    const spLabel = document.createElement("div");
    spLabel.style.cssText = "font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--stoat-ui-muted,#94a3b8);margin-top:4px;";
    spLabel.textContent = "Join / Leave Chime Pack";
    card.appendChild(hdr);
    card.appendChild(nsRow);
    card.appendChild(hkRow);
    card.appendChild(spLabel);
    card.appendChild(list);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  function openRolesModal() {
    const existing = document.getElementById("stoat-roles-modal");
    if (existing) { existing.remove(); return; }
    const { channelId } = getRouteContext();
    const session = getAuthSession();
    if (!channelId || !session) {
      showToast("Open a server channel first to claim roles", "#f59e0b");
      return;
    }
    const overlay = document.createElement("div");
    overlay.id = "stoat-roles-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.8);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    const card = document.createElement("div");
    card.style.cssText = "width:min(420px,95vw);background:#101524;border:1px solid rgba(148,163,184,0.25);border-radius:14px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,0.8);color:#f8fafc;display:flex;flex-direction:column;gap:10px;";
    card.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;"><div style="font-size:15px;font-weight:700;">🏷️ Self-Serve Server Roles</div><button type="button" data-close style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;">×</button></div><div style="font-size:12px;color:#94a3b8;">Claim or remove optional roles on this server (applied automatically by your server bot):</div><div data-roles style="display:flex;flex-direction:column;gap:8px;"></div>';
    card.querySelector("[data-close]").onclick = () => overlay.remove();
    const wrap = card.querySelector("[data-roles]");
    const optInRoles = [
      { name: "Movie Night", emoji: "🎬", color: "#f43f5e", desc: "Show you're down for Watch Party nights" },
      { name: "Gaming", emoji: "🎮", color: "#22c55e", desc: "Squad up in Gaming Lobby" }
    ];
    async function sendRoleCmd(action, roleName) {
      try {
        const res = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-session-token": session.token },
          body: JSON.stringify({ content: "!role " + action + " " + roleName })
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        showToast((action === "claim" ? "Requested " : "Removed ") + roleName + " role!", "#10b981");
        overlay.remove();
      } catch (e) {
        showToast("Role update failed: " + e.message, "#ef4444");
      }
    }
    for (const r of optInRoles) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid rgba(148,163,184,0.2);";
      row.innerHTML = '<div><div style="font-weight:700;font-size:13.5px;color:' + sanitizeCssColor(r.color) + ';">' + escapeHtml(r.emoji) + " " + escapeHtml(r.name) + '</div><div style="font-size:11.5px;color:#94a3b8;">' + escapeHtml(r.desc) + '</div></div>';
      const btns = document.createElement("div");
      btns.style.cssText = "display:flex;gap:6px;flex-shrink:0;";
      const addB = document.createElement("button");
      addB.type = "button"; addB.textContent = "Claim";
      addB.style.cssText = "background:#0284c7;color:#fff;border:none;border-radius:8px;padding:5px 10px;font-size:12px;font-weight:700;cursor:pointer;";
      addB.onclick = () => sendRoleCmd("claim", r.name);
      const rmB = document.createElement("button");
      rmB.type = "button"; rmB.textContent = "Leave";
      rmB.style.cssText = "background:#1e293b;color:#cbd5e1;border:1px solid rgba(148,163,184,0.3);border-radius:8px;padding:5px 9px;font-size:12px;font-weight:600;cursor:pointer;";
      rmB.onclick = () => sendRoleCmd("leave", r.name);
      btns.appendChild(addB); btns.appendChild(rmB);
      row.appendChild(btns);
      wrap.appendChild(row);
    }
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  let wasInVoice = false;
  function checkVoiceState() {
    const btns = document.querySelectorAll("button, [role='button']");
    let inVoice = false;
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      const aria = (b.getAttribute("aria-label") || "").toLowerCase();
      const title = (b.getAttribute("title") || "").toLowerCase();
      const txt = (b.textContent || "").trim().toLowerCase();
      if (
        aria.includes("disconnect") ||
        aria.includes("leave call") ||
        aria.includes("end call") ||
        title.includes("disconnect") ||
        title.includes("leave call") ||
        txt === "call_end" ||
        txt === "leave call"
      ) {
        inVoice = true;
        break;
      }
    }
    if (inVoice && !wasInVoice) {
      wasInVoice = true;
      playJoinChime();
    } else if (!inVoice && wasInVoice) {
      wasInVoice = false;
      playLeaveChime();
    }
  }
  setInterval(checkVoiceState, 700);

  // ---------------- Styles ----------------
  function ensureStyles() {
    if (document.getElementById("stoat-discord-ux-css")) return;
    const st = document.createElement("style");
    st.id = "stoat-discord-ux-css";
    st.textContent = [
      "@keyframes stoatRecPulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:0.45;transform:scale(0.85);}}",
      ".stoat-inline-icon-btn{border:none;background:transparent;color:var(--md-sys-color-on-surface,#e2e8f0);border-radius:50%;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;padding:0;margin:0;transition:background 0.12s ease,color 0.12s ease,opacity 0.12s ease;-webkit-tap-highlight-color:transparent;}",
      ".stoat-inline-icon-btn:hover{background:rgba(255,255,255,0.09);}",
      ".stoat-inline-icon-btn:active{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.2);}",
      ".stoat-inline-icon-btn.recording{color:#ef4444 !important;background:rgba(239,68,68,0.18) !important;animation:stoatRecPulse 1s ease-in-out infinite;}",
      "#stoat-slash-menu{position:fixed;z-index:2147483640;width:min(380px,calc(100vw - 24px));max-height:320px;overflow-y:auto;-webkit-overflow-scrolling:touch;background:var(--stoat-ui-surface,#0e1118);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.22));border-radius:12px;box-shadow:0 18px 44px rgba(0,0,0,0.68);padding:6px;font-family:system-ui,-apple-system,sans-serif;color:var(--stoat-ui-text,#f1f5f9);}",
      ".stoat-slash-hdr{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--stoat-ui-muted,#94a3b8);padding:4px 10px 6px;}",
      ".stoat-slash-item{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;cursor:pointer;transition:background 0.12s ease;touch-action:manipulation;}",
      ".stoat-slash-item:hover,.stoat-slash-item.active{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.15);}",
      ".stoat-slash-cmd{font-weight:700;font-size:13.5px;color:var(--stoat-ui-accent,#38bdf8);}",
      ".stoat-slash-desc{font-size:12px;color:#cbd5e1;}",
      ".stoat-social-pill{display:inline-flex;align-items:center;gap:3px;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;color:var(--stoat-ui-accent,#bae6fd) !important;background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.12);border:1px solid rgba(var(--stoat-ui-accent-rgb,56,189,248),0.32);text-decoration:none !important;vertical-align:middle;line-height:1.35;transition:background 0.12s ease,border-color 0.12s ease;}",
      ".stoat-social-pill:hover{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.24);}",
      "#stoat-ux-drawer{position:fixed;top:0;right:0;bottom:0;width:min(420px,96vw);z-index:2147483642;background:var(--stoat-ui-surface,#0e1118);border-left:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.2));box-shadow:-16px 0 48px rgba(0,0,0,0.65);display:flex;flex-direction:column;font-family:system-ui,-apple-system,sans-serif;color:var(--stoat-ui-text,#f8fafc);padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);padding-right:env(safe-area-inset-right,0px);box-sizing:border-box;}",
      "#stoat-ux-drawer input{background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.24));border-radius:8px;padding:8px 10px;font-size:13px;outline:none;transition:border-color 0.12s ease;}",
      "#stoat-ux-drawer input:focus{border-color:var(--stoat-ui-accent,#38bdf8);}",
      ".stoat-ux-tab{flex:1;padding:9px 4px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--stoat-ui-muted,#94a3b8);font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:color 0.12s ease,border-color 0.12s ease;}",
      ".stoat-ux-tab.active{color:var(--stoat-ui-accent,#38bdf8);border-bottom-color:var(--stoat-ui-accent,#38bdf8);}",
      ".stoat-mini-btn{background:rgba(148,163,184,0.09);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.22));color:#cbd5e1;border-radius:7px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;transition:background 0.12s ease,border-color 0.12s ease,color 0.12s ease;}",
      ".stoat-mini-btn:hover{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.18);border-color:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.4);color:#f8fafc;}",
      "#stoat-voice-bar{position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2147483644;width:min(420px,calc(100vw - 24px));background:var(--stoat-ui-surface,#0e1118);border:1px solid rgba(239,68,68,0.48);border-radius:12px;padding:10px 14px;box-shadow:0 18px 46px rgba(0,0,0,0.72);display:flex;align-items:center;gap:10px;font-family:system-ui,-apple-system,sans-serif;color:var(--stoat-ui-text,#f8fafc);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);box-sizing:border-box;}",
      ".stoat-rec-dot{width:10px;height:10px;border-radius:50%;background:#ef4444;flex-shrink:0;animation:stoatRecPulse 1s ease-in-out infinite;}",
      ".stoat-rec-meter{flex:1;height:10px;background:var(--stoat-ui-elevated,#1e293b);border-radius:999px;overflow:hidden;position:relative;}",
      ".stoat-rec-fill{height:100%;width:6%;background:linear-gradient(90deg,#22c55e,var(--stoat-ui-accent,#38bdf8),var(--stoat-ui-accent-2,#a855f7));border-radius:999px;transition:width 0.08s linear;}",
      "@media (max-width:720px){#stoat-ux-drawer input,#stoat-thread-drawer input,#stoat-poll-modal input,#stoat-poll-launch-modal input,#stoat-event-modal input,#stoat-remind-modal input,#stoat-forward-modal input,#stoat-forward-modal select{font-size:16px !important;}}",
      ".stoat-msg-actions{display:inline-flex;align-items:center;gap:2px;margin-top:3px;padding:1px 4px;border-radius:7px;background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.06);border:1px solid var(--stoat-ui-border,rgba(148,163,184,0.14));opacity:0.42;transition:opacity 0.14s ease,background 0.14s ease;vertical-align:middle;}",
      "[data-stoat-msg-id]:hover .stoat-msg-actions,.stoat-msg-actions:focus-within,.stoat-msg-actions.has-saved{opacity:1;background:var(--stoat-ui-elevated,#141925);}",
      ".stoat-act-btn{background:transparent;border:none;color:var(--stoat-ui-muted,#94a3b8);font-size:11px;font-weight:600;padding:2px 6px;border-radius:5px;cursor:pointer;line-height:1.35;white-space:nowrap;-webkit-tap-highlight-color:transparent;}",
      ".stoat-act-btn:hover{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.16);color:var(--stoat-ui-text,#f8fafc);}",
      ".stoat-act-btn.saved{color:var(--stoat-ui-accent,#38bdf8);}",
      ".stoat-spoiler-wrap{position:relative;display:inline-block;max-width:100%;overflow:hidden;border-radius:8px;cursor:pointer;}",
      ".stoat-spoiler-wrap.is-hidden img,.stoat-spoiler-wrap.is-hidden video{filter:blur(22px) brightness(0.65) !important;transform:scale(1.03);transition:filter 0.2s ease,transform 0.2s ease;}",
      ".stoat-spoiler-wrap:not(.is-hidden) img,.stoat-spoiler-wrap:not(.is-hidden) video{filter:none;transition:filter 0.2s ease,transform 0.2s ease;}",
      ".stoat-spoiler-pill{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);z-index:4;padding:6px 14px;border-radius:999px;background:rgba(8,10,16,0.88);border:1px solid rgba(255,255,255,0.28);color:#f8fafc;font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;pointer-events:none;white-space:nowrap;box-shadow:0 8px 24px rgba(0,0,0,0.55);}",
      ".stoat-spoiler-wrap:not(.is-hidden) .stoat-spoiler-pill{display:none;}",
      "#stoat-thread-drawer{position:fixed;top:0;right:0;bottom:0;width:min(420px,96vw);z-index:2147483643;background:var(--stoat-ui-surface,#0e1118);border-left:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.2));box-shadow:-16px 0 48px rgba(0,0,0,0.65);display:flex;flex-direction:column;font-family:system-ui,-apple-system,sans-serif;color:var(--stoat-ui-text,#f8fafc);padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);padding-right:env(safe-area-inset-right,0px);box-sizing:border-box;}",
      "@media (max-width:720px){.stoat-msg-actions{opacity:0.78;}}",
      "#stoat-watchparty-bar{display:flex;align-items:center;gap:10px;padding:7px 14px;background:var(--stoat-ui-elevated,#141925);border-bottom:1px solid var(--stoat-ui-border,rgba(148,163,184,0.16));color:var(--stoat-ui-text,#f1f5f9);font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;flex-shrink:0;z-index:5;min-height:42px;box-sizing:border-box;width:100%;overflow:hidden;}",
      "#stoat-watchparty-bar.idle{background:var(--stoat-ui-surface,#0e1118);border-bottom-color:var(--stoat-ui-border,rgba(148,163,184,0.14));min-height:36px;padding:5px 14px;}",
      ".stoat-wp-thumb{width:28px;height:40px;border-radius:5px;object-fit:cover;flex-shrink:0;background:var(--stoat-ui-surface,#0e1118);border:1px solid var(--stoat-ui-border,rgba(255,255,255,0.1));}",
      ".stoat-wp-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;flex-shrink:0;}",
      ".stoat-wp-badge.live{background:rgba(34,197,94,0.14);color:#86efac;border:1px solid rgba(34,197,94,0.34);}",
      ".stoat-wp-badge.paused{background:rgba(245,158,11,0.14);color:#fcd34d;border:1px solid rgba(245,158,11,0.34);}",
      ".stoat-wp-dot{width:5px;height:5px;border-radius:50%;background:currentColor;}",
      ".stoat-wp-badge.live .stoat-wp-dot{animation:stoatRecPulse 1.3s ease-in-out infinite;}",
      ".stoat-wp-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;}",
      ".stoat-wp-title-row{display:flex;align-items:center;gap:8px;min-width:0;}",
      ".stoat-wp-title{font-weight:600;color:var(--stoat-ui-text,#f8fafc);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;}",
      ".stoat-wp-time{font-size:11px;color:var(--stoat-ui-muted,#94a3b8);font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0;}",
      ".stoat-wp-prog{width:100%;height:2.5px;background:rgba(255,255,255,0.08);border-radius:999px;overflow:hidden;}",
      ".stoat-wp-prog-fill{height:100%;background:linear-gradient(90deg,var(--stoat-ui-accent,#38bdf8),var(--stoat-ui-accent-2,#a855f7));border-radius:999px;transition:width 0.8s linear;}",
      ".stoat-wp-btn{border:1px solid rgba(var(--stoat-ui-accent-rgb,56,189,248),0.38);border-radius:8px;padding:5px 11px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0;background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.16);color:var(--stoat-ui-accent,#bae6fd);touch-action:manipulation;transition:background 0.12s ease,border-color 0.12s ease,filter 0.12s ease;}",
      ".stoat-wp-btn:hover{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.26);filter:brightness(1.06);}",
      ".stoat-wp-btn.idle{background:rgba(var(--stoat-ui-accent-rgb,56,189,248),0.12);color:var(--stoat-ui-accent,#bae6fd);border:1px solid rgba(var(--stoat-ui-accent-rgb,56,189,248),0.32);padding:4px 10px;}",
      "@media (max-width:640px){#stoat-watchparty-bar{padding:6px 10px;gap:8px;flex-wrap:wrap;}.stoat-wp-thumb{width:24px;height:34px;}.stoat-wp-idle-sub{display:none;}.stoat-wp-btn{padding:5px 10px;font-size:11.5px;}}",
      ".stoat-poll-launch-btn{display:inline-flex;align-items:center;gap:5px;margin:6px 0 2px 0;padding:4px 10px;border-radius:999px;border:1px solid rgba(var(--stoat-ui-accent-2-rgb,168,85,247),0.36);background:rgba(var(--stoat-ui-accent-2-rgb,168,85,247),0.14);color:var(--stoat-ui-text,#e9d5ff);font-size:11.5px;font-weight:600;cursor:pointer;font-family:system-ui,-apple-system,sans-serif;touch-action:manipulation;transition:background 0.12s ease,border-color 0.12s ease;}",
      ".stoat-poll-launch-btn:hover{background:rgba(var(--stoat-ui-accent-2-rgb,168,85,247),0.26);color:#fff;}",
      "#stoat-poll-launch-modal,#stoat-social-modal{position:fixed;inset:0;z-index:2147483645;background:rgba(2,6,23,0.74);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif;color:var(--stoat-ui-text,#f8fafc);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);}",
      ".stoat-ux-card{width:min(540px,96vw);max-height:88vh;display:flex;flex-direction:column;background:var(--stoat-ui-surface,#0e1118);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.22));border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,0.75);overflow:hidden;}",
      ".stoat-ux-card-hdr{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--stoat-ui-border,rgba(148,163,184,0.14));gap:10px;}",
      ".stoat-ux-card-body{padding:14px 16px;overflow-y:auto;-webkit-overflow-scrolling:touch;display:flex;flex-direction:column;gap:12px;}",
      ".stoat-ux-card-ftr{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid var(--stoat-ui-border,rgba(148,163,184,0.14));flex-wrap:wrap;}",
      ".stoat-poll-opt-row{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:8px;border:1px solid var(--stoat-ui-border,rgba(148,163,184,0.18));background:var(--stoat-ui-elevated,#141925);cursor:pointer;font-size:13px;transition:background 0.12s ease,border-color 0.12s ease;}",
      ".stoat-poll-opt-row.selected{border-color:var(--stoat-ui-accent-2,#a855f7);background:rgba(var(--stoat-ui-accent-2-rgb,168,85,247),0.16);}",
      ".stoat-social-pill{cursor:pointer;}",
      ".stoat-social-frame{position:relative;flex-shrink:0;width:100%;aspect-ratio:16/9;background:#020617;border-radius:10px;overflow:hidden;}",
      ".stoat-social-frame iframe{position:absolute;inset:0;width:100% !important;height:100% !important;min-width:0 !important;max-width:100% !important;border:0 !important;}",
    ].join("\n");
    document.head.appendChild(st);
  }

  // ---------------- Inline Header Explorer & Composer Voice Buttons ----------------
  function findButtonBySymbol(root, symbolName, filterFn) {
    const scope = root || document;
    const btns = scope.querySelectorAll("button, [role='button']");
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      if (b.id === "stoat-ux-explorer-inline" || b.id === "stoat-ux-voice-inline") continue;
      if (b.closest && b.closest("#floating, #stoat-ux-drawer, #stoat-poll-modal, #stoat-slash-menu, #stoat-voice-bar")) {
        continue;
      }
      const spans = b.querySelectorAll("span");
      let matched = false;
      for (let j = 0; j < spans.length; j++) {
        if ((spans[j].textContent || "").trim() === symbolName) {
          matched = true;
          break;
        }
      }
      if (!matched) continue;
      if (filterFn && !filterFn(b)) continue;
      return b;
    }
    return null;
  }

  function ensureInlineHeaderExplorerBtn() {
    const { channelId } = getRouteContext();
    const existing = document.getElementById("stoat-ux-explorer-inline");
    if (!channelId) {
      if (existing) existing.remove();
      return;
    }
    const groupBtn = findButtonBySymbol(document, "group", (b) => {
      const r = b.getBoundingClientRect();
      return r.top >= -4 && r.top < 110 && r.width > 10 && r.height > 10;
    });
    if (!groupBtn || !groupBtn.parentElement) return;
    const parent = groupBtn.parentElement;
    if (parent.querySelector("#stoat-ux-explorer-inline")) return;
    if (existing) existing.remove();

    const expBtn = document.createElement("button");
    expBtn.id = "stoat-ux-explorer-inline";
    expBtn.type = "button";
    expBtn.className = "stoat-inline-icon-btn";
    expBtn.title = "Channel Explorer — Search, Pinned, Media & Links (Ctrl+Shift+F)";
    expBtn.setAttribute("aria-label", "Channel Explorer");
    expBtn.style.cssText = "width:32px;height:32px;";
    expBtn.innerHTML =
      '<span class="material-symbols-outlined" style="font-size:20px;line-height:1;user-select:none;" aria-hidden="true">perm_media</span>';
    expBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openSearchDrawer("search");
    });
    parent.insertBefore(expBtn, groupBtn);
  }

  function ensureInlineComposerVoiceBtn() {
    const { channelId } = getRouteContext();
    const existing = document.getElementById("stoat-ux-voice-inline");
    if (!channelId) {
      if (existing) existing.remove();
      return;
    }
    const cm = document.querySelector(".cm-content");
    if (!cm) return;

    let root = cm;
    let anchorBtn = null;
    for (let depth = 0; depth < 8 && root && root !== document.body; depth++) {
      root = root.parentElement;
      if (!root) break;
      anchorBtn =
        findButtonBySymbol(root, "gif") || findButtonBySymbol(root, "mood");
      if (anchorBtn) break;
    }
    if (!anchorBtn || !anchorBtn.parentElement) return;

    // Walk up if button is wrapped in an InlineIcon single-child container
    let insertBeforeEl = anchorBtn;
    let row = anchorBtn.parentElement;
    if (row && row.children.length === 1 && row.parentElement && row.parentElement.children.length >= 2) {
      insertBeforeEl = row;
      row = row.parentElement;
    }
    if (!row) return;
    if (row.querySelector("#stoat-ux-voice-inline")) return;
    if (existing) existing.remove();

    const voiceBtn = document.createElement("button");
    voiceBtn.id = "stoat-ux-voice-inline";
    voiceBtn.type = "button";
    voiceBtn.className = "stoat-inline-icon-btn" + (voiceRecState ? " recording" : "");
    voiceBtn.title = "Record a voice message (/voice)";
    voiceBtn.setAttribute("aria-label", "Record voice message");
    voiceBtn.style.cssText = "width:34px;height:34px;align-self:center;";
    voiceBtn.innerHTML =
      '<span class="material-symbols-outlined" style="font-size:22px;line-height:1;user-select:none;" aria-hidden="true">' +
      (voiceRecState ? "stop_circle" : "mic") +
      "</span>";
    voiceBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleVoiceRecording();
    });
    row.insertBefore(voiceBtn, insertBeforeEl);
  }

  function updateVoiceInlineBtnUi(isRec) {
    const btn = document.getElementById("stoat-ux-voice-inline");
    if (!btn) return;
    btn.classList.toggle("recording", !!isRec);
    const ic = btn.querySelector("span");
    if (ic) ic.textContent = isRec ? "stop_circle" : "mic";
    btn.title = isRec ? "Stop & send voice message" : "Record a voice message (/voice)";
  }

  // Remove any legacy fixed FAB bar if present from older cached scripts
  function removeLegacyFab() {
    const oldBar = document.getElementById("stoat-ux-fab-bar");
    if (oldBar) oldBar.remove();
    const oldFab = document.getElementById("stoat-ux-search-fab");
    if (oldFab && oldFab.parentElement === document.body) oldFab.remove();
  }

  // ---------------- Voice Note Recorder (16 kHz Mono WAV, Apple/Android/Desktop Safe) ----------------
  function writeAscii(view, offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }

  function encodeWav16kMono(audioBuffer) {
    const targetRate = 16000;
    const numCh = audioBuffer.numberOfChannels || 1;
    const srcRate = audioBuffer.sampleRate;
    const srcLen = audioBuffer.length;
    const outLen = Math.max(1, Math.round((srcLen * targetRate) / srcRate));
    const ratio = srcRate / targetRate;

    const mono = new Float32Array(srcLen);
    for (let ch = 0; ch < numCh; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let i = 0; i < srcLen; i++) mono[i] += data[i] / numCh;
    }

    const buf = new ArrayBuffer(44 + outLen * 2);
    const view = new DataView(buf);
    writeAscii(view, 0, "RIFF");
    view.setUint32(4, 36 + outLen * 2, true);
    writeAscii(view, 8, "WAVE");
    writeAscii(view, 12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(view, 36, "data");
    view.setUint32(40, outLen * 2, true);

    let off = 44;
    for (let i = 0; i < outLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(srcLen - 1, i0 + 1);
      const frac = idx - i0;
      const sample = Math.max(-1, Math.min(1, mono[i0] + (mono[i1] - mono[i0]) * frac));
      view.setInt16(off, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      off += 2;
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  let voiceRecState = null;

  function pickRecorderMime() {
    if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
    const prefs = isAppleWebKit
      ? ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm"]
      : ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];
    for (const m of prefs) {
      try {
        if (MediaRecorder.isTypeSupported(m)) return m;
      } catch {}
    }
    return "";
  }

  function cleanupVoiceRec(keepAudioCtx) {
    const st = voiceRecState;
    voiceRecState = null;
    if (!st) return;
    if (st.timer) clearInterval(st.timer);
    if (st.meterRaf) cancelAnimationFrame(st.meterRaf);
    if (st.stream) {
      try {
        st.stream.getTracks().forEach((t) => t.stop());
      } catch {}
    }
    if (!keepAudioCtx && st.audioCtx) {
      try {
        st.audioCtx.close().catch(() => {});
      } catch {}
    }
    const bar = document.getElementById("stoat-voice-bar");
    if (bar) bar.remove();
    updateVoiceInlineBtnUi(false);
  }

  async function uploadAndSendVoice(rawBlob, mimeHint, durMs, channelId, session, sharedAudioCtx) {
    showToast("Uploading voice note…", "#38bdf8");
    let uploadBlob = rawBlob;
    let ext = "wav";
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = sharedAudioCtx || (AC ? new AC() : null);
    try {
      if (ctx) {
        if (ctx.state === "suspended" && ctx.resume) {
          await ctx.resume().catch(() => {});
        }
        const arr = await rawBlob.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        uploadBlob = encodeWav16kMono(decoded);
        ext = "wav";
      } else {
        throw new Error("no AudioContext");
      }
    } catch {
      const m = (mimeHint || rawBlob.type || "").toLowerCase();
      if (m.includes("mp4") || m.includes("m4a")) ext = "m4a";
      else if (m.includes("ogg")) ext = "ogg";
      else ext = "webm";
    } finally {
      if (ctx) {
        try {
          ctx.close().catch(() => {});
        } catch {}
      }
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const fname = "voice-note-" + stamp + "." + ext;
    const fd = new FormData();
    fd.append("file", uploadBlob, fname);

    const upRes = await fetch("/autumn/attachments", {
      method: "POST",
      headers: { "x-session-token": session.token },
      body: fd,
    });
    if (!upRes.ok) throw new Error("Upload HTTP " + upRes.status);
    const upData = await upRes.json();
    const fileId = upData && upData.id;
    if (!fileId) throw new Error("Missing attachment id");

    const durLabel = formatMMSS(durMs);
    const msgRes = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-session-token": session.token,
      },
      body: JSON.stringify({
        content: "🎤 Voice message (" + durLabel + ")",
        attachments: [fileId],
      }),
    });
    if (!msgRes.ok) throw new Error("Message HTTP " + msgRes.status);
    showToast("Voice message sent (" + durLabel + ")", "#10b981");
  }

  async function toggleVoiceRecording() {
    if (voiceRecState) {
      voiceRecState.sendOnStop = true;
      try {
        if (voiceRecState.recorder && voiceRecState.recorder.state !== "inactive") {
          voiceRecState.recorder.stop();
        }
      } catch {
        cleanupVoiceRec(false);
      }
      return;
    }

    const { channelId } = getRouteContext();
    const session = getAuthSession();
    if (!channelId || !session) {
      showToast("Open a channel first to send a voice message", "#f59e0b");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast("Microphone recording is not supported in this browser", "#ef4444");
      return;
    }

    // Unlock AudioContext inside the tap gesture so iOS Safari allows decoding later
    let unlockedCtx = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        unlockedCtx = new AC();
        if (unlockedCtx.state === "suspended" && unlockedCtx.resume) {
          unlockedCtx.resume().catch(() => {});
        }
      }
    } catch {}

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (unlockedCtx) unlockedCtx.close().catch(() => {});
      showToast("Microphone permission denied", "#ef4444");
      return;
    }

    const mimeType = pickRecorderMime();
    let recorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        if (unlockedCtx) unlockedCtx.close().catch(() => {});
        showToast("Recorder unavailable: " + e.message, "#ef4444");
        return;
      }
    }

    const chunks = [];
    const startedAt = Date.now();
    const state = {
      stream,
      recorder,
      chunks,
      channelId,
      session,
      startedAt,
      sendOnStop: false,
      audioCtx: unlockedCtx,
      timer: null,
      meterRaf: null,
    };
    voiceRecState = state;

    ensureStyles();
    const oldBar = document.getElementById("stoat-voice-bar");
    if (oldBar) oldBar.remove();
    const bar = document.createElement("div");
    bar.id = "stoat-voice-bar";
    bar.innerHTML =
      '<div class="stoat-rec-dot"></div>' +
      '<div data-time style="font-variant-numeric:tabular-nums;font-weight:700;font-size:13px;min-width:44px;">00:00</div>' +
      '<div class="stoat-rec-meter"><div data-fill class="stoat-rec-fill"></div></div>' +
      '<button type="button" data-cancel style="background:#1e293b;color:#e2e8f0;border:1px solid rgba(148,163,184,0.3);border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer;">✕ Cancel</button>' +
      '<button type="button" data-send style="background:#10b981;color:#052e16;border:none;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:800;cursor:pointer;">⬆ Send</button>';
    document.body.appendChild(bar);

    const timeEl = bar.querySelector("[data-time]");
    const fillEl = bar.querySelector("[data-fill]");
    updateVoiceInlineBtnUi(true);

    // Live audio level meter using the unlocked AudioContext
    try {
      if (state.audioCtx) {
        const src = state.audioCtx.createMediaStreamSource(stream);
        const analyser = state.audioCtx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const pump = () => {
          if (voiceRecState !== state) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / data.length);
          const pct = Math.max(5, Math.min(100, Math.round(rms * 340)));
          fillEl.style.width = pct + "%";
          state.meterRaf = requestAnimationFrame(pump);
        };
        pump();
      }
    } catch {}

    state.timer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      timeEl.textContent = formatMMSS(elapsed);
      if (elapsed >= MAX_VOICE_MS && voiceRecState === state) {
        state.sendOnStop = true;
        try {
          recorder.stop();
        } catch {
          cleanupVoiceRec(false);
        }
      }
    }, 250);

    recorder.addEventListener("dataavailable", (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    });

    recorder.addEventListener("stop", async () => {
      const shouldSend = state.sendOnStop;
      const durMs = Math.max(1000, Date.now() - startedAt);
      const blobType = recorder.mimeType || mimeType || (isAppleWebKit ? "audio/mp4" : "audio/webm");
      const blob = new Blob(chunks, { type: blobType });
      const ctxForDecode = shouldSend ? state.audioCtx : null;
      cleanupVoiceRec(shouldSend && !!ctxForDecode);
      if (!shouldSend || blob.size < 100) {
        if (ctxForDecode) ctxForDecode.close().catch(() => {});
        if (shouldSend) showToast("Recording was empty", "#f59e0b");
        return;
      }
      try {
        await uploadAndSendVoice(blob, blobType, durMs, state.channelId, state.session, ctxForDecode);
      } catch (e) {
        showToast("Voice note failed: " + e.message, "#ef4444");
      }
    });

    bar.querySelector("[data-cancel]").addEventListener("click", () => {
      state.sendOnStop = false;
      try {
        if (recorder.state !== "inactive") recorder.stop();
        else cleanupVoiceRec(false);
      } catch {
        cleanupVoiceRec(false);
      }
      showToast("Voice recording cancelled", "#94a3b8");
    });

    bar.querySelector("[data-send]").addEventListener("click", () => {
      state.sendOnStop = true;
      const sendBtn = bar.querySelector("[data-send]");
      if (sendBtn) {
        sendBtn.disabled = true;
        sendBtn.textContent = "Sending…";
      }
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        cleanupVoiceRec(false);
      }
    });

    // Apple WebKit produces cleaner MP4 audio when started without a timeslice
    if (isAppleWebKit) {
      recorder.start();
    } else {
      recorder.start(250);
    }
  }

  // ---------------- Poll Creator Modal ----------------
  function openPollModal(prefillQuestion, prefillOptions) {
    const existing = document.getElementById("stoat-poll-modal");
    if (existing) existing.remove();
    const { channelId } = getRouteContext();
    const session = getAuthSession();
    if (!channelId || !session) {
      showToast("Open a channel first to post a poll", "#f59e0b");
      return;
    }

    const overlay = document.createElement("div");
    overlay.id = "stoat-poll-modal";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.8);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.remove();
    });

    const card = document.createElement("div");
    card.style.cssText =
      "width:min(440px,95vw);background:#101524;border:1px solid rgba(148,163,184,0.25);border-radius:14px;padding:18px;box-shadow:0 24px 60px rgba(0,0,0,0.8);color:#f8fafc;display:flex;flex-direction:column;gap:10px;";
    card.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;">' +
      '<div style="font-size:16px;font-weight:700;">📊 Create a Poll</div>' +
      '<button type="button" data-close style="background:transparent;border:none;color:#94a3b8;font-size:20px;cursor:pointer;">×</button>' +
      "</div>" +
      '<label style="font-size:12px;color:#94a3b8;font-weight:600;">Question</label>' +
      '<input type="text" data-q placeholder="What should we watch tonight?" style="background:#171d2e;color:#f8fafc;border:1px solid rgba(148,163,184,0.3);border-radius:8px;padding:8px 10px;font-size:14px;outline:none;">' +
      '<label style="font-size:12px;color:#94a3b8;font-weight:600;">Options (2–6)</label>' +
      '<div data-opts style="display:flex;flex-direction:column;gap:6px;"></div>' +
      '<div style="display:flex;gap:8px;justify-content:space-between;margin-top:6px;">' +
      '<button type="button" data-add style="background:#1e293b;color:#e2e8f0;border:1px solid rgba(148,163,184,0.3);border-radius:8px;padding:7px 12px;font-size:12px;font-weight:600;cursor:pointer;">+ Add Option</button>' +
      '<button type="button" data-post style="background:#0284c7;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:700;cursor:pointer;">Post Poll</button>' +
      "</div>";
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const qInput = card.querySelector("[data-q]");
    const optsWrap = card.querySelector("[data-opts]");
    const addBtn = card.querySelector("[data-add]");
    const postBtn = card.querySelector("[data-post]");
    card.querySelector("[data-close]").addEventListener("click", () => overlay.remove());

    if (prefillQuestion) qInput.value = prefillQuestion;

    function addOpt(val) {
      const count = optsWrap.children.length;
      if (count >= 6) return;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.value = val || "";
      inp.placeholder = "Option " + (count + 1);
      inp.style.cssText =
        "background:#171d2e;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);border-radius:8px;padding:7px 10px;font-size:13px;outline:none;";
      optsWrap.appendChild(inp);
      addBtn.style.display = optsWrap.children.length >= 6 ? "none" : "inline-block";
    }

    const initOpts =
      Array.isArray(prefillOptions) && prefillOptions.length >= 2
        ? prefillOptions.slice(0, 6)
        : ["", "", ""];
    initOpts.forEach((o) => addOpt(o));
    addBtn.addEventListener("click", () => addOpt(""));

    postBtn.addEventListener("click", async () => {
      const q = (qInput.value || "").trim();
      const opts = [...optsWrap.querySelectorAll("input")]
        .map((i) => i.value.trim())
        .filter(Boolean);
      if (!q || opts.length < 2) {
        showToast("Enter a question and at least 2 options", "#f59e0b");
        return;
      }
      postBtn.disabled = true;
      postBtn.textContent = "Posting…";
      const lines = ["**📊 POLL: " + q + "**", ""];
      opts.forEach((opt, i) => lines.push(POLL_EMOJIS[i] + "  " + opt));
      lines.push("", "*React below to vote!*");
      try {
        const res = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-session-token": session.token,
          },
          body: JSON.stringify({ content: lines.join("\n") }),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const msg = await res.json();
        overlay.remove();
        for (let i = 0; i < opts.length; i++) {
          await fetch(
            "/api/channels/" +
              encodeURIComponent(channelId) +
              "/messages/" +
              encodeURIComponent(msg._id) +
              "/reactions/" +
              encodeURIComponent(POLL_EMOJIS[i]),
            { method: "PUT", headers: { "x-session-token": session.token } }
          ).catch(() => {});
        }
        showToast("Poll posted!", "#10b981");
      } catch (e) {
        postBtn.disabled = false;
        postBtn.textContent = "Post Poll";
        showToast("Failed to post poll: " + e.message, "#ef4444");
      }
    });

    setTimeout(() => qInput.focus(), 40);
  }

  // ---------------- Quick Search / Pinned / Media / Links Drawer ----------------
  function openSearchDrawer(initialTab) {
    ensureStyles();
    const existing = document.getElementById("stoat-ux-drawer");
    if (existing) {
      existing.remove();
      if (!initialTab) return;
    }
    const { channelId } = getRouteContext();
    const session = getAuthSession();
    if (!channelId || !session) {
      showToast("Open a channel first to search", "#f59e0b");
      return;
    }

    const drawer = document.createElement("div");
    drawer.id = "stoat-ux-drawer";
    drawer.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(148,163,184,0.16);">' +
      '<div style="font-weight:700;font-size:15px;">🔎 Channel Explorer</div>' +
      '<button type="button" data-close aria-label="Close Explorer" style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;line-height:1;padding:2px 6px;">×</button>' +
      "</div>" +
      '<div style="display:flex;border-bottom:1px solid rgba(148,163,184,0.16);">' +
      '<button type="button" class="stoat-ux-tab" data-tab="search">Search</button>' +
      '<button type="button" class="stoat-ux-tab" data-tab="pins">📌 Pinned</button>' +
      '<button type="button" class="stoat-ux-tab" data-tab="media">Media</button>' +
      '<button type="button" class="stoat-ux-tab" data-tab="links">Links</button>' +
      '<button type="button" class="stoat-ux-tab" data-tab="saved">🔖 Saved</button>' +
      "</div>" +
      '<div data-controls style="padding:10px 12px;border-bottom:1px solid rgba(148,163,184,0.12);display:flex;gap:8px;">' +
      '<input type="text" data-query placeholder="Search messages in this channel…" style="flex:1;">' +
      '<button type="button" data-go style="background:#0284c7;color:#fff;border:none;border-radius:8px;padding:0 14px;font-weight:700;font-size:13px;cursor:pointer;">Go</button>' +
      "</div>" +
      '<div data-body style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:12px;display:flex;flex-direction:column;gap:8px;"></div>';
    document.body.appendChild(drawer);

    const body = drawer.querySelector("[data-body]");
    const controls = drawer.querySelector("[data-controls]");
    const qInput = drawer.querySelector("[data-query]");
    const goBtn = drawer.querySelector("[data-go]");
    const tabs = [...drawer.querySelectorAll(".stoat-ux-tab")];
    drawer.querySelector("[data-close]").addEventListener("click", () => drawer.remove());

    function buildUserMap(users) {
      const m = {};
      if (Array.isArray(users)) {
        users.forEach((u) => {
          if (u && u._id) m[u._id] = u;
        });
      }
      return m;
    }

    async function runSearch() {
      const q = (qInput.value || "").trim();
      if (!q) {
        body.innerHTML =
          '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">Type a keyword and press Enter to search this channel.</div>';
        return;
      }
      body.innerHTML =
        '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">Searching…</div>';
      try {
        const res = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/search", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-session-token": session.token,
          },
          body: JSON.stringify({ query: q, limit: 40, include_users: true }),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        const msgs = Array.isArray(data) ? data : data.messages || [];
        const umap = buildUserMap(data.users);
        if (!msgs.length) {
          body.innerHTML =
            '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">No messages found for "' +
            escapeHtml(q) +
            '".</div>';
          return;
        }
        body.innerHTML = msgs
          .map((m) => {
            const u = umap[m.author] || {};
            const name =
              (m.masquerade && m.masquerade.name) || u.display_name || u.username || "Member";
            const ts = formatTime(m._id);
            return (
              '<div style="background:#141a2b;border:1px solid rgba(148,163,184,0.14);border-radius:10px;padding:9px 11px;">' +
              '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">' +
              '<span style="font-weight:700;font-size:12.5px;color:#38bdf8;">' +
              escapeHtml(name) +
              "</span>" +
              '<div style="display:flex;align-items:center;gap:6px;">' +
              '<span style="font-size:11px;color:#64748b;">' +
              escapeHtml(ts) +
              "</span>" +
              '<button type="button" class="stoat-mini-btn" data-pin-id="' +
              escapeHtml(m._id) +
              '">' +
              (m.pinned ? "Pinned" : "📌 Pin") +
              "</button></div></div>" +
              '<div style="font-size:13px;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;line-height:1.45;">' +
              renderMarkdownSafe(m.content || "(attachment)") +
              "</div></div>"
            );
          })
          .join("");

        body.querySelectorAll("[data-pin-id]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const mid = btn.dataset.pinId;
            try {
              const r = await fetch(
                "/api/channels/" +
                  encodeURIComponent(channelId) +
                  "/messages/" +
                  encodeURIComponent(mid) +
                  "/pin",
                { method: "POST", headers: { "x-session-token": session.token } }
              );
              if (!r.ok) {
                const err = await r.json().catch(() => ({}));
                throw new Error(err.type || "HTTP " + r.status);
              }
              btn.textContent = "Pinned";
              btn.disabled = true;
              showToast("Message pinned!", "#10b981");
            } catch (e) {
              showToast("Could not pin: " + e.message, "#f59e0b");
            }
          });
        });
      } catch (e) {
        body.innerHTML =
          '<div style="color:#fca5a5;font-size:13px;padding:12px;">Search error: ' +
          escapeHtml(e.message) +
          "</div>";
      }
    }

    async function runPins() {
      body.innerHTML =
        '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">Loading pinned messages…</div>';
      try {
        const res = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/search", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-session-token": session.token,
          },
          body: JSON.stringify({ pinned: true, limit: 50, include_users: true }),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        const msgs = Array.isArray(data) ? data : data.messages || [];
        const umap = buildUserMap(data.users);
        if (!msgs.length) {
          body.innerHTML =
            '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">No pinned messages in this channel yet.</div>';
          return;
        }
        body.innerHTML = msgs
          .map((m) => {
            const u = umap[m.author] || {};
            const name =
              (m.masquerade && m.masquerade.name) || u.display_name || u.username || "Member";
            const ts = formatTime(m._id);
            return (
              '<div style="background:#141a2b;border:1px solid rgba(56,189,248,0.24);border-radius:10px;padding:10px 12px;">' +
              '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">' +
              '<span style="font-weight:700;font-size:12.5px;color:#38bdf8;">📌 ' +
              escapeHtml(name) +
              "</span>" +
              '<div style="display:flex;align-items:center;gap:6px;">' +
              '<span style="font-size:11px;color:#64748b;">' +
              escapeHtml(ts) +
              "</span>" +
              '<button type="button" class="stoat-mini-btn" data-unpin-id="' +
              escapeHtml(m._id) +
              '">Unpin</button></div></div>' +
              '<div style="font-size:13px;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;line-height:1.48;">' +
              renderMarkdownSafe(m.content || "(attachment)") +
              "</div></div>"
            );
          })
          .join("");

        body.querySelectorAll("[data-unpin-id]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const mid = btn.dataset.unpinId;
            try {
              const r = await fetch(
                "/api/channels/" +
                  encodeURIComponent(channelId) +
                  "/messages/" +
                  encodeURIComponent(mid) +
                  "/pin",
                { method: "DELETE", headers: { "x-session-token": session.token } }
              );
              if (!r.ok) {
                const err = await r.json().catch(() => ({}));
                throw new Error(err.type || "HTTP " + r.status);
              }
              showToast("Message unpinned", "#94a3b8");
              runPins();
            } catch (e) {
              showToast("Could not unpin: " + e.message, "#f59e0b");
            }
          });
        });
      } catch (e) {
        body.innerHTML =
          '<div style="color:#fca5a5;font-size:13px;padding:12px;">Pins error: ' +
          escapeHtml(e.message) +
          "</div>";
      }
    }

    async function loadRecentMessages() {
      const res = await fetch(
        "/api/channels/" + encodeURIComponent(channelId) + "/messages?limit=100&include_users=true",
        { headers: { "x-session-token": session.token } }
      );
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      const msgs = Array.isArray(data) ? data : data.messages || [];
      const umap = buildUserMap(data.users);
      return { msgs, umap };
    }

    async function runMedia() {
      body.innerHTML =
        '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">Loading recent media…</div>';
      try {
        const { msgs, umap } = await loadRecentMessages();
        const items = [];
        for (const m of msgs) {
          if (!Array.isArray(m.attachments)) continue;
          for (const a of m.attachments) {
            const ct = (a.content_type || "").toLowerCase();
            const fn = (a.filename || "").toLowerCase();
            const isVid = ct.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/.test(fn);
            const isImg = ct.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/.test(fn);
            if (!isVid && !isImg) continue;
            const u = umap[m.author] || {};
            items.push({
              id: a._id,
              filename: a.filename || "file",
              isVid,
              author: u.display_name || u.username || "Member",
              ts: formatTime(m._id),
              url:
                "/autumn/attachments/" +
                encodeURIComponent(a._id) +
                "/" +
                encodeURIComponent(a.filename || "file"),
              poster: "/autumn/attachments/" + encodeURIComponent(a._id) + "/poster.jpg",
            });
          }
        }
        if (!items.length) {
          body.innerHTML =
            '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">No images or videos in the last 100 messages.</div>';
          return;
        }
        body.innerHTML =
          '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;">' +
          items
            .map((it) => {
              const safeUrl = safeUrlAttr(it.url);
              const safePoster = safeUrlAttr(it.poster);
              const mediaEl = it.isVid
                ? '<video src="' +
                  safeUrl +
                  '#t=0.1" poster="' +
                  safePoster +
                  '" muted playsinline webkit-playsinline preload="metadata" style="width:100%;height:100%;object-fit:cover;"></video>' +
                  '<span style="position:absolute;top:6px;right:6px;background:rgba(0,0,0,0.68);color:#fff;font-size:10px;font-weight:700;padding:2px 6px;border-radius:999px;">▶ VIDEO</span>'
                : '<img src="' +
                  safeUrl +
                  '" loading="lazy" style="width:100%;height:100%;object-fit:cover;">';
              return (
                '<a href="' +
                safeUrl +
                '" target="_blank" rel="noopener noreferrer" style="position:relative;display:block;border-radius:10px;overflow:hidden;border:1px solid rgba(148,163,184,0.18);background:#090d16;aspect-ratio:1/1;text-decoration:none;">' +
                mediaEl +
                '<div style="position:absolute;left:0;right:0;bottom:0;padding:4px 6px;background:linear-gradient(transparent,rgba(0,0,0,0.78));color:#f1f5f9;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                escapeHtml(it.author) +
                " · " +
                escapeHtml(it.ts) +
                "</div></a>"
              );
            })
            .join("") +
          "</div>";
      } catch (e) {
        body.innerHTML =
          '<div style="color:#fca5a5;font-size:13px;padding:12px;">Media error: ' +
          escapeHtml(e.message) +
          "</div>";
      }
    }

    async function runLinks() {
      body.innerHTML =
        '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">Loading recent links…</div>';
      try {
        const { msgs, umap } = await loadRecentMessages();
        const urlRe = /https?:\/\/[^\s<>()'"`]+/g;
        const seen = new Set();
        const links = [];
        for (const m of msgs) {
          const text = typeof m.content === "string" ? m.content : "";
          const found = text.match(urlRe) || [];
          const u = umap[m.author] || {};
          for (const rawUrl of found) {
            const clean = cleanExtractedUrl(rawUrl);
            if (!clean || seen.has(clean)) continue;
            seen.add(clean);
            let host = clean;
            try {
              host = new URL(clean).hostname.replace(/^www\./, "");
            } catch {}
            links.push({
              url: clean,
              host,
              author: u.display_name || u.username || "Member",
              ts: formatTime(m._id),
            });
          }
        }
        if (!links.length) {
          body.innerHTML =
            '<div style="color:#94a3b8;font-size:13px;padding:16px;text-align:center;">No links in the last 100 messages.</div>';
          return;
        }
        body.innerHTML = links
          .map(
            (l) =>
              '<a href="' +
              safeUrlAttr(l.url) +
              '" target="_blank" rel="noopener noreferrer" style="display:block;background:#141a2b;border:1px solid rgba(148,163,184,0.16);border-radius:10px;padding:9px 11px;text-decoration:none;">' +
              '<div style="display:flex;justify-content:space-between;margin-bottom:3px;">' +
              '<span style="font-size:11px;font-weight:700;color:#38bdf8;">' +
              escapeHtml(l.host) +
              "</span>" +
              '<span style="font-size:10.5px;color:#64748b;">' +
              escapeHtml(l.author) +
              " · " +
              escapeHtml(l.ts) +
              "</span></div>" +
              '<div style="font-size:12.5px;color:#e2e8f0;word-break:break-all;">' +
              escapeHtml(l.url) +
              "</div></a>"
          )
          .join("");
      } catch (e) {
        body.innerHTML =
          '<div style="color:#fca5a5;font-size:13px;padding:12px;">Links error: ' +
          escapeHtml(e.message) +
          "</div>";
      }
    }

    function runSaved() {
      const items = loadSavedMsgs();
      if (!items.length) {
        body.innerHTML = '<div style="color:#94a3b8;font-size:13px;padding:18px;text-align:center;">No saved messages yet. Tap <strong>🔖</strong> on any message to bookmark it for later.</div>';
        return;
      }
      body.innerHTML = items.map((it) => {
        const snip = escapeHtml((it.content || "").slice(0, 260) || "(Attachment / media)");
        return (
          '<div style="background:var(--stoat-ui-elevated,#141a2b);border:1px solid var(--stoat-ui-border,rgba(148,163,184,0.16));border-radius:10px;padding:9px 11px;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">' +
          '<span style="font-weight:700;font-size:12.5px;color:var(--stoat-ui-accent,#38bdf8);">' + escapeHtml(it.author || "Member") + '</span>' +
          '<div style="display:flex;align-items:center;gap:5px;">' +
          '<span style="font-size:11px;color:#64748b;">' + escapeHtml(formatTime(it.id)) + '</span>' +
          '<button type="button" class="stoat-mini-btn" data-jump-srv="' + escapeHtml(it.serverId || "") + '" data-jump-ch="' + escapeHtml(it.channelId || "") + '">Jump</button>' +
          '<button type="button" class="stoat-mini-btn" data-unsave-id="' + escapeHtml(it.id) + '">Remove</button>' +
          '</div></div>' +
          '<div style="font-size:13px;color:var(--stoat-ui-text,#e2e8f0);line-height:1.4;white-space:pre-wrap;word-break:break-word;">' + snip + '</div>' +
          '</div>'
        );
      }).join("");
      body.querySelectorAll("[data-unsave-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          removeSavedMsg(btn.dataset.unsaveId);
          runSaved();
          runAttachPass();
        });
      });
      body.querySelectorAll("[data-jump-ch]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const s = btn.dataset.jumpSrv;
          const c = btn.dataset.jumpCh;
          if (!c) return;
          const href = s ? "/server/" + encodeURIComponent(s) + "/channel/" + encodeURIComponent(c) : "/channel/" + encodeURIComponent(c);
          window.history.pushState({}, "", href);
          window.dispatchEvent(new PopStateEvent("popstate"));
          drawer.remove();
        });
      });
    }

    function selectTab(tab) {
      tabs.forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
      controls.style.display = tab === "search" ? "flex" : "none";
      if (tab === "search") {
        runSearch();
        if (!isAppleWebKit) setTimeout(() => qInput.focus(), 40);
      } else if (tab === "pins") {
        runPins();
      } else if (tab === "media") {
        runMedia();
      } else if (tab === "saved") {
        runSaved();
      } else {
        runLinks();
      }
    }

    tabs.forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
    goBtn.addEventListener("click", runSearch);
    qInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runSearch();
      }
      if (e.key === "Escape") drawer.remove();
    });
    selectTab(initialTab || "search");
  }

  // ---------------- Slash-Command Autocomplete (CodeMirror 6 & Touch Safe) ----------------
  function getSlashCommands() {
    const { channelId } = getRouteContext();
    const cmds = [
      { cmd: "/poll", desc: "Create a reaction-voted poll in this channel", action: () => openPollModal() },
      { cmd: "/voice", desc: "Record & send a voice note in this channel", action: () => toggleVoiceRecording() },
      { cmd: "/pins", desc: "Open pinned messages in this channel", action: () => openSearchDrawer("pins") },
    ];
    if (WP_ENABLED) {
      cmds.push({
        cmd: "/party",
        desc: "Open synced Watch Party player for this channel",
        action: () => {
          const room = channelId || "default";
          if (window.__stoatWatchParty && window.__stoatWatchParty.open) window.__stoatWatchParty.open(room);
          else showToast("Watch Party module is not loaded", "#f59e0b");
        },
      });
    }
    cmds.push(
      {
        cmd: "/theme",
        desc: "Open the Theme Switcher gallery",
        action: () => window.__stoatUX && window.__stoatUX.openThemeSwitcher && window.__stoatUX.openThemeSwitcher(),
      },
      {
        cmd: "/search",
        desc: "Open Channel Search, Pinned, Media & Links drawer",
        action: () => openSearchDrawer("search"),
      },
      {
        cmd: "/roles",
        desc: "Claim or remove self-serve roles (Movie Night, Gaming)",
        action: () => openRolesModal(),
      },
      {
        cmd: "/event",
        desc: "Schedule a server event with ✅ RSVPs & 15-min ping",
        action: () => openEventModal(),
      },
      {
        cmd: "/remind",
        desc: "Set a personal DM reminder (!remind 2h ...)",
        action: () => openRemindModal(),
      },
      {
        cmd: "/saved",
        desc: "Open your personal Saved Messages bookmarks",
        action: () => openSearchDrawer("saved"),
      },
      {
        cmd: "/spoiler",
        desc: "Tag a message/media upload as a click-to-reveal spoiler",
        insert: "[spoiler] ",
      },
      {
        cmd: "/sounds",
        desc: "Voice Noise Suppression, Hotkeys & Chimes (" + getSoundPackId() + ")",
        action: () => openSoundPackModal(),
      }
    );
    return cmds;
  }

  let activeComposer = null;
  let slashMatches = [];
  let slashIdx = 0;
  let lastSlashSelectTs = 0;

  function getComposerEl() {
    const ae = document.activeElement;
    if (ae && ae.classList && ae.classList.contains("cm-content")) return ae;
    if (ae && ae.closest) {
      const cm = ae.closest(".cm-content");
      if (cm) return cm;
    }
    return null;
  }

  function closeSlashMenu() {
    const m = document.getElementById("stoat-slash-menu");
    if (m) m.remove();
    slashMatches = [];
    slashIdx = 0;
  }

  function replaceComposerText(cm, newText) {
    try {
      cm.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(cm);
      sel.removeAllRanges();
      sel.addRange(range);
      if (newText) {
        document.execCommand("insertText", false, newText);
      } else {
        document.execCommand("delete", false);
      }
    } catch {
      try {
        cm.textContent = newText;
        cm.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: newText }));
      } catch {}
    }
  }

  function applySlashCommand(item) {
    const now = Date.now();
    if (now - lastSlashSelectTs < 120) return;
    lastSlashSelectTs = now;
    const cm = activeComposer || getComposerEl();
    closeSlashMenu();
    if (!cm) return;
    if (item.action) {
      replaceComposerText(cm, "");
      setTimeout(() => item.action(), 20);
    } else if (typeof item.insert === "string") {
      replaceComposerText(cm, item.insert);
    }
  }

  function renderSlashMenu(cm, items) {
    ensureStyles();
    let menu = document.getElementById("stoat-slash-menu");
    if (!menu) {
      menu = document.createElement("div");
      menu.id = "stoat-slash-menu";
      document.body.appendChild(menu);
    }
    menu.innerHTML =
      '<div class="stoat-slash-hdr">Quick Commands</div>' +
      items
        .map(
          (it, i) =>
            '<div class="stoat-slash-item' +
            (i === slashIdx ? " active" : "") +
            '" data-i="' +
            i +
            '"><div><div class="stoat-slash-cmd">' +
            escapeHtml(it.cmd) +
            '</div><div class="stoat-slash-desc">' +
            escapeHtml(it.desc) +
            "</div></div></div>"
        )
        .join("");

    menu.querySelectorAll(".stoat-slash-item").forEach((el) => {
      const handler = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const i = Number(el.dataset.i);
        if (items[i]) applySlashCommand(items[i]);
      };
      el.addEventListener("touchstart", handler, { passive: false });
      el.addEventListener("pointerdown", handler);
      el.addEventListener("mousedown", handler);
    });

    const rect = cm.getBoundingClientRect();
    const menuH = Math.min(320, menu.offsetHeight || 220);
    const left = Math.max(12, Math.min(window.innerWidth - 392, rect.left));
    const top = Math.max(12, rect.top - menuH - 10);
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  }

  function updateSlashMenu() {
    const cm = getComposerEl();
    if (!cm) {
      closeSlashMenu();
      return;
    }
    activeComposer = cm;
    const txt = (cm.textContent || "").replace(/\u200b/g, "");
    if (!txt.startsWith("/") || txt.includes(" ") || txt.length > 20) {
      closeSlashMenu();
      return;
    }
    const q = txt.toLowerCase();
    const matches = getSlashCommands().filter((c) => c.cmd.startsWith(q));
    if (!matches.length) {
      closeSlashMenu();
      return;
    }
    slashMatches = matches;
    if (slashIdx >= matches.length) slashIdx = 0;
    renderSlashMenu(cm, matches);
  }

  document.addEventListener("input", () => setTimeout(updateSlashMenu, 0), true);
  document.addEventListener(
    "keyup",
    (e) => {
      if (["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) return;
      updateSlashMenu();
    },
    true
  );
  document.addEventListener(
    "keydown",
    (e) => {
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      const inEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        (document.activeElement && document.activeElement.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        openSearchDrawer("search");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f" && !inEditable) {
        const { channelId } = getRouteContext();
        if (channelId) {
          e.preventDefault();
          openSearchDrawer("search");
          return;
        }
      }

      const menu = document.getElementById("stoat-slash-menu");
      if (!menu || !slashMatches.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        slashIdx = (slashIdx + 1) % slashMatches.length;
        renderSlashMenu(activeComposer, slashMatches);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        slashIdx = (slashIdx - 1 + slashMatches.length) % slashMatches.length;
        renderSlashMenu(activeComposer, slashMatches);
      } else if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        applySlashCommand(slashMatches[slashIdx]);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeSlashMenu();
      }
    },
    true
  );

  document.addEventListener("click", (e) => {
    const menu = document.getElementById("stoat-slash-menu");
    if (menu && !menu.contains(e.target) && e.target !== activeComposer) {
      closeSlashMenu();
    }
  });

  // ---------------- Social Embed Fixer Pills & In-App Preview Modal (2C) ----------------
  function getSocialFixLink(href) {
    try {
      const u = new URL(href);
      const h = u.hostname.replace(/^www\./, "").toLowerCase();
      if (h === "x.com" || h === "twitter.com") {
        u.hostname = "fixupx.com";
        return { url: u.toString(), label: "▶ FixupX", kind: "x" };
      }
      if (h === "tiktok.com" || h.endsWith(".tiktok.com")) {
        u.hostname = "vxtiktok.com";
        return { url: u.toString(), label: "▶ vxTikTok", kind: "tiktok" };
      }
      if (h === "instagram.com" && (u.pathname.startsWith("/reel") || u.pathname.startsWith("/p/"))) {
        u.hostname = "ddinstagram.com";
        return { url: u.toString(), label: "▶ ddIG", kind: "ig" };
      }
      if (h === "reddit.com" && u.pathname.includes("/comments/")) {
        u.hostname = "rxddit.com";
        return { url: u.toString(), label: "▶ rxddit", kind: "reddit" };
      }
      if (
        (h === "youtube.com" || h === "m.youtube.com") &&
        (u.pathname === "/watch" || u.pathname.startsWith("/shorts/"))
      ) {
        return { url: u.toString(), label: "▶ Preview", kind: "youtube" };
      }
      if (h === "youtu.be" && u.pathname.length > 1) {
        return { url: u.toString(), label: "▶ Preview", kind: "youtube" };
      }
    } catch {}
    return null;
  }

  function extractYouTubeId(href) {
    try {
      const u = new URL(href);
      const h = u.hostname.replace(/^www\./, "").toLowerCase();
      if (h === "youtu.be") {
        const id = u.pathname.replace(/^\//, "").split("/")[0];
        return /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : "";
      }
      if (h === "youtube.com" || h === "m.youtube.com") {
        if (u.pathname === "/watch") {
          const v = u.searchParams.get("v") || "";
          return /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : "";
        }
        const m = u.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{6,20})/);
        if (m) return m[1];
      }
    } catch {}
    return "";
  }

  async function fetchJanuaryEmbed(targetUrl) {
    const res = await fetch("/january/embed?url=" + encodeURIComponent(targetUrl));
    if (!res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
  }

  function openSocialPreviewModal(origUrl, fix) {
    ensureStyles();
    const prev = document.getElementById("stoat-social-modal");
    if (prev) prev.remove();

    const overlay = document.createElement("div");
    overlay.id = "stoat-social-modal";
    const headerTitle =
      fix.kind === "youtube"
        ? "YouTube Preview"
        : fix.label.replace(/^▶\s*/, "") + " Preview";
    const fixBtnHtml =
      fix.url !== origUrl
        ? '    <a class="stoat-mini-btn" style="text-decoration:none;padding:6px 11px;" href="' +
          escapeHtml(fix.url) +
          '" target="_blank" rel="noopener noreferrer">Open Fix Link ↗</a>'
        : "";
    overlay.innerHTML =
      '<div class="stoat-ux-card" role="dialog" aria-modal="true" aria-label="Media Preview">' +
      '  <div class="stoat-ux-card-hdr">' +
      '    <div style="font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
      escapeHtml(headerTitle) +
      "</div>" +
      '    <button type="button" class="stoat-mini-btn" data-close="1" style="padding:4px 9px;">✕</button>' +
      "  </div>" +
      '  <div class="stoat-ux-card-body" id="stoat-social-modal-body">' +
      '    <div style="color:#94a3b8;font-size:13px;padding:18px 4px;text-align:center;">Loading preview…</div>' +
      "  </div>" +
      '  <div class="stoat-ux-card-ftr">' +
      fixBtnHtml +
      '    <a class="stoat-mini-btn" style="text-decoration:none;padding:6px 11px;" href="' +
      escapeHtml(origUrl) +
      '" target="_blank" rel="noopener noreferrer">Original ↗</a>' +
      "  </div>" +
      "</div>";

    const closeModal = () => {
      overlay.remove();
      document.removeEventListener("keydown", onEsc);
    };
    const onEsc = (e) => {
      if (e.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", onEsc);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay || (e.target.closest && e.target.closest("[data-close]"))) {
        closeModal();
      }
    });
    document.body.appendChild(overlay);

    const bodyEl = overlay.querySelector("#stoat-social-modal-body");
    (async () => {
      let ytId = fix.kind === "youtube" ? extractYouTubeId(origUrl) : "";
      let embed = null;
      if (!ytId) {
        try {
          embed = await fetchJanuaryEmbed(fix.url);
          if (
            !embed ||
            (!(embed.video && embed.video.url) &&
              !(embed.image && embed.image.url) &&
              !(embed.special && embed.special.type === "YouTube"))
          ) {
            const alt = await fetchJanuaryEmbed(origUrl);
            if (alt) embed = alt;
          }
        } catch {}
      } else {
        try {
          embed = await fetchJanuaryEmbed(origUrl);
        } catch {}
      }
      if (!document.getElementById("stoat-social-modal")) return;

      const mediaParts = [];
      let directVideoUrl = "";
      let proxyVideoUrl = "";
      if (embed && embed.special && embed.special.type === "YouTube" && embed.special.id) {
        ytId = embed.special.id;
      }

      if (embed && embed.video && embed.video.url) {
        directVideoUrl = isSafeMediaUrl(embed.video.url) ? embed.video.url : "";
        proxyVideoUrl = "/january/proxy?url=" + encodeURIComponent(directVideoUrl);
        mediaParts.push(
          '<video id="stoat-social-video" controls playsinline webkit-playsinline preload="metadata" style="width:100%;max-height:58vh;border-radius:10px;background:#000;"></video>'
        );
      } else if (ytId) {
        mediaParts.push(
          '<div class="stoat-social-frame">' +
            '<iframe src="https://www.youtube-nocookie.com/embed/' +
            escapeHtml(ytId) +
            '?playsinline=1&rel=0" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"></iframe>' +
            "</div>"
        );
      } else if (embed && embed.image && embed.image.url) {
        const imgProxy = "/january/proxy?url=" + encodeURIComponent(embed.image.url);
        mediaParts.push(
          '<img src="' +
            escapeHtml(imgProxy) +
            '" alt="Preview" style="width:100%;max-height:56vh;object-fit:contain;border-radius:10px;background:#020617;" />'
        );
      } else {
        mediaParts.push(
          '<div style="padding:14px;border-radius:10px;background:rgba(30,41,59,0.7);border:1px solid rgba(148,163,184,0.2);font-size:13px;color:#cbd5e1;">' +
            "Inline media wasn't returned for this link (it may be private or login-walled). Use <strong>Open Fix Link ↗</strong> or <strong>Original ↗</strong> below." +
            "</div>"
        );
      }

      if (embed && (embed.title || embed.description || embed.site_name)) {
        const metaLines = [];
        if (embed.site_name) {
          metaLines.push(
            '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#38bdf8;">' +
              escapeHtml(embed.site_name) +
              "</div>"
          );
        }
        if (embed.title) {
          metaLines.push(
            '<div style="font-weight:700;font-size:14px;color:#f8fafc;line-height:1.35;">' +
              escapeHtml(embed.title) +
              "</div>"
          );
        }
        if (embed.description) {
          const desc = String(embed.description).slice(0, 360);
          metaLines.push(
            '<div style="font-size:12.5px;color:#cbd5e1;line-height:1.4;white-space:pre-wrap;word-break:break-word;">' +
              escapeHtml(desc) +
              (String(embed.description).length > 360 ? "…" : "") +
              "</div>"
          );
        }
        mediaParts.push(
          '<div style="display:flex;flex-direction:column;gap:4px;">' + metaLines.join("") + "</div>"
        );
      }

      bodyEl.innerHTML = mediaParts.join("");

      if (directVideoUrl) {
        const vid = bodyEl.querySelector("#stoat-social-video");
        if (vid) {
          let triedProxy = false;
          vid.src = directVideoUrl;
          vid.addEventListener("error", () => {
            if (!triedProxy) {
              triedProxy = true;
              vid.src = proxyVideoUrl;
              vid.load();
            }
          });
        }
      }
    })();
  }

  function enhanceSocialLinks() {
    const anchors = document.querySelectorAll('a[href^="http"]');
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (a.dataset.stoatSocialChecked) continue;
      if (
        a.closest(
          "#stoat-ux-drawer, #stoat-poll-modal, #stoat-social-modal, #stoat-slash-menu, #stoat-watch-party-modal, #stoat-voice-bar, #stoat-watchparty-bar"
        )
      ) {
        continue;
      }
      // If Stoat nests an <a> inside an <a>, skip outer wrapper and handle innermost link
      if (a.querySelector('a[href^="http"]')) {
        a.dataset.stoatSocialChecked = "1";
        continue;
      }
      a.dataset.stoatSocialChecked = "1";
      const origUrl = a.href;
      const fix = getSocialFixLink(origUrl);
      if (!fix) continue;
      const msgRow = a.closest("[data-stoat-msg-id]") || a.parentElement;
      if (msgRow) {
        // Avoid duplicate pills for the same URL in a single message (e.g. URL + embed title)
        const existingPills = msgRow.querySelectorAll(".stoat-social-pill");
        let dup = false;
        for (let p = 0; p < existingPills.length; p++) {
          if (existingPills[p].getAttribute("data-orig-url") === origUrl) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        // Skip non-YouTube links that already have a native inline <video> player
        if (fix.kind !== "youtube" && msgRow.querySelector("video")) continue;
      }
      const pill = document.createElement("a");
      pill.href = fix.url;
      pill.target = "_blank";
      pill.rel = "noopener noreferrer";
      pill.className = "stoat-social-pill";
      pill.textContent = fix.label;
      pill.setAttribute("data-orig-url", origUrl);
      pill.dataset.stoatSocialChecked = "1";
      pill.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSocialPreviewModal(origUrl, fix);
      });
      a.insertAdjacentElement("afterend", pill);
    }
  }

  // ---------------- Live "Now Playing" Watch Party Banner (2A) ----------------
  let wpRoom = null;
  let wpState = null;
  let wpFetchedAt = 0;
  let wpPollTimer = null;
  let wpFetching = false;

  function formatHMS(secRaw) {
    const s = Math.max(0, Math.floor(Number(secRaw) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (n) => (n < 10 ? "0" + n : "" + n);
    return h > 0 ? h + ":" + pad(m) + ":" + pad(rem) : m + ":" + pad(rem);
  }

  function findChannelHeaderBar() {
    const anchor =
      document.getElementById("stoat-ux-explorer-inline") ||
      findButtonBySymbol(document, "group", (b) => {
        const r = b.getBoundingClientRect();
        return r.top >= -4 && r.top < 110 && r.width > 10 && r.height > 10;
      });
    if (!anchor) return null;
    let cur = anchor;
    for (let depth = 0; depth < 8 && cur && cur.parentElement; depth++) {
      const parent = cur.parentElement;
      const sib = cur.nextElementSibling;
      if (
        sib &&
        sib.id !== "stoat-watchparty-bar" &&
        (sib.classList.contains("dDunuF") ||
          (sib.querySelector && (sib.querySelector(".dDunuF") || sib.querySelector("[data-stoat-msg-id]"))))
      ) {
        return cur;
      }
      if (
        sib &&
        sib.id === "stoat-watchparty-bar" &&
        sib.nextElementSibling
      ) {
        return cur;
      }
      if (parent === document.body) break;
      cur = parent;
    }
    return null;
  }

  function renderWatchPartyBar() {
    const { channelId } = getRouteContext();
    const existing = document.getElementById("stoat-watchparty-bar");
    if (!channelId || !isWatchPartyChannelNow()) {
      if (existing) existing.remove();
      return;
    }
    const room = channelId;
    const headerRow = findChannelHeaderBar();
    if (!headerRow) return;

    let bar = existing;
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "stoat-watchparty-bar";
      headerRow.insertAdjacentElement("afterend", bar);
    } else if (bar.previousElementSibling !== headerRow) {
      headerRow.insertAdjacentElement("afterend", bar);
    }

    const active = Boolean(wpState && wpState.active && wpRoom === room);
    if (!active) {
      const idleKey = "idle:" + room;
      if (bar.dataset.wpKey === idleKey) return;
      bar.dataset.wpKey = idleKey;
      bar.className = "idle";
      bar.innerHTML =
        '<div style="flex:1;min-width:0;display:flex;align-items:center;gap:6px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
        '<span>🎬</span><strong style="color:#e2e8f0;">Watch Party</strong>' +
        '<span class="stoat-wp-idle-sub" style="color:#94a3b8;">• Nothing playing right now</span>' +
        "</div>" +
        '<button type="button" class="stoat-wp-btn idle" data-wp-open="1">Start Watch Party</button>';
      const btn = bar.querySelector("[data-wp-open]");
      if (btn) {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (window.__stoatWatchParty && window.__stoatWatchParty.open) {
            window.__stoatWatchParty.open(room);
          }
        });
      }
      return;
    }

    const isPaused = Boolean(wpState.paused);
    const dur = Math.max(0, Number(wpState.durationSec) || 0);
    const basePos = Math.max(0, Number(wpState.currentPositionSec) || 0);
    const delta = isPaused ? 0 : Math.max(0, (Date.now() - wpFetchedAt) / 1000);
    const curPos = dur > 0 ? Math.min(dur, basePos + delta) : basePos + delta;
    const pct = dur > 0 ? Math.min(100, Math.max(0, (curPos / dur) * 100)) : 0;
    const timeText = dur > 0 ? formatHMS(curPos) + " / " + formatHMS(dur) : formatHMS(curPos);
    const activeKey =
      "active:" + room + ":" + String(wpState.ratingKey || wpState.title || "") + ":" + (isPaused ? "p" : "l");

    if (bar.dataset.wpKey === activeKey) {
      const tEl = bar.querySelector(".stoat-wp-time");
      if (tEl) tEl.textContent = timeText;
      const pEl = bar.querySelector(".stoat-wp-prog-fill");
      if (pEl) pEl.style.width = pct.toFixed(1) + "%";
      return;
    }

    bar.dataset.wpKey = activeKey;
    bar.className = "";
    const titleStr = (wpState.title || "Untitled") + (wpState.year ? " (" + wpState.year + ")" : "");
    const thumbHtml = (wpState.thumb && isSafeMediaUrl(wpState.thumb))
      ? '<img class="stoat-wp-thumb" src="' + safeUrlAttr(wpState.thumb) + '" alt="" />'
      : '<div class="stoat-wp-thumb" style="display:flex;align-items:center;justify-content:center;font-size:15px;">🎬</div>';
    bar.innerHTML =
      thumbHtml +
      '<div class="stoat-wp-info">' +
      '  <div class="stoat-wp-title-row">' +
      '    <span class="stoat-wp-badge ' + (isPaused ? "paused" : "live") + '"><span class="stoat-wp-dot"></span>' + (isPaused ? "PAUSED" : "LIVE") + "</span>" +
      '    <span class="stoat-wp-title" title="' + escapeHtml(titleStr) + '">' + escapeHtml(titleStr) + "</span>" +
      '    <span class="stoat-wp-time">' + escapeHtml(timeText) + "</span>" +
      "  </div>" +
      '  <div class="stoat-wp-prog"><div class="stoat-wp-prog-fill" style="width:' + pct.toFixed(1) + '%;"></div></div>' +
      "</div>" +
      '<button type="button" class="stoat-wp-btn" data-wp-open="1">▶ Join Stream</button>';

    const btn = bar.querySelector("[data-wp-open]");
    if (btn) {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (window.__stoatWatchParty && window.__stoatWatchParty.open) {
          window.__stoatWatchParty.open(room);
        }
      });
    }
  }

  async function fetchWatchPartyState(room) {
    if (wpFetching) return;
    wpFetching = true;
    try {
      const url = WP_API_BASE + "/state?room=" + encodeURIComponent(room);
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok) {
        wpRoom = room;
        wpState = data;
        wpFetchedAt = Date.now();
        renderWatchPartyBar();
      }
    } catch {} finally {
      wpFetching = false;
    }
  }

  function ensureWatchPartyBanner() {
    const { channelId } = getRouteContext();
    if (!channelId || !isWatchPartyChannelNow()) {
      const existing = document.getElementById("stoat-watchparty-bar");
      if (existing) existing.remove();
      wpRoom = null;
      return;
    }
    const room = channelId;
    const needFetch = wpRoom !== room || Date.now() - wpFetchedAt > 9500;
    renderWatchPartyBar();
    if (needFetch && document.visibilityState === "visible") {
      fetchWatchPartyState(room);
    }
  }


  function enhancePollMessages() {}

  // ---------------- UX Pack 3: Voice NS + Hotkeys, Events/Reminders, Saved, Threads, Forward, Spoilers ----------------
  const VOICE_NS_KEY = "stoat_voice_ns_v1";
  const SAVED_MSGS_KEY = "stoat_saved_msgs_v1";

  function voiceNoiseSupEnabled() {
    try { return localStorage.getItem(VOICE_NS_KEY) !== "0"; } catch { return true; }
  }
  function setVoiceNoiseSupEnabled(on) {
    try { localStorage.setItem(VOICE_NS_KEY, on ? "1" : "0"); } catch {}
  }

  (function wrapGetUserMedia() {
    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") return;
      if (navigator.mediaDevices.__stoatNsWrapped) return;
      const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = function (constraints) {
        try {
          if (voiceNoiseSupEnabled() && constraints && constraints.audio) {
            const next = Object.assign({}, constraints);
            if (next.audio === true) {
              next.audio = { noiseSuppression: true, echoCancellation: true, autoGainControl: true };
            } else if (typeof next.audio === "object") {
              next.audio = Object.assign({ noiseSuppression: true, echoCancellation: true, autoGainControl: true }, next.audio);
            }
            return origGum(next);
          }
        } catch {}
        return origGum(constraints);
      };
      navigator.mediaDevices.__stoatNsWrapped = true;
    } catch {}
  })();

  function clickVoiceBtnByLabel(pattern) {
    const btns = document.querySelectorAll("button[aria-label], button[title]");
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "")).toLowerCase();
      if (pattern.test(lbl) && b.offsetParent !== null) {
        b.click();
        return true;
      }
    }
    return false;
  }

  document.addEventListener("keydown", (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    const inInput = tag === "INPUT" || tag === "TEXTAREA" || (document.activeElement && document.activeElement.isContentEditable);
    const key = (e.key || "").toLowerCase();
    const isMute = (e.ctrlKey && e.shiftKey && key === "m") || (!inInput && e.altKey && !e.ctrlKey && !e.metaKey && key === "m");
    const isDeaf = (e.ctrlKey && e.shiftKey && key === "d") || (!inInput && e.altKey && !e.ctrlKey && !e.metaKey && key === "d");
    if (isMute) {
      e.preventDefault();
      const ok = clickVoiceBtnByLabel(/\b(un)?mute\b|mic(rophone)?/);
      showToast(ok ? "🎙️ Toggled mic mute" : "No active voice mute control found", ok ? "#38bdf8" : "#f59e0b");
    } else if (isDeaf) {
      e.preventDefault();
      const ok = clickVoiceBtnByLabel(/\b(un)?deafen\b|headset/);
      showToast(ok ? "🎧 Toggled deafen" : "No active voice deafen control found", ok ? "#38bdf8" : "#f59e0b");
    }
  });

  function loadSavedMsgs() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVED_MSGS_KEY) || "[]");
      return Array.isArray(d) ? d : [];
    } catch { return []; }
  }
  function saveSavedMsgs(list) {
    try { localStorage.setItem(SAVED_MSGS_KEY, JSON.stringify(list.slice(0, 200))); } catch {}
  }
  function isSavedMsg(id) {
    return loadSavedMsgs().some((m) => m.id === id);
  }
  function removeSavedMsg(id) {
    saveSavedMsgs(loadSavedMsgs().filter((m) => m.id !== id));
  }
  function toggleSavedMsg(msgObj) {
    const list = loadSavedMsgs();
    const idx = list.findIndex((m) => m.id === msgObj.id);
    if (idx >= 0) {
      list.splice(idx, 1);
      saveSavedMsgs(list);
      showToast("Removed from Saved Messages", "#94a3b8");
      return false;
    }
    list.unshift(msgObj);
    saveSavedMsgs(list);
    showToast("🔖 Saved! View in Explorer → Saved", "#38bdf8");
    return true;
  }

  function extractRowSummary(row, msgId) {
    const { serverId, channelId } = getRouteContext();
    const contentEl = row.querySelector("[class*='markdown'], p");
    let authorEl = row.querySelector("[class*='username'], [class*='author'], a[href*='/user/']");
    if (!authorEl) {
      let prev = row.previousElementSibling;
      for (let k = 0; k < 12 && prev; k++, prev = prev.previousElementSibling) {
        const cand = prev.querySelector && prev.querySelector("[class*='username'], [class*='author'], a[href*='/user/']");
        if (cand) { authorEl = cand; break; }
      }
    }
    return {
      id: msgId,
      channelId: channelId || "",
      serverId: serverId || "",
      author: (authorEl ? (authorEl.textContent || "").trim() : "Member").slice(0, 64),
      content: (contentEl ? (contentEl.textContent || "").trim() : (row.textContent || "").trim()).slice(0, 400),
      savedAt: Date.now()
    };
  }

  async function postChannelMessage(channelId, payload) {
    const session = getAuthSession();
    if (!session || !session.token) throw new Error("Not signed in");
    const res = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": session.token },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  }

  function fmtDatetimeLocal(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function openEventModal() {
    const existing = document.getElementById("stoat-event-modal");
    if (existing) { existing.remove(); return; }
    const { serverId, channelId } = getRouteContext();
    if (!serverId || !channelId) {
      showToast("Open a server channel to schedule an event", "#f59e0b");
      return;
    }
    const def = new Date(Date.now() + 3600000);
    def.setMinutes(0, 0, 0);
    if (def.getTime() <= Date.now()) def.setHours(def.getHours() + 1);

    const overlay = document.createElement("div");
    overlay.id = "stoat-event-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.78);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.innerHTML =
      '<div style="width:min(420px,95vw);background:var(--stoat-ui-surface,#101524);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.25));border-radius:14px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,0.75);color:var(--stoat-ui-text,#f8fafc);display:flex;flex-direction:column;gap:10px;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;"><div style="font-size:15px;font-weight:700;">📅 Schedule Server Event</div><button type="button" data-close style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;line-height:1;">×</button></div>' +
      '<label style="font-size:12px;color:var(--stoat-ui-muted,#94a3b8);display:flex;flex-direction:column;gap:4px;">Event Title<input data-title type="text" placeholder="Movie Night: Interstellar" maxlength="120" style="background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.28));border-radius:8px;padding:9px 10px;outline:none;"></label>' +
      '<label style="font-size:12px;color:var(--stoat-ui-muted,#94a3b8);display:flex;flex-direction:column;gap:4px;">Date &amp; Time (Local)<input data-dt type="datetime-local" value="' + fmtDatetimeLocal(def) + '" style="background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.28));border-radius:8px;padding:9px 10px;outline:none;"></label>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
      '<button type="button" class="stoat-mini-btn" data-preset="1h">In 1 hour</button>' +
      '<button type="button" class="stoat-mini-btn" data-preset="tonight">Tonight 8pm</button>' +
      '<button type="button" class="stoat-mini-btn" data-preset="tomorrow">Tomorrow 8pm</button>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">' +
      '<button type="button" class="stoat-mini-btn" data-close style="padding:7px 14px;font-size:12.5px;">Cancel</button>' +
      '<button type="button" data-submit style="background:var(--stoat-ui-accent,#38bdf8);color:#06121f;border:none;border-radius:8px;padding:7px 16px;font-weight:700;font-size:13px;cursor:pointer;">Post Event</button>' +
      '</div></div>';
    document.body.appendChild(overlay);
    const titleEl = overlay.querySelector("[data-title]");
    const dtEl = overlay.querySelector("[data-dt]");
    overlay.querySelectorAll("[data-close]").forEach((b) => b.onclick = () => overlay.remove());
    overlay.querySelectorAll("[data-preset]").forEach((b) => {
      b.onclick = () => {
        const d = new Date();
        if (b.dataset.preset === "1h") d.setTime(Date.now() + 3600000);
        else if (b.dataset.preset === "tonight") { d.setHours(20, 0, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); }
        else { d.setDate(d.getDate() + 1); d.setHours(20, 0, 0, 0); }
        dtEl.value = fmtDatetimeLocal(d);
      };
    });
    overlay.querySelector("[data-submit]").onclick = async () => {
      const t = (titleEl.value || "").trim();
      const rawDt = (dtEl.value || "").replace("T", " ");
      if (!t || !rawDt) { showToast("Enter a title and date/time", "#f59e0b"); return; }
      try {
        await postChannelMessage(channelId, { content: "!event " + rawDt + " | " + t });
        showToast("📅 Event posted! React ✅ to RSVP.", "#10b981");
        overlay.remove();
      } catch (e) {
        showToast("Failed to post event: " + e.message, "#ef4444");
      }
    };
    if (!isAppleWebKit) setTimeout(() => titleEl.focus(), 40);
  }

  function openRemindModal() {
    const existing = document.getElementById("stoat-remind-modal");
    if (existing) { existing.remove(); return; }
    const { channelId } = getRouteContext();
    if (!channelId) { showToast("Open any channel to set a reminder", "#f59e0b"); return; }

    const overlay = document.createElement("div");
    overlay.id = "stoat-remind-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.78);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.innerHTML =
      '<div style="width:min(400px,95vw);background:var(--stoat-ui-surface,#101524);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.25));border-radius:14px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,0.75);color:var(--stoat-ui-text,#f8fafc);display:flex;flex-direction:column;gap:10px;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;"><div style="font-size:15px;font-weight:700;">⏰ Set Personal Reminder</div><button type="button" data-close style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;line-height:1;">×</button></div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
      ['15m', '30m', '1h', '2h', '1d'].map((d) => '<button type="button" class="stoat-mini-btn" data-dur="' + d + '">' + d + '</button>').join("") +
      '</div>' +
      '<label style="font-size:12px;color:var(--stoat-ui-muted,#94a3b8);display:flex;flex-direction:column;gap:4px;">When (e.g. 45m, 2h, tomorrow 9am)<input data-when type="text" value="1h" style="background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.28));border-radius:8px;padding:9px 10px;outline:none;"></label>' +
      '<label style="font-size:12px;color:var(--stoat-ui-muted,#94a3b8);display:flex;flex-direction:column;gap:4px;">Remind me about<input data-msg type="text" placeholder="Check dinner / join Watch Party" maxlength="300" style="background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.28));border-radius:8px;padding:9px 10px;outline:none;"></label>' +
      '<div style="font-size:11.5px;color:var(--stoat-ui-muted,#94a3b8);">Delivered privately to your Stoat DMs.</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px;">' +
      '<button type="button" class="stoat-mini-btn" data-close style="padding:7px 14px;font-size:12.5px;">Cancel</button>' +
      '<button type="button" data-submit style="background:var(--stoat-ui-accent,#38bdf8);color:#06121f;border:none;border-radius:8px;padding:7px 16px;font-weight:700;font-size:13px;cursor:pointer;">Set Reminder</button>' +
      '</div></div>';
    document.body.appendChild(overlay);
    const whenEl = overlay.querySelector("[data-when]");
    const msgEl = overlay.querySelector("[data-msg]");
    overlay.querySelectorAll("[data-close]").forEach((b) => b.onclick = () => overlay.remove());
    overlay.querySelectorAll("[data-dur]").forEach((b) => b.onclick = () => { whenEl.value = b.dataset.dur; });
    overlay.querySelector("[data-submit]").onclick = async () => {
      const w = (whenEl.value || "").trim();
      const m = (msgEl.value || "").trim();
      if (!w || !m) { showToast("Enter when and what to remind you about", "#f59e0b"); return; }
      try {
        await postChannelMessage(channelId, { content: "!remind " + w + " " + m });
        showToast("⏰ Reminder scheduled!", "#10b981");
        overlay.remove();
      } catch (e) {
        showToast("Failed: " + e.message, "#ef4444");
      }
    };
    if (!isAppleWebKit) setTimeout(() => msgEl.focus(), 40);
  }

  async function openThreadDrawer(msgId, channelId) {
    const old = document.getElementById("stoat-thread-drawer");
    if (old) old.remove();
    const session = getAuthSession();
    if (!session || !session.token) { showToast("Sign in first", "#f59e0b"); return; }
    const drawer = document.createElement("div");
    drawer.id = "stoat-thread-drawer";
    drawer.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--stoat-ui-border,rgba(148,163,184,0.16));">' +
      '<div style="font-weight:700;font-size:15px;">🧵 Reply Thread</div>' +
      '<button type="button" data-close aria-label="Close Thread" style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;line-height:1;">×</button></div>' +
      '<div data-body style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:12px;display:flex;flex-direction:column;gap:8px;"><div style="color:#94a3b8;font-size:13px;padding:12px;">Loading reply chain…</div></div>' +
      '<div style="padding:10px 12px;border-top:1px solid var(--stoat-ui-border,rgba(148,163,184,0.16));display:flex;gap:8px;">' +
      '<input data-reply type="text" placeholder="Reply in thread…" style="flex:1;background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.24));border-radius:8px;padding:8px 10px;outline:none;">' +
      '<button type="button" data-send style="background:var(--stoat-ui-accent,#38bdf8);color:#06121f;border:none;border-radius:8px;padding:0 14px;font-weight:700;font-size:13px;cursor:pointer;">Send</button>' +
      '</div>';
    document.body.appendChild(drawer);
    drawer.querySelector("[data-close]").onclick = () => drawer.remove();
    const body = drawer.querySelector("[data-body]");
    const inp = drawer.querySelector("[data-reply]");
    const sendBtn = drawer.querySelector("[data-send]");
    let lastChainId = msgId;

    async function loadChain() {
      try {
        const res = await fetch("/api/channels/" + encodeURIComponent(channelId) + "/messages?limit=100&include_users=true", {
          headers: { "x-session-token": session.token }
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        const msgs = Array.isArray(data) ? data : (data.messages || []);
        const umap = {};
        if (Array.isArray(data.users)) data.users.forEach((u) => { if (u && u._id) umap[u._id] = u; });
        const byId = new Map(msgs.map((m) => [m._id, m]));
        let rootId = msgId;
        const seenUp = new Set([rootId]);
        while (byId.has(rootId)) {
          const cur = byId.get(rootId);
          const parent = Array.isArray(cur.replies) && cur.replies.length ? cur.replies[0] : null;
          if (!parent || seenUp.has(parent) || !byId.has(parent)) break;
          seenUp.add(parent);
          rootId = parent;
        }
        const chainSet = new Set([rootId]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const m of msgs) {
            if (chainSet.has(m._id)) continue;
            if (Array.isArray(m.replies) && m.replies.some((r) => chainSet.has(r))) {
              chainSet.add(m._id);
              changed = true;
            }
          }
        }
        const chain = msgs.filter((m) => chainSet.has(m._id)).sort((a, b) => a._id.localeCompare(b._id));
        if (!chain.length) {
          body.innerHTML = '<div style="color:#94a3b8;font-size:13px;padding:12px;">Message not in recent 100 messages.</div>';
          return;
        }
        lastChainId = chain[chain.length - 1]._id;
        body.innerHTML = chain.map((m, idx) => {
          const u = umap[m.author] || {};
          const name = (m.masquerade && m.masquerade.name) || u.display_name || u.username || "Member";
          const isRoot = idx === 0;
          return (
            '<div style="background:' + (isRoot ? "rgba(var(--stoat-ui-accent-rgb,56,189,248),0.1)" : "var(--stoat-ui-elevated,#141a2b)") + ';border:1px solid ' + (isRoot ? "rgba(var(--stoat-ui-accent-rgb,56,189,248),0.36)" : "var(--stoat-ui-border,rgba(148,163,184,0.14))") + ';border-radius:10px;padding:9px 11px;">' +
            '<div style="display:flex;justify-content:space-between;gap:6px;margin-bottom:3px;"><span style="font-weight:700;font-size:12.5px;color:var(--stoat-ui-accent,#38bdf8);">' + escapeHtml(name) + (isRoot ? " · root" : "") + '</span><span style="font-size:11px;color:#64748b;">' + escapeHtml(formatTime(m._id)) + '</span></div>' +
            '<div style="font-size:13px;color:var(--stoat-ui-text,#e2e8f0);line-height:1.4;white-space:pre-wrap;word-break:break-word;">' + renderMarkdownSafe(m.content || "(attachment)") + '</div></div>'
          );
        }).join("");
        body.scrollTop = body.scrollHeight;
      } catch (e) {
        body.innerHTML = '<div style="color:#fca5a5;font-size:13px;padding:12px;">Thread error: ' + escapeHtml(e.message) + '</div>';
      }
    }

    async function sendReply() {
      const txt = (inp.value || "").trim();
      if (!txt) return;
      inp.value = "";
      try {
        await postChannelMessage(channelId, { content: txt, replies: [{ id: lastChainId, mention: false }] });
        await loadChain();
      } catch (e) {
        showToast("Reply failed: " + e.message, "#ef4444");
      }
    }
    sendBtn.onclick = sendReply;
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); sendReply(); }
      if (e.key === "Escape") drawer.remove();
    });
    loadChain();
  }

  async function openForwardModal(msgId, channelId, serverId) {
    const existing = document.getElementById("stoat-forward-modal");
    if (existing) existing.remove();
    const session = getAuthSession();
    if (!session || !session.token) { showToast("Sign in first", "#f59e0b"); return; }

    const overlay = document.createElement("div");
    overlay.id = "stoat-forward-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.78);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.innerHTML =
      '<div style="width:min(420px,95vw);background:var(--stoat-ui-surface,#101524);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.25));border-radius:14px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,0.75);color:var(--stoat-ui-text,#f8fafc);display:flex;flex-direction:column;gap:10px;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;"><div style="font-size:15px;font-weight:700;">↪ Forward Message</div><button type="button" data-close style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;line-height:1;">×</button></div>' +
      '<div data-preview style="font-size:12.5px;color:#cbd5e1;background:var(--stoat-ui-elevated,#141925);border-left:3px solid var(--stoat-ui-accent,#38bdf8);padding:8px 10px;border-radius:6px;max-height:110px;overflow-y:auto;">Loading message…</div>' +
      '<label style="font-size:12px;color:var(--stoat-ui-muted,#94a3b8);display:flex;flex-direction:column;gap:4px;">Destination Channel<select data-dest style="background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.28));border-radius:8px;padding:8px 10px;outline:none;"><option>Loading channels…</option></select></label>' +
      '<label style="font-size:12px;color:var(--stoat-ui-muted,#94a3b8);display:flex;flex-direction:column;gap:4px;">Optional Note<input data-note type="text" placeholder="Check this out" style="background:var(--stoat-ui-elevated,#141925);color:var(--stoat-ui-text,#f8fafc);border:1px solid var(--stoat-ui-border-strong,rgba(148,163,184,0.28));border-radius:8px;padding:8px 10px;outline:none;"></label>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;">' +
      '<button type="button" class="stoat-mini-btn" data-close style="padding:7px 14px;font-size:12.5px;">Cancel</button>' +
      '<button type="button" data-send style="background:var(--stoat-ui-accent,#38bdf8);color:#06121f;border:none;border-radius:8px;padding:7px 16px;font-weight:700;font-size:13px;cursor:pointer;">Forward</button>' +
      '</div></div>';
    document.body.appendChild(overlay);
    overlay.querySelectorAll("[data-close]").forEach((b) => b.onclick = () => overlay.remove());
    const prevEl = overlay.querySelector("[data-preview]");
    const selEl = overlay.querySelector("[data-dest]");
    const noteEl = overlay.querySelector("[data-note]");

    try {
      const [mRes, srcChRes, srvRes] = await Promise.all([
        fetch("/api/channels/" + encodeURIComponent(channelId) + "/messages/" + encodeURIComponent(msgId), { headers: { "x-session-token": session.token } }),
        fetch("/api/channels/" + encodeURIComponent(channelId), { headers: { "x-session-token": session.token } }),
        serverId ? fetch("/api/servers/" + encodeURIComponent(serverId), { headers: { "x-session-token": session.token } }) : Promise.resolve(null)
      ]);
      const msg = mRes.ok ? await mRes.json() : null;
      const srcCh = srcChRes.ok ? await srcChRes.json() : {};
      if (!msg) throw new Error("Could not load message");
      const txt = (msg.content || "").trim();
      const attUrls = Array.isArray(msg.attachments) ? msg.attachments.map((a) => (window.location.origin + "/autumn/attachments/") + a._id + "/" + encodeURIComponent(a.filename || "file")) : [];
      prevEl.textContent = (txt || "(Attachment)") + (attUrls.length ? "\n" + attUrls.join("\n") : "");

      const channels = [];
      if (srvRes && srvRes.ok) {
        const srv = await srvRes.json();
        const chIds = Array.isArray(srv.channels) ? srv.channels : [];
        const fetched = await Promise.all(chIds.map((id) => fetch("/api/channels/" + encodeURIComponent(id), { headers: { "x-session-token": session.token } }).then((r) => r.ok ? r.json() : null).catch(() => null)));
        fetched.forEach((c) => {
          if (c && c.channel_type === "TextChannel") channels.push({ id: c._id, name: "#" + (c.name || c._id) });
        });
      }
      if (!channels.length) {
        selEl.innerHTML = '<option value="">No text channels available</option>';
      } else {
        selEl.innerHTML = channels.map((c) => '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.name) + '</option>').join("");
      }

      overlay.querySelector("[data-send]").onclick = async () => {
        const destId = selEl.value;
        if (!destId) { showToast("Select a destination channel", "#f59e0b"); return; }
        const note = (noteEl.value || "").trim();
        const fromName = srcCh.name ? "#" + srcCh.name : "another channel";
        const quoted = (txt || "(attachment)").split("\n").map((line) => "> " + line).join("\n");
        let content = (note ? note + "\n\n" : "") + "↪ **Forwarded from " + fromName + ":**\n" + quoted;
        if (attUrls.length) content += "\n" + attUrls.join("\n");
        try {
          await postChannelMessage(destId, { content: content.slice(0, 1950) });
          showToast("↪ Message forwarded!", "#10b981");
          overlay.remove();
        } catch (e) {
          showToast("Forward failed: " + e.message, "#ef4444");
        }
      };
    } catch (e) {
      prevEl.textContent = "Error: " + e.message;
    }
  }

  function enhanceMessageActions() {
    const { serverId, channelId } = getRouteContext();
    if (!channelId) return;
    const rows = document.querySelectorAll("[data-stoat-msg-id]");
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const msgId = row.getAttribute("data-stoat-msg-id");
      if (!msgId) continue;
      if (!row.querySelector("[class*='markdown'], img, video, audio")) continue;
      const existing = row.querySelector(".stoat-msg-actions");
      if (existing) {
        const sBtn = existing.querySelector("[data-act='save']");
        if (sBtn) {
          const saved = isSavedMsg(msgId);
          sBtn.classList.toggle("saved", saved);
          existing.classList.toggle("has-saved", saved);
          sBtn.textContent = saved ? "🔖 Saved" : "🔖";
        }
        continue;
      }
      const saved = isSavedMsg(msgId);
      const bar = document.createElement("span");
      bar.className = "stoat-msg-actions" + (saved ? " has-saved" : "");
      bar.innerHTML =
        '<button type="button" class="stoat-act-btn" data-act="thread" title="Open Reply Thread">🧵 Thread</button>' +
        '<button type="button" class="stoat-act-btn" data-act="forward" title="Forward Message">↪ Forward</button>' +
        '<button type="button" class="stoat-act-btn' + (saved ? " saved" : "") + '" data-act="save" title="Save Message">' + (saved ? "🔖 Saved" : "🔖") + '</button>' +
        '<button type="button" class="stoat-act-btn" data-act="copy" title="Copy Message Link">🔗</button>';
      bar.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-act]");
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const act = btn.dataset.act;
        if (act === "thread") openThreadDrawer(msgId, channelId);
        else if (act === "forward") openForwardModal(msgId, channelId, serverId);
        else if (act === "save") {
          const nowSaved = toggleSavedMsg(extractRowSummary(row, msgId));
          btn.classList.toggle("saved", nowSaved);
          bar.classList.toggle("has-saved", nowSaved);
          btn.textContent = nowSaved ? "🔖 Saved" : "🔖";
        } else if (act === "copy") {
          const url = location.origin + location.pathname + "?msg=" + encodeURIComponent(msgId);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(() => showToast("🔗 Link copied!", "#10b981")).catch(() => showToast(url, "#38bdf8"));
          } else {
            showToast(url, "#38bdf8");
          }
        }
      });
      row.appendChild(bar);
    }
  }

  function enhanceSpoilerMedia() {
    const rows = document.querySelectorAll("[data-stoat-msg-id]");
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const txt = (row.textContent || "").toLowerCase();
      const hasTag = txt.includes("[spoiler]") || txt.includes("||spoiler||");
      const media = row.querySelectorAll("img, video");
      for (let j = 0; j < media.length; j++) {
        const el = media[j];
        if (el.dataset.stoatSpoilerChecked) continue;
        const w = el.clientWidth || el.naturalWidth || 0;
        const srcUrl = (el.getAttribute("src") || el.currentSrc || "");
        const isEmoji = /fluent|emoji|avatar|icons/i.test(srcUrl) || (el.className || "").toString().includes("emoji");
        if (isEmoji || (w > 0 && w < 80 && !hasTag)) continue;
        const isSpoilerFile = /SPOILER_/i.test(srcUrl);
        if (!hasTag && !isSpoilerFile) continue;
        if (el.closest(".stoat-spoiler-wrap")) { el.dataset.stoatSpoilerChecked = "1"; continue; }
        el.dataset.stoatSpoilerChecked = "1";
        const wrap = document.createElement("span");
        wrap.className = "stoat-spoiler-wrap is-hidden";
        wrap.title = "Click to reveal/hide spoiler";
        const pill = document.createElement("span");
        pill.className = "stoat-spoiler-pill";
        pill.textContent = "👁 Spoiler — Click to reveal";
        if (el.parentNode) {
          el.parentNode.insertBefore(wrap, el);
          wrap.appendChild(el);
          wrap.appendChild(pill);
          wrap.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            wrap.classList.toggle("is-hidden");
          });
        }
      }
    }
  }

  // ---------------- Lifecycle & Observer ----------------
  let attachTimer = null;
  function runAttachPass() {
    ensureStyles();
    removeLegacyFab();
    ensureInlineHeaderExplorerBtn();
    ensureInlineComposerVoiceBtn();
    ensureWatchPartyBanner();
    enhancePollMessages();
    enhanceSocialLinks();
    enhanceMessageActions();
    enhanceSpoilerMedia();
  }

  function scheduleAttach() {
    if (attachTimer) return;
    attachTimer = setTimeout(() => {
      attachTimer = null;
      runAttachPass();
    }, 150);
  }

  function startObserver() {
    const root = document.getElementById("root") || document.body;
    try {
      const obs = new MutationObserver(scheduleAttach);
      obs.observe(root, { childList: true, subtree: true });
    } catch {}
  }

  window.__stoatDiscordUx = {
    openSocialPreviewModal,
    openSoundPackModal,
    openEventModal,
    openRemindModal,
    openThreadDrawer,
    openForwardModal,
    openSearchDrawer,
    refreshWatchParty: () => {
      const { channelId } = getRouteContext();
      if (channelId && isWatchPartyChannelNow()) fetchWatchPartyState(channelId);
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      runAttachPass();
      startObserver();
    });
  } else {
    runAttachPass();
    startObserver();
  }
  setInterval(scheduleAttach, 1500);
  setInterval(() => {
    const { channelId } = getRouteContext();
    if (channelId && isWatchPartyChannelNow()) {
      if (wpState && wpState.active && !wpState.paused) {
        renderWatchPartyBar();
      }
      if (document.visibilityState === "visible" && Date.now() - wpFetchedAt > 9500) {
        fetchWatchPartyState(channelId);
      }
    }
  }, 1000);
})();
