(function() {
  if (window.__STOAT_CUSTOM_THEMES__) return;
  window.__STOAT_CUSTOM_THEMES__ = true;

  const SP_CFG = window.STOAT_PLUS_CONFIG || {};
  const DEFAULT_SERVER_ID = String(SP_CFG.defaultServerId || "").trim();
  const DEFAULT_CHANNEL_ID = String(SP_CFG.defaultChannelId || "").trim();
  const DEFAULT_HOME_PATH = (DEFAULT_SERVER_ID && DEFAULT_CHANNEL_ID)
    ? ("/server/" + DEFAULT_SERVER_ID + "/channel/" + DEFAULT_CHANNEL_ID)
    : "";
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function sanitizeCssColor(c) {
    const v = String(c || "").trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(v) || /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(v)) return v;
    return "#38bdf8";
  }

  const CUSTOMIZATION_CHANNEL_NAME = String(SP_CFG.customizationChannelName || "customization").trim();

  // === AUTOMATIC WEB PUSH SUBSCRIPTION & PERMISSION HELPER ===
  const STOAT_VAPID_PUBLIC_KEY = String(SP_CFG.vapidPublicKey || "").trim();
  let pushSyncInFlight = false;
  let lastPushSubscribedEndpoint = "";

  function getAuthSession() {
    try {
      const raw = localStorage.getItem("auth");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.session && parsed.session.token && parsed.session.userId) {
        return parsed.session;
      }
      return null;
    } catch {
      return null;
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function bufferToBase64Url(buf) {
    if (!buf) return "";
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  }

  async function syncWebPushSubscription(forcePost = false) {
    if (pushSyncInFlight) return false;
    if (!("Notification" in window) || !("serviceWorker" in navigator)) return false;
    if (Notification.permission !== "granted") return false;
    const sess = getAuthSession();
    if (!sess || !sess.userId || !sess.token) return false;

    pushSyncInFlight = true;
    try {
      // Also repair Stoat's internal localStorage settings if it was marked "denied" on cold boot
      try {
        const sRaw = localStorage.getItem("settings");
        if (sRaw) {
          const sObj = JSON.parse(sRaw);
          if (sObj.desktopNotificationsState !== "allowed" || sObj.pushNotificationsState !== "allowed") {
            sObj.desktopNotificationsState = "allowed";
            sObj.pushNotificationsState = "allowed";
            localStorage.setItem("settings", JSON.stringify(sObj));
          }
        }
      } catch {}

      const scope = "/assets/?@" + sess.userId;
      const reg = await navigator.serviceWorker.register("/assets/pushWorker-B5XxUqlZ.js", {
        scope,
        type: "module"
      });
      if (!reg) return false;

      if (!reg.active) {
        await new Promise((resolve) => {
          const sw = reg.installing || reg.waiting;
          if (!sw) return resolve();
          const timer = setTimeout(resolve, 4000);
          sw.addEventListener("statechange", () => {
            if (sw.state === "activated" || sw.state === "redundant") {
              clearTimeout(timer);
              resolve();
            }
          });
        });
      }

      if (SP_CFG.enableAutoPushSync === false || !STOAT_VAPID_PUBLIC_KEY) return false;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(STOAT_VAPID_PUBLIC_KEY)
        });
      }
      if (!sub || !sub.endpoint) return false;

      const syncKey = "stoat_push_synced_" + sess._id;
      if (!forcePost && lastPushSubscribedEndpoint === sub.endpoint && localStorage.getItem(syncKey) === sub.endpoint) {
        return true;
      }

      const p256dh = bufferToBase64Url(sub.getKey("p256dh"));
      const auth = bufferToBase64Url(sub.getKey("auth"));
      const resp = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Session-Token": sess.token
        },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          p256dh,
          auth
        })
      });
      if (resp.ok || resp.status === 204) {
        lastPushSubscribedEndpoint = sub.endpoint;
        try { localStorage.setItem(syncKey, sub.endpoint); } catch {}
        const promptEl = document.getElementById("stoat-push-enable-btn");
        if (promptEl) promptEl.remove();
        return true;
      }
      return false;
    } catch (e) {
      console.warn("[stoat-push] Auto-subscribe warning:", e);
      return false;
    } finally {
      pushSyncInFlight = false;
    }
  }

  function ensurePushEnableBanner() {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) return;
    const sess = getAuthSession();
    if (!sess || !sess.userId || !sess.token) return;
    const syncKey = "stoat_push_synced_" + sess._id;
    if (Notification.permission === "granted") {
      const existing = document.getElementById("stoat-push-enable-btn");
      if (existing) existing.remove();
      if (!localStorage.getItem(syncKey)) {
        syncWebPushSubscription(true);
      }
      return;
    }
    if (sessionStorage.getItem("stoat_push_banner_dismissed") === "1") return;
    let bar = document.getElementById("stoat-push-enable-btn");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "stoat-push-enable-btn";
      bar.style.cssText = [
        "position:fixed",
        "top:8px",
        "left:50%",
        "transform:translateX(-50%)",
        "z-index:9999",
        "display:flex",
        "align-items:center",
        "gap:8px",
        "padding:8px 14px",
        "border-radius:999px",
        "background:linear-gradient(135deg,#059669,#0d9488)",
        "border:1px solid rgba(167,243,208,0.6)",
        "box-shadow:0 8px 24px rgba(0,0,0,0.55)",
        "color:#ffffff",
        "font-family:system-ui,-apple-system,sans-serif",
        "font-size:12px",
        "font-weight:700",
        "max-width:94vw"
      ].join(";");

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.style.cssText = "background:none;border:none;color:#fff;font-size:12px;font-weight:700;cursor:pointer;padding:0;text-align:left;";
      const isDenied = Notification.permission === "denied";
      mainBtn.textContent = isDenied
        ? "🔕 Phone notifications are blocked — allow Notifications in your phone/browser settings, then tap here"
        : "🔔 Tap here to enable phone notifications for new messages";

      mainBtn.onclick = async () => {
        try {
          const perm = await Notification.requestPermission();
          if (perm === "granted") {
            mainBtn.textContent = "⏳ Activating notifications...";
            const ok = await syncWebPushSubscription(true);
            if (ok) {
              mainBtn.textContent = "✅ Phone notifications enabled!";
              setTimeout(() => bar.remove(), 1800);
            } else {
              mainBtn.textContent = "⚠️ Could not register push — tap to retry";
            }
          } else {
            mainBtn.textContent = "🔕 Blocked by phone — enable Notifications in Chrome/Phone Settings → Apps → Stoat";
          }
        } catch {
          mainBtn.textContent = "⚠️ Enable Notifications in your phone settings for Stoat";
        }
      };

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.textContent = "✕";
      closeBtn.style.cssText = "background:rgba(0,0,0,0.25);border:none;color:#e5e7eb;border-radius:50%;width:20px;height:20px;font-size:11px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;";
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        sessionStorage.setItem("stoat_push_banner_dismissed", "1");
        bar.remove();
      };

      bar.appendChild(mainBtn);
      bar.appendChild(closeBtn);
      document.body.appendChild(bar);
    }
  }

  setInterval(ensurePushEnableBanner, 3000);
  setTimeout(ensurePushEnableBanner, 1200);


  // === MOBILE TOUCH GESTURES: PINCH-TO-ZOOM FLOOR & LEFT-EDGE BACK SWIPE ===
  (function initMobileTouchFixes() {
    if (window.__STOAT_TOUCH_FIXES__) return;
    window.__STOAT_TOUCH_FIXES__ = true;

    function getOpenLightboxMedia() {
      const floating = document.getElementById("floating");
      if (!floating) return null;
      const media = floating.querySelector("img, video");
      if (!media) return null;
      const rect = media.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return null;
      return media;
    }

    function closeOpenLightbox() {
      const floating = document.getElementById("floating");
      if (!floating) return false;
      const buttons = floating.querySelectorAll("button, [role='button'], a");
      for (const b of buttons) {
        if ((b.textContent || "").trim() === "close") {
          b.click();
          return true;
        }
      }
      const scrim = floating.firstElementChild;
      if (scrim) {
        scrim.click();
        return true;
      }
      return false;
    }

    // 1. History & Back-Swipe Guard for Android/iOS OS left-edge Back gesture (popstate)
    // Whenever a picture lightbox opens, or whenever the user is in a channel on mobile with the drawer closed,
    // keep a guard history entry so swiping from the left edge to go Back:
    //   - Closes the zoomed-in picture and stays in the channel (if a picture is open)
    //   - Or slides open the channel sidebar drawer (if in a channel on mobile) instead of exiting the app!
    let guardActive = false;
    let suppressNextPop = false;

    function pushBackGuard() {
      if (window.innerWidth > 950) return;
      try {
        if (!window.history.state || !window.history.state.__stoatBackGuard) {
          window.history.pushState({ ...(window.history.state || {}), __stoatBackGuard: true }, "", window.location.href);
        }
        guardActive = true;
      } catch {}
    }

    // Watch #floating so opening any picture or modal immediately arms the Back guard
    const floatingObserver = new MutationObserver(() => {
      if (getOpenLightboxMedia() || document.querySelector(".settings_overlay")) {
        pushBackGuard();
      }
    });
    const startObs = () => {
      const fl = document.getElementById("floating");
      if (fl) floatingObserver.observe(fl, { childList: true, subtree: true });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startObs);
    } else {
      startObs();
    }

    window.addEventListener("touchstart", () => {
      if (window.innerWidth <= 950) pushBackGuard();
    }, { passive: true });

    window.addEventListener("popstate", (ev) => {
      if (suppressNextPop) {
        suppressNextPop = false;
        return;
      }
      if (window.innerWidth > 950) return;

      // Priority 1: If a picture is open in the lightbox (zoomed in or 1x), close the picture and stay in the channel!
      if (getOpenLightboxMedia()) {
        closeOpenLightbox();
        setTimeout(pushBackGuard, 30);
        return;
      }

      // Priority 2: If Settings overlay is open on mobile
      const settingsOverlay = document.querySelector(".settings_overlay");
      if (settingsOverlay) {
        const diag = window.__stoatDiagDrawer;
        if (diag && diag.state === 1 && typeof diag.setShown === "function") {
          diag.setShown(true);
          setTimeout(pushBackGuard, 30);
          return;
        }
        const closeBtn = settingsOverlay.querySelector("button, [role='button']");
        if (closeBtn) {
          closeBtn.click();
          setTimeout(pushBackGuard, 30);
          return;
        }
      }

      // Priority 3: If inside a channel on mobile (channel drawer hidden, state === 1), slide open the channel drawer!
      const appDrawer = window.__stoatAppDrawer;
      if (appDrawer && appDrawer.state === 1 && typeof appDrawer.setShown === "function") {
        appDrawer.setShown(true);
        setTimeout(pushBackGuard, 30);
        return;
      }
    });

    // 2. In-WebView Left-Edge Swipe-to-Right (for when the browser passes touch events instead of firing popstate)
    //    AND Lightbox Pinch-to-Zoom 1x Floor + Double-Tap Zoom + Pan Clamping
    let lbGesture = null;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let channelEdgeSwipe = null;

    // Intercept pointerdown on the left edge (<= 48px) when a picture is open so Panzoom doesn't pan the image while the user is doing a left-edge Back swipe!
    document.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const media = getOpenLightboxMedia();
      if (media && e.clientX <= 48) {
        e.stopPropagation();
      }
    }, true);

    document.addEventListener("touchstart", (e) => {
      const media = getOpenLightboxMedia();
      if (media) {
        if (e.touches.length === 1) {
          const t = e.touches[0];
          const pz = media.__pz;
          const scale = pz && typeof pz.getScale === "function" ? pz.getScale() : 1;
          lbGesture = {
            id: t.identifier,
            startX: t.clientX,
            startY: t.clientY,
            lastX: t.clientX,
            lastY: t.clientY,
            startTime: performance.now(),
            isLeftEdgeBack: t.clientX <= 48,
            startScale: scale,
            multiTouch: false,
            closed: false
          };
        } else if (e.touches.length > 1) {
          if (lbGesture) lbGesture.multiTouch = true;
        }
        return;
      }

      // When not in lightbox: track left-edge (<= 48px) swipe left-to-right to open channel drawer / settings drawer
      if (e.touches.length === 1 && window.innerWidth <= 950) {
        const t = e.touches[0];
        if (t.clientX <= 48) {
          channelEdgeSwipe = {
            id: t.identifier,
            startX: t.clientX,
            startY: t.clientY,
            triggered: false
          };
        } else {
          channelEdgeSwipe = null;
        }
      }
    }, { passive: true, capture: true });

    document.addEventListener("touchmove", (e) => {
      const media = getOpenLightboxMedia();
      if (media && lbGesture) {
        if (e.touches.length > 1) {
          lbGesture.multiTouch = true;
          const pz = media.__pz;
          if (pz && typeof pz.getScale === "function" && pz.getScale() < 1) {
            pz.zoom(1, { animate: false });
            pz.pan(0, 0, { animate: false, force: true });
          }
          return;
        }
        const t = e.touches[0];
        if (!t || t.identifier !== lbGesture.id || lbGesture.closed) return;
        lbGesture.lastX = t.clientX;
        lbGesture.lastY = t.clientY;

        const dx = t.clientX - lbGesture.startX;
        const dy = t.clientY - lbGesture.startY;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);

        // If the user started near the left edge of the screen (<= 48px) and swiped right >= 45px,
        // close the picture immediately (even if zoomed in!) just like Android's back swipe
        if (lbGesture.isLeftEdgeBack && dx >= 45 && absX > absY * 1.2) {
          lbGesture.closed = true;
          closeOpenLightbox();
          return;
        }
        return;
      }

      // In channel / settings: left-edge swipe left-to-right opens drawer smoothly
      if (channelEdgeSwipe && !channelEdgeSwipe.triggered && e.touches.length === 1) {
        const t = e.touches[0];
        if (!t || t.identifier !== channelEdgeSwipe.id) return;
        const dx = t.clientX - channelEdgeSwipe.startX;
        const dy = Math.abs(t.clientY - channelEdgeSwipe.startY);
        if (dy > 45 && dy > dx) {
          channelEdgeSwipe = null;
          return;
        }
        if (dx >= 42 && dx > dy * 1.2) {
          channelEdgeSwipe.triggered = true;
          const diag = window.__stoatDiagDrawer;
          if (diag && document.querySelector(".settings_overlay") && diag.state === 1) {
            diag.setShown(true);
            return;
          }
          const appDrawer = window.__stoatAppDrawer;
          if (appDrawer && appDrawer.state === 1) {
            appDrawer.setShown(true);
          }
        }
      }
    }, { passive: true, capture: true });

    document.addEventListener("touchend", () => {
      channelEdgeSwipe = null;
      const media = getOpenLightboxMedia();
      if (!media || !lbGesture) {
        lbGesture = null;
        return;
      }
      const g = lbGesture;
      lbGesture = null;
      if (g.closed) return;

      const pz = media.__pz;
      if (g.multiTouch) {
        if (pz && typeof pz.getScale === "function" && pz.getScale() <= 1.04) {
          pz.zoom(1, { animate: true });
          pz.pan(0, 0, { animate: true, force: true });
        }
        return;
      }

      const dt = performance.now() - g.startTime;
      const dx = g.lastX - g.startX;
      const dy = g.lastY - g.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      const scale = pz && typeof pz.getScale === "function" ? pz.getScale() : 1;

      // Double-tap on picture toggles between 1x (fit to screen) and 2.5x zoom
      if (dt < 260 && absX < 18 && absY < 18) {
        const now = performance.now();
        if (now - lastTapTime < 320 && Math.hypot(g.startX - lastTapX, g.startY - lastTapY) < 40) {
          lastTapTime = 0;
          if (pz) {
            if (scale > 1.08) {
              pz.zoom(1, { animate: true });
              pz.pan(0, 0, { animate: true, force: true });
            } else {
              pz.zoomToPoint(2.5, { clientX: g.startX, clientY: g.startY }, { animate: true });
            }
          }
          return;
        }
        lastTapTime = now;
        lastTapX = g.startX;
        lastTapY = g.startY;
      }

      // If at 1x fit-to-screen, swiping down or left-edge swiping right also closes the picture
      if (scale <= 1.05 && dy >= 75 && absY > absX * 1.2) {
        closeOpenLightbox();
        return;
      }

      // While zoomed in, softly clamp pan bounds so the picture cannot be dragged completely off screen
      if (pz && scale > 1.02) {
        const rect = media.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const pan = pz.getPan();
          let fixX = pan.x;
          let fixY = pan.y;
          const maxPanX = Math.max(0, (rect.width - window.innerWidth) / (2 * scale) + 40);
          const maxPanY = Math.max(0, (rect.height - window.innerHeight) / (2 * scale) + 40);
          if (fixX > maxPanX) fixX = maxPanX;
          if (fixX < -maxPanX) fixX = -maxPanX;
          if (fixY > maxPanY) fixY = maxPanY;
          if (fixY < -maxPanY) fixY = -maxPanY;
          if (fixX !== pan.x || fixY !== pan.y) {
            pz.pan(fixX, fixY, { animate: true, force: true });
          }
        }
      }
    }, { passive: true, capture: true });
  })();

  function getUserId() {
    try {
      const raw = localStorage.getItem("auth");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed?.session?.userId || parsed?.userId || parsed?.session?._id || null;
    } catch {
      return null;
    }
  }

  function getPendingInviteCode() {
    try {
      return sessionStorage.getItem("stoat_pending_invite") || localStorage.getItem("stoat_pending_invite") || "";
    } catch {
      return "";
    }
  }

  function setPendingInviteCode(code) {
    try {
      if (code) {
        sessionStorage.setItem("stoat_pending_invite", code);
        localStorage.setItem("stoat_pending_invite", code);
      } else {
        sessionStorage.removeItem("stoat_pending_invite");
        localStorage.removeItem("stoat_pending_invite");
      }
    } catch {}
  }

  function getSavedHomePath(uid) {
    if (!uid) return "";
    try {
      const p = localStorage.getItem("stoat_home_path_" + uid) || "";
      return p.startsWith("/server/") ? p : "";
    } catch {
      return "";
    }
  }

  function saveHomePath(uid, path) {
    if (!uid || !path || !path.startsWith("/server/")) return;
    try {
      localStorage.setItem("stoat_home_path_" + uid, path);
    } catch {}
  }

  // 0. Invite-link bridge: if a logged-out user opens /invite/<code>, save <code> and
  // route directly to /login/create/<code> so Stoat pre-fills the invite_only field!
  try {
    const path = window.location.pathname;
    if (path.startsWith("/invite/")) {
      const code = path.slice("/invite/".length).split("/")[0].trim();
      if (code) {
        setPendingInviteCode(code);
        if (!getUserId()) {
          window.history.replaceState(null, "", "/login/create/" + encodeURIComponent(code));
        }
      }
    } else if (path.startsWith("/login/create/")) {
      const code = path.slice("/login/create/".length).split("/")[0].trim();
      if (code) setPendingInviteCode(code);
    } else if (path === "/login/create") {
      const savedCode = getPendingInviteCode();
      if (savedCode) {
        window.history.replaceState(null, "", "/login/create/" + encodeURIComponent(savedCode));
      }
    }
  } catch {}

  let inviteClaimInFlight = false;
  async function claimPendingInviteIfNeeded() {
    if (inviteClaimInFlight) return false;
    const code = getPendingInviteCode();
    if (!code) return false;
    const sess = getAuthSession();
    if (!sess || !sess.token || !sess.userId) return false;

    inviteClaimInFlight = true;
    try {
      let srvId = "";
      let chId = "";
      const res = await fetch("/api/invites/" + encodeURIComponent(code), {
        method: "POST",
        headers: { "x-session-token": sess.token }
      });
      if (res.ok) {
        const j = await res.json();
        srvId = (j && j.server && j.server._id) || (j && j.channel && j.channel.server) || (j && j.server_id) || "";
        chId = (j && j.channel && j.channel._id) || (j && j.channel_id) || "";
      } else {
        const infoRes = await fetch("/api/invites/" + encodeURIComponent(code), {
          headers: { "x-session-token": sess.token }
        });
        if (infoRes.ok) {
          const info = await infoRes.json();
          srvId = (info && info.server_id) || "";
          chId = (info && info.channel_id) || "";
        }
      }
      setPendingInviteCode("");
      if (srvId) {
        const dest = chId ? ("/server/" + srvId + "/channel/" + chId) : ("/server/" + srvId);
        saveHomePath(sess.userId, dest);
        window.history.pushState(null, "", dest);
        window.dispatchEvent(new PopStateEvent("popstate"));
        return true;
      }
    } catch {} finally {
      inviteClaimInFlight = false;
    }
    return false;
  }

  // 1. Synchronous cold-start redirect: if launching or refreshing at "/" while logged in
  // (and no pending invite claim is waiting), restore the user's saved home server/channel!
  let initialLandingHandled = false;
  let wasOnAuthRoute = window.location.pathname.startsWith("/auth") || window.location.pathname.startsWith("/login");

  if ((window.location.pathname === "/" || window.location.pathname === "") && getUserId() && !getPendingInviteCode()) {
    const savedHome = getSavedHomePath(getUserId());
    if (savedHome) {
      try {
        window.history.replaceState(null, "", savedHome);
        initialLandingHandled = true;
      } catch {}
    }
  }

  // 2. Multi-server Fallback / Post-Login redirect
  function navigateToBestServerChannel() {
    try {
      const uid = getUserId();
      const savedHome = getSavedHomePath(uid);
      if (savedHome) {
        const savedLink = document.querySelector('a[href="' + savedHome + '"]');
        if (savedLink) {
          savedLink.click();
          return true;
        }
      }
      if (DEFAULT_HOME_PATH) {
        const defChanLink = document.querySelector('a[href="' + DEFAULT_HOME_PATH + '"]');
        if (defChanLink) {
          defChanLink.click();
          return true;
        }
      }
      if (DEFAULT_SERVER_ID) {
        const defSrvLink = document.querySelector('a[href*="/server/' + DEFAULT_SERVER_ID + '"]');
        if (defSrvLink) {
          defSrvLink.click();
          return true;
        }
      }
      const anyServerLink = document.querySelector('a[href^="/server/"]');
      if (anyServerLink) {
        anyServerLink.click();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  let bootCheckTicks = 0;
  const bootMonitor = setInterval(function() {
    bootCheckTicks++;
    const path = window.location.pathname;
    const uid = getUserId();

    // Remember the user's active server/channel path for future cold-starts & PWA opens
    if (uid && path.startsWith("/server/")) {
      saveHomePath(uid, path);
    }

    // Keep /login/create pre-filled if user navigated from /login/auth with a saved invite link
    if (path === "/login/create") {
      const savedCode = getPendingInviteCode();
      if (savedCode) {
        window.history.replaceState(null, "", "/login/create/" + encodeURIComponent(savedCode));
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
    }

    if (path.startsWith("/auth") || path.startsWith("/login")) {
      wasOnAuthRoute = true;
      return;
    }

    if (uid && getPendingInviteCode()) {
      claimPendingInviteIfNeeded();
      return;
    }

    if (path === "/" && uid && (wasOnAuthRoute || (!initialLandingHandled && bootCheckTicks <= 24))) {
      const anyServerLink = document.querySelector('a[href^="/server/"]');
      if (anyServerLink) {
        initialLandingHandled = true;
        wasOnAuthRoute = false;
        navigateToBestServerChannel();
      }
    }
  }, 250);

  const minimalBaseStyle = document.createElement("style");
  minimalBaseStyle.id = "stoat-minimal-base";
  minimalBaseStyle.textContent = [
    /* Unified Minimal Design Language Tokens (per-server accent aware) */
    ":root {",
    "  --stoat-ui-accent: #38bdf8;",
    "  --stoat-ui-accent-2: #a855f7;",
    "  --stoat-ui-accent-rgb: 56, 189, 248;",
    "  --stoat-ui-accent-2-rgb: 168, 85, 247;",
    "  --stoat-ui-surface: #0e1118;",
    "  --stoat-ui-elevated: #141925;",
    "  --stoat-ui-border: rgba(148, 163, 184, 0.14);",
    "  --stoat-ui-border-strong: rgba(148, 163, 184, 0.24);",
    "  --stoat-ui-text: #f1f5f9;",
    "  --stoat-ui-muted: #94a3b8;",
    "  --md-sys-color-primary-container: color-mix(in srgb, var(--stoat-ui-accent) 14%, var(--md-sys-color-surface-container-high, #151926)) !important;",
    "  --md-sys-color-on-primary-container: var(--md-sys-color-on-surface, #f1f5f9) !important;",
    "}",
    /* Override ThemeProvider inline/scoped MD3 primary-container vars everywhere so active channels, replies, mentions & embeds stay calm & legible */
    "html, body, #root, [style*='--md-sys-color-primary-container'], [style*='--md-sys-color-on-primary-container'] {",
    "  --md-sys-color-primary-container: color-mix(in srgb, var(--stoat-ui-accent) 15%, var(--md-sys-color-surface-container-high, #151926)) !important;",
    "  --md-sys-color-on-primary-container: var(--md-sys-color-on-surface, #f1f5f9) !important;",
    "}",
    /* Calm active channel pill with crisp left accent rail */
    ".iMrCtz[aria-selected='true'], a[aria-selected='true'], a[aria-current='page'], [aria-selected='true'].iMrCtz {",
    "  background: color-mix(in srgb, var(--stoat-ui-accent) 14%, transparent) !important;",
    "  color: var(--md-sys-color-on-surface, #f1f5f9) !important;",
    "  fill: var(--md-sys-color-on-surface, #f1f5f9) !important;",
    "  box-shadow: inset 3px 0 0 var(--stoat-ui-accent) !important;",
    "  border-radius: 8px !important;",
    "  transition: background 120ms ease, color 120ms ease;",
    "}",
    ".iMrCtz[aria-selected='true'] .jRLabR, a[aria-current='page'] .jRLabR, .iMrCtz[aria-selected='true'] [aria-selected='true'] {",
    "  color: var(--md-sys-color-on-surface, #f1f5f9) !important;",
    "  fill: var(--md-sys-color-on-surface, #f1f5f9) !important;",
    "}",
    /* Calm mention & reply wash with guaranteed crisp high-contrast ink */
    "[data-stoat-msg-id].diOzyT {",
    "  background: color-mix(in srgb, var(--stoat-ui-accent) 10%, transparent) !important;",
    "  box-shadow: inset 2.5px 0 0 var(--stoat-ui-accent) !important;",
    "  border-radius: 0 8px 8px 0 !important;",
    "  color: var(--md-sys-color-on-surface, #eef2f6) !important;",
    "}",
    "[data-stoat-msg-id].diOzyT :is(.msginfo, .msgreply) {",
    "  color: var(--stoat-ui-muted, #94a3b8) !important;",
    "}",
    "[data-stoat-msg-id].diOzyT .Dzvet, [data-stoat-msg-id].diOzyT p {",
    "  color: var(--md-sys-color-on-surface, #eef2f6) !important;",
    "}",
    "[data-stoat-msg-id].diOzyT .Dzvet a {",
    "  color: var(--stoat-ui-accent, #38bdf8) !important;",
    "}",
    "[data-stoat-msg-id] {",
    "  transition: background 110ms ease;",
    "}",
    "[data-stoat-msg-id]:hover {",
    "  background: rgba(255, 255, 255, 0.025);",
    "}",
    /* Subtle dark framing on non-message primary-container surfaces (embeds/chips) */
    ".diOzyT:not([data-stoat-msg-id]) {",
    "  border: 1px solid var(--stoat-ui-border);",
    "}",
    /* Refined tabular timestamps & muted secondary icons */
    "time { font-variant-numeric: tabular-nums; }",
    ".stoat-inline-icon-btn { opacity: 0.78; transition: opacity 120ms ease, background 120ms ease, color 120ms ease !important; }",
    ".stoat-inline-icon-btn:hover { opacity: 1; }",
    /* Sleek translucent Watch / Live sidebar micro-badges */
    ".stoat-party-row-btn {",
    "  margin-left: auto;",
    "  flex-shrink: 0;",
    "  display: inline-flex;",
    "  align-items: center;",
    "  gap: 4px;",
    "  padding: 2px 7px;",
    "  border-radius: 999px;",
    "  font-size: 10.5px;",
    "  font-weight: 700;",
    "  line-height: 1.25;",
    "  cursor: pointer;",
    "  letter-spacing: 0.01em;",
    "  border: 1px solid rgba(var(--stoat-ui-accent-rgb), 0.30);",
    "  background: rgba(var(--stoat-ui-accent-rgb), 0.13);",
    "  color: var(--stoat-ui-text);",
    "  transition: background 120ms ease, border-color 120ms ease, filter 120ms ease;",
    "}",
    ".stoat-party-row-btn:hover { filter: brightness(1.14); }",
    ".stoat-party-row-btn.is-watch {",
    "  border-color: rgba(245, 158, 11, 0.34);",
    "  background: rgba(245, 158, 11, 0.13);",
    "  color: #fde68a;",
    "}",
    ".stoat-party-dot {",
    "  width: 5px;",
    "  height: 5px;",
    "  border-radius: 50%;",
    "  background: currentColor;",
    "  opacity: 0.9;",
    "}",
    /* Sleek thin scrollbars */
    "::-webkit-scrollbar { width: 6px; height: 6px; }",
    "::-webkit-scrollbar-track { background: transparent; }",
    "::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.22); border-radius: 999px; }",
    "::-webkit-scrollbar-thumb:hover { background: rgba(148, 163, 184, 0.36); }",
    "@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }"
  ].join("\n");
  document.head.appendChild(minimalBaseStyle);

  const globalStyle = document.createElement("style");
  globalStyle.id = "stoat-global-theme";
  document.head.appendChild(globalStyle);

  const userStyle = document.createElement("style");
  userStyle.id = "stoat-user-theme";
  document.head.appendChild(userStyle);

  const serverStyle = document.createElement("style");
  serverStyle.id = "stoat-server-theme";
  document.head.appendChild(serverStyle);

  const chatStyleEl = document.createElement("style");
  chatStyleEl.id = "stoat-style-preset";
  document.head.appendChild(chatStyleEl);

  const CHAT_STYLE_PRESETS = [
    { id: "default", name: "Minimal Clean", desc: "Calm modern baseline with translucent accents & micro-badges", css: "" },
    { id: "onyx", name: "Minimal Onyx", desc: "Deep OLED #080a0f ink, crisp 1px hairlines & lifted composer", css: ":root { --md-sys-color-surface-container-lowest: #080a0f !important; --md-sys-color-surface-container-low: #0e1118 !important; --md-sys-color-surface: #0e1118 !important; --md-sys-color-surface-container: #111520 !important; --md-sys-color-surface-container-high: #161b29 !important; --md-sys-color-surface-container-highest: #1c2233 !important; --stoat-ui-surface: #0b0e15; --stoat-ui-elevated: #121622; --stoat-ui-border: rgba(255,255,255,0.07); --stoat-ui-border-strong: rgba(255,255,255,0.12); } .dDunuF { background: #080a0f !important; } .cm-editor { border-radius: 12px !important; }" },
    { id: "linear", name: "Linear Slate", desc: "Layered cool-slate elevation inspired by Linear & Discord Ash", css: ":root { --md-sys-color-surface-container-lowest: #0d1017 !important; --md-sys-color-surface-container-low: #131722 !important; --md-sys-color-surface: #131722 !important; --md-sys-color-surface-container: #161b28 !important; --md-sys-color-surface-container-high: #1c2333 !important; --md-sys-color-surface-container-highest: #232c40 !important; --stoat-ui-surface: #111520; --stoat-ui-elevated: #191f2e; --stoat-ui-border: rgba(148,163,184,0.13); --stoat-ui-border-strong: rgba(148,163,184,0.22); } .dDunuF { background: #0d1017 !important; }" },
    { id: "glass", name: "Frosted Glass", desc: "Subtle frosted panels over your wallpaper or theme", css: ".dDunuF { backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); } #stoat-ux-drawer, #stoat-theme-switcher-modal > div, .stoat-ux-card, #stoat-slash-menu, #stoat-watchparty-bar { background: rgba(13, 17, 29, 0.78) !important; backdrop-filter: blur(18px) !important; -webkit-backdrop-filter: blur(18px) !important; }" },
    { id: "cozy", name: "Cozy Bubbles", desc: "Soft rounded message cards", css: "[data-stoat-msg-id] { background: color-mix(in srgb, var(--md-sys-color-surface-container-high, #1e2436) 62%, transparent) !important; border: 1px solid rgba(255,255,255,0.06) !important; border-radius: 12px !important; padding: 6px 12px !important; margin: 3px 8px !important; }" },
    { id: "compact", name: "Compact Discord", desc: "Tighter vertical rhythm", css: "[data-stoat-msg-id] { padding-top: 1px !important; padding-bottom: 1px !important; line-height: 1.28 !important; font-size: 13.5px !important; }" },
    { id: "mono", name: "Retro Mono", desc: "Clean monospace typography", css: ".dDunuF, .dDunuF [data-stoat-msg-id], .cm-content { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important; }" }
  ];

  function getActiveRouteIds() {
    const p = window.location.pathname || "";
    const sm = p.match(/\/server\/([0-9A-Z]{26})/);
    const cm = p.match(/\/channel\/([0-9A-Z]{26})/);
    return {
      serverId: sm ? sm[1] : "",
      channelId: cm ? cm[1] : ""
    };
  }

  function stampRouteAttrs() {
    const { serverId, channelId } = getActiveRouteIds();
    const root = document.documentElement;
    if (root && root.dataset) {
      if (root.dataset.stoatServer !== serverId) root.dataset.stoatServer = serverId;
      if (root.dataset.stoatChannel !== channelId) root.dataset.stoatChannel = channelId;
    }
    return { serverId, channelId };
  }

  function getChatStyleChoice(uid) {
    try {
      return localStorage.getItem("stoat_style_preset_" + (uid || "anon")) || "default";
    } catch {
      return "default";
    }
  }

  function applyChatStylePreset(uid, styleId) {
    const id = styleId || getChatStyleChoice(uid);
    try {
      localStorage.setItem("stoat_style_preset_" + (uid || "anon"), id);
    } catch {}
    const found = CHAT_STYLE_PRESETS.find(p => p.id === id) || CHAT_STYLE_PRESETS[0];
    if (chatStyleEl.textContent !== found.css) chatStyleEl.textContent = found.css;
  }

  let lastGlobalCss = "";
  let lastServerCss = "";
  let lastServerId = "";
  let lastUserCss = "";
  let cachedThemeCatalog = null;
  let cachedCatalogSrv = "";

  async function fetchThemeCatalog(force = false, serverIdArg = "") {
    const srvId = serverIdArg || getActiveRouteIds().serverId || "";
    if (cachedThemeCatalog && !force && cachedCatalogSrv === srvId) return cachedThemeCatalog;
    let shared = [];
    let srvThemes = [];
    try {
      const res = await fetch("/themes/catalog.json?t=" + Date.now(), { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.themes)) {
          shared = data.themes.filter(t => !t.serverId || t.serverId === srvId);
        }
      }
    } catch {}
    if (srvId) {
      try {
        const sr = await fetch("/themes/catalog-" + srvId + ".json?t=" + Date.now(), { cache: "no-store" });
        if (sr.ok) {
          const sd = await sr.json();
          if (sd && Array.isArray(sd.themes)) srvThemes = sd.themes;
        }
      } catch {}
    }
    const merged = [...srvThemes];
    const seen = new Set(srvThemes.map(t => t.id));
    for (const t of shared) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        merged.push(t);
      }
    }
    cachedThemeCatalog = merged;
    cachedCatalogSrv = srvId;
    return merged;
  }

  function getThemeChoice(uid, serverIdArg) {
    const srvId = serverIdArg || getActiveRouteIds().serverId || "";
    try {
      if (srvId) {
        const perSrv = localStorage.getItem("stoat_theme_choice_" + (uid || "anon") + "_" + srvId);
        if (perSrv) return perSrv;
      }
      return localStorage.getItem("stoat_theme_choice_" + (uid || "anon")) || "server";
    } catch {
      return "server";
    }
  }

  function setThemeChoice(uid, choice, serverIdArg) {
    const srvId = serverIdArg || getActiveRouteIds().serverId || "";
    try {
      if (srvId) {
        localStorage.setItem("stoat_theme_choice_" + (uid || "anon") + "_" + srvId, choice);
      } else {
        localStorage.setItem("stoat_theme_choice_" + (uid || "anon"), choice);
      }
    } catch {}
    syncThemes(true);
  }

  async function fetchCssSafe(url) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) return "";
      const txt = await r.text();
      if (txt.trim().startsWith("<!DOCTYPE") || txt.trim().startsWith("<html")) return "";
      return txt;
    } catch {
      return "";
    }
  }

  async function syncThemes(forceApply = false) {
    const { serverId } = stampRouteAttrs();
    const uid = getUserId();
    applyChatStylePreset(uid);

    const gText = await fetchCssSafe("/themes/global.css?t=" + Date.now());
    if (gText !== lastGlobalCss) {
      lastGlobalCss = gText;
      globalStyle.textContent = gText;
    }

    // Per-server default theme (never leaks across servers)
    let srvDefaultCss = "";
    if (serverId) {
      srvDefaultCss = await fetchCssSafe("/themes/server-" + serverId + ".css?t=" + Date.now());
    }
    if (forceApply || serverId !== lastServerId || srvDefaultCss !== lastServerCss) {
      lastServerId = serverId;
      lastServerCss = srvDefaultCss;
      serverStyle.textContent = srvDefaultCss;
    }

    // Per-server personal theme (/themes/<uid>-<serverId>.css) with fallback to /themes/<uid>.css
    let userServerCss = "";
    if (uid) {
      if (serverId) {
        userServerCss = await fetchCssSafe("/themes/" + uid + "-" + serverId + ".css?t=" + Date.now());
      }
      if (!userServerCss.trim()) {
        userServerCss = await fetchCssSafe("/themes/" + uid + ".css?t=" + Date.now());
      }

      try {
        const sigKey = "stoat_server_css_sig_" + uid + (serverId ? "_" + serverId : "");
        const prevSig = localStorage.getItem(sigKey);
        const curSig = userServerCss ? (userServerCss.length + ":" + userServerCss.slice(0, 80)) : "empty";
        if (prevSig !== null && prevSig !== curSig && userServerCss.trim().length > 0) {
          setThemeChoice(uid, "server", serverId);
        }
        localStorage.setItem(sigKey, curSig);
      } catch {}
    }

    const choice = getThemeChoice(uid, serverId);
    let targetCss = "";
    if (choice === "off") {
      targetCss = "";
    } else if (choice.startsWith("preset:")) {
      const presetId = choice.slice("preset:".length);
      const themes = await fetchThemeCatalog(false, serverId);
      const found = themes.find(t => t.id === presetId);
      targetCss = found && found.css ? found.css : userServerCss;
    } else {
      targetCss = userServerCss;
    }

    if (forceApply || targetCss !== lastUserCss) {
      lastUserCss = targetCss;
      userStyle.textContent = targetCss;
    }
  }

  function openThemeSwitcherModal() {
    const existing = document.getElementById("stoat-theme-switcher-modal");
    if (existing) {
      existing.remove();
      return;
    }
    const { serverId } = stampRouteAttrs();
    const uid = getUserId();
    const overlay = document.createElement("div");
    overlay.id = "stoat-theme-switcher-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(4,6,14,0.82);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:calc(16px + env(safe-area-inset-top,0px)) 16px calc(16px + env(safe-area-inset-bottom,0px));font-family:system-ui,-apple-system,sans-serif;";
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.remove();
    });

    const card = document.createElement("div");
    card.style.cssText = "width:min(700px, 96vw);max-height:86vh;background:#0d101b;border:1px solid rgba(255,255,255,0.14);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,0.85);display:flex;flex-direction:column;overflow:hidden;color:#f8fafc;";

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:14px 18px;background:rgba(255,255,255,0.04);border-bottom:1px solid rgba(255,255,255,0.08);";
    header.innerHTML = '<div style="display:flex;align-items:center;gap:10px;"><span style="font-size:20px;">🎨</span><div><div style="font-weight:800;font-size:15px;color:#fff;">Theme Gallery &amp; Chat Styles</div><div style="font-size:11px;color:#94a3b8;">Saved separately per server — customize presets in #' + escapeHtml(CUSTOMIZATION_CHANNEL_NAME) + '!</div></div></div>';
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "✕";
    closeBtn.style.cssText = "padding:5px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.08);color:#fff;cursor:pointer;font-weight:700;font-size:12px;";
    closeBtn.onclick = () => overlay.remove();
    header.appendChild(closeBtn);

    // Chat Style & Font Preset pills
    const styleBar = document.createElement("div");
    styleBar.style.cssText = "padding:10px 16px;background:rgba(255,255,255,0.025);border-bottom:1px solid rgba(255,255,255,0.08);display:flex;flex-wrap:wrap;align-items:center;gap:6px;";

    function renderStyleBar() {
      const activeStyle = getChatStyleChoice(uid);
      styleBar.innerHTML = '<span style="font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:0.05em;margin-right:4px;">Chat Style:</span>';
      for (const sp of CHAT_STYLE_PRESETS) {
        const isOn = activeStyle === sp.id;
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = (isOn ? "✓ " : "") + sp.name;
        b.title = sp.desc;
        b.style.cssText = "padding:5px 10px;border-radius:999px;font-size:11.5px;font-weight:700;cursor:pointer;border:1px solid " + (isOn ? "#38bdf8" : "rgba(255,255,255,0.15)") + ";background:" + (isOn ? "rgba(56,189,248,0.22)" : "rgba(255,255,255,0.05)") + ";color:" + (isOn ? "#e0f2fe" : "#cbd5e1") + ";";
        b.onclick = () => {
          applyChatStylePreset(uid, sp.id);
          renderStyleBar();
        };
        styleBar.appendChild(b);
      }
    }
    renderStyleBar();

    const body = document.createElement("div");
    body.style.cssText = "padding:16px;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill, minmax(275px, 1fr));gap:12px;";

    function renderCards(themes) {
      body.innerHTML = "";
      const currentChoice = getThemeChoice(uid, serverId);

      const allOptions = [
        {
          choice: "server",
          name: "✨ My #customization Theme",
          author: "Personal Bot Theme",
          desc: "Follows your personal or per-server theme from #" + CUSTOMIZATION_CHANNEL_NAME + ".",
          swatches: ["#140e24", "#c084fc", "#38bdf8", "#f59e0b"]
        },
        {
          choice: "off",
          name: "🌑 Stoat Default (Off)",
          author: "Original UI",
          desc: "Clean, un-themed Stoat default dark appearance for this server.",
          swatches: ["#111217", "#3b82f6", "#64748b", "#e2e8f0"]
        },
        ...themes.map(t => ({
          choice: "preset:" + t.id,
          name: t.name,
          author: t.author || "Server Preset",
          desc: t.desc || "",
          swatches: Array.isArray(t.swatches) ? t.swatches : ["#090710", "#ff2a85", "#00f0ff", "#fcee0a"]
        }))
      ];

      for (const opt of allOptions) {
        const isSelected = currentChoice === opt.choice;
        const item = document.createElement("div");
        item.style.cssText = "padding:13px;border-radius:12px;cursor:pointer;transition:transform 0.12s,border-color 0.12s;display:flex;flex-direction:column;gap:8px;background:" + (isSelected ? "rgba(59,130,246,0.16)" : "rgba(255,255,255,0.04)") + ";border:2px solid " + (isSelected ? "#60a5fa" : "rgba(255,255,255,0.08)") + ";";
        const swatchHtml = (opt.swatches || []).map(c => '<span style="width:18px;height:18px;border-radius:50%;background:' + sanitizeCssColor(c) + ';border:1px solid rgba(255,255,255,0.28);display:inline-block;"></span>').join("");
        item.innerHTML =
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
            '<div style="font-weight:800;font-size:13px;color:#fff;">' + escapeHtml(opt.name) + '</div>' +
            (isSelected ? '<span style="padding:2px 8px;border-radius:999px;background:#2563eb;color:#fff;font-size:10px;font-weight:800;">✓ Active</span>' : '<span style="font-size:10px;color:#94a3b8;">' + escapeHtml(opt.author) + '</span>') +
          '</div>' +
          '<div style="font-size:11px;color:#cbd5e1;line-height:1.35;">' + escapeHtml(opt.desc) + '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:2px;">' +
            '<div style="display:flex;gap:5px;">' + swatchHtml + '</div>' +
            '<span style="font-size:11px;font-weight:700;color:' + (isSelected ? '#93c5fd' : '#cbd5e1') + ';">' + (isSelected ? 'Applied' : 'Apply →') + '</span>' +
          '</div>';
        item.onclick = () => {
          setThemeChoice(uid, opt.choice, serverId);
          renderCards(themes);
        };
        body.appendChild(item);
      }
    }

    renderCards((cachedCatalogSrv === serverId && cachedThemeCatalog) || []);
    fetchThemeCatalog(true, serverId).then(themes => renderCards(themes));

    card.appendChild(header);
    card.appendChild(styleBar);
    card.appendChild(body);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  // Re-sync route attributes quickly on SPA navigation
  setInterval(() => {
    const prevSrv = document.documentElement?.dataset?.stoatServer || "";
    const cur = stampRouteAttrs();
    if (cur.serverId !== prevSrv) syncThemes(true);
  }, 600);

  function tagTypingBars() {
    try {
      if (document.getElementById("stoat-watch-party-modal")) return;
      const spans = document.querySelectorAll("span, div");
      for (let i = 0; i < spans.length; i++) {
        const el = spans[i];
        if (el.children.length === 0 && el.textContent && el.textContent.includes(" typing")) {
          if (!el.classList.contains("stoat-typing-active")) {
            el.classList.add("stoat-typing-active");
          }
        }
      }
    } catch {}
  }

  // Fix Stoat's "New messages since ... Jump to the beginning" top bar (nFe)
  // so it doesn't yank users back to old history or stay stuck when already at the bottom.
  function fixUnreadJumpBanner() {
    try {
      const spans = document.querySelectorAll("main span");
      for (let i = 0; i < spans.length; i++) {
        const sp = spans[i];
        const txt = sp.textContent || "";
        if (txt === "Jump to the beginning" || txt === "Dismiss ✓") {
          const bar = sp.parentElement;
          if (!bar) continue;
          if (txt === "Jump to the beginning") {
            sp.textContent = "Dismiss ✓";
          }
          // Last child of bar is the rFe close/dismiss button div
          const dismissBtn = bar.lastElementChild;
          if (!bar.dataset.stoatUnreadFixed) {
            bar.dataset.stoatUnreadFixed = "1";
            bar.title = "Click to dismiss notification and stay at latest messages";
            bar.addEventListener("click", (ev) => {
              if (dismissBtn && !dismissBtn.contains(ev.target)) {
                ev.stopPropagation();
                ev.preventDefault();
                try { dismissBtn.click(); } catch (e) {}
              }
            }, true);
          }
          // If window is focused and user is already viewing the bottom of the chat, auto-dismiss after 3s
          if (document.hasFocus() && dismissBtn) {
            if (!bar.dataset.stoatSeenAt) {
              bar.dataset.stoatSeenAt = String(Date.now());
            } else if (Date.now() - Number(bar.dataset.stoatSeenAt) > 3000) {
              try { dismissBtn.click(); } catch (e) {}
            }
          }
        }
      }
    } catch {}
  }

  // 3. iOS/iPadOS Safari <video> thumbnail enhancer:
  // Attaches server-extracted poster.jpg and ?v=4#t=0.001 so videos show a preview frame behind the Play icon.
  function enhanceVideos() {
    try {
      const videos = document.querySelectorAll("video");
      const now = Date.now();
      for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        if (v.id === "stoat-wp-video") continue;
        const rawSrc = v.getAttribute("src") || v.currentSrc || "";
        if (!rawSrc) continue;
        const m = rawSrc.match(/\/autumn\/attachments\/([^/?#]+)\//);
        if (!m) continue;
        const attId = m[1];

        if (v.dataset.stoatVideoV4 !== "1") {
          v.dataset.stoatVideoV4 = "1";
          v.setAttribute("playsinline", "");
          v.setAttribute("webkit-playsinline", "");
          const posterUrl = "/autumn/attachments/" + attId + "/poster.jpg?v=4";
          v.setAttribute("poster", posterUrl);
          v.poster = posterUrl;

          const cleanSrc = rawSrc.split("#")[0].split("?")[0];
          const newSrc = cleanSrc + "?v=4#t=0.001";
          if (rawSrc !== newSrc) {
            v.setAttribute("src", newSrc);
            if (v.paused && v.currentTime === 0) {
              try { v.load(); } catch {}
            }
          }
        }

        if (v.dataset.stoatPosterReady === "1") continue;
        const attempts = parseInt(v.dataset.stoatPosterAttempts || "0", 10);
        if (attempts >= 45) continue;
        const nextTry = parseInt(v.dataset.stoatPosterNext || "0", 10);
        if (now < nextTry) continue;

        v.dataset.stoatPosterAttempts = String(attempts + 1);
        v.dataset.stoatPosterNext = String(now + 2500);

        const posterUrl = "/autumn/attachments/" + attId + "/poster.jpg?v=4";
        const probe = new Image();
        probe.onload = function() {
          v.setAttribute("poster", posterUrl);
          v.poster = posterUrl;
          v.dataset.stoatPosterReady = "1";
        };
        probe.src = posterUrl;
      }
    } catch {}
  }



  syncThemes();
  setTimeout(() => syncWebPushSubscription(false), 1500);
  setInterval(() => syncWebPushSubscription(false), 20000);
  setInterval(syncThemes, 6000);
  // =========================================================================
  // QUICK REACTIONS BAR, FREQUENT EMOJI MEMORY & PICKER ENHANCEMENTS
  // =========================================================================
  const FREQ_STORAGE_KEY = "stoat_reaction_freq_v1";
  const DEFAULT_QUICK_EMOJIS = ["👍", "❤️", "😂", "🔥", "😮", "😢", "👏", "🎉"];

  function loadReactionFreq() {
    try {
      const raw = localStorage.getItem(FREQ_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch (_) {}
    return {};
  }

  function recordReactionUsage(emoji) {
    if (!emoji || typeof emoji !== "string") return;
    try {
      const freq = loadReactionFreq();
      const prev = freq[emoji] || { count: 0, last: 0 };
      freq[emoji] = {
        count: (Number(prev.count) || 0) + 1,
        last: Date.now()
      };
      localStorage.setItem(FREQ_STORAGE_KEY, JSON.stringify(freq));
    } catch (_) {}
  }

  function getTopReactions(limit = 6) {
    const freq = loadReactionFreq();
    const ranked = Object.keys(freq)
      .filter((k) => k && freq[k] && freq[k].count > 0)
      .sort((a, b) => {
        const dc = (freq[b].count || 0) - (freq[a].count || 0);
        if (dc !== 0) return dc;
        return (freq[b].last || 0) - (freq[a].last || 0);
      });
    const out = [];
    for (const em of ranked) {
      if (out.length >= limit) break;
      if (!out.includes(em)) out.push(em);
    }
    for (const defEm of DEFAULT_QUICK_EMOJIS) {
      if (out.length >= limit) break;
      if (!out.includes(defEm)) out.push(defEm);
    }
    return out;
  }

  function isCustomEmojiId(em) {
    return typeof em === "string" && em.length === 26 && /^[0-9A-Z]{26}$/.test(em);
  }

  function renderEmojiVisual(em, sizePx = 22) {
    if (isCustomEmojiId(em)) {
      const img = document.createElement("img");
      img.src = "/autumn/emojis/" + em;
      img.alt = ":" + em + ":";
      img.style.cssText = "width:" + sizePx + "px;height:" + sizePx + "px;object-fit:contain;display:block;pointer-events:none;";
      return img;
    }
    const span = document.createElement("span");
    span.textContent = em;
    span.style.cssText = "font-size:" + sizePx + "px;line-height:1;display:block;pointer-events:none;user-select:none;";
    return span;
  }

  let reactionToastTimer = null;
  function showReactionToast(emoji, added) {
    let toast = document.getElementById("stoat-reaction-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "stoat-reaction-toast";
      toast.style.cssText = [
        "position:fixed",
        "bottom:74px",
        "left:50%",
        "transform:translateX(-50%) translateY(8px)",
        "z-index:2147483646",
        "display:flex",
        "align-items:center",
        "gap:8px",
        "padding:7px 14px",
        "border-radius:999px",
        "background:rgba(15,23,42,0.94)",
        "border:1px solid rgba(56,189,248,0.45)",
        "color:#f8fafc",
        "font-size:13px",
        "font-weight:600",
        "box-shadow:0 8px 24px rgba(0,0,0,0.45)",
        "pointer-events:none",
        "opacity:0",
        "transition:opacity 0.16s ease, transform 0.16s ease"
      ].join(";");
      document.body.appendChild(toast);
    }
    toast.innerHTML = "";
    const badge = document.createElement("span");
    badge.textContent = added ? "✓ Added" : "Removed";
    badge.style.color = added ? "#38bdf8" : "#94a3b8";
    toast.appendChild(badge);
    toast.appendChild(renderEmojiVisual(emoji, 18));
    requestAnimationFrame(() => {
      toast.style.opacity = "1";
      toast.style.transform = "translateX(-50%) translateY(0)";
    });
    if (reactionToastTimer) clearTimeout(reactionToastTimer);
    reactionToastTimer = setTimeout(() => {
      if (toast) {
        toast.style.opacity = "0";
        toast.style.transform = "translateX(-50%) translateY(8px)";
      }
    }, 1350);
  }

  window.__stoatOnPickedReaction = function (emoji, added) {
    if (added) {
      recordReactionUsage(emoji);
    }
    showReactionToast(emoji, added);
    closeQuickReactBar();
  };

  let activeQuickMsgId = null;
  let lastContextMenuAt = 0;

  function closeQuickReactBar() {
    activeQuickMsgId = null;
    const bar = document.getElementById("stoat-quick-react-bar");
    if (bar) bar.remove();
  }

  function hasUserReacted(msg, userId, emoji) {
    try {
      const uid = userId || getCurrentUserId();
      if (!msg || !msg.reactions || !uid) return false;
      const setOrMap = msg.reactions.get ? msg.reactions.get(emoji) : null;
      if (!setOrMap) return false;
      if (typeof setOrMap.has === "function") return setOrMap.has(uid);
      if (Array.isArray(setOrMap)) return setOrMap.includes(uid);
    } catch (_) {}
    return false;
  }

  function toggleMessageReaction(msg, userId, emoji) {
    if (!msg) return;
    const uid = userId || getCurrentUserId();
    const already = hasUserReacted(msg, uid, emoji);
    try {
      if (already) {
        msg.unreact(emoji);
      } else {
        msg.react(emoji);
      }
      window.__stoatOnPickedReaction(emoji, !already, msg);
    } catch (_) {}
  }

  function openQuickReactBar(msgEl, clickEv) {
    const msg = msgEl.__stoatMsg;
    const picker = msgEl.__stoatPicker;
    const uid = msgEl.__stoatUserId || getCurrentUserId();
    if (!msg) return;

    try {
      if (msg.channel && typeof msg.channel.havePermission === "function" && !msg.channel.havePermission("React")) {
        return;
      }
    } catch (_) {}

    if (activeQuickMsgId === msg.id && document.getElementById("stoat-quick-react-bar")) {
      closeQuickReactBar();
      return;
    }

    closeQuickReactBar();
    activeQuickMsgId = msg.id;

    const bar = document.createElement("div");
    bar.id = "stoat-quick-react-bar";
    bar.style.cssText = [
      "position:fixed",
      "left:0px",
      "top:0px",
      "z-index:2147483640",
      "display:flex",
      "align-items:center",
      "gap:4px",
      "padding:5px 7px",
      "box-sizing:border-box",
      "max-width:calc(100vw - 24px)",
      "border-radius:999px",
      "background:rgba(15,23,42,0.96)",
      "backdrop-filter:blur(12px)",
      "-webkit-backdrop-filter:blur(12px)",
      "border:1px solid rgba(148,163,184,0.28)",
      "box-shadow:0 10px 28px rgba(0,0,0,0.52), 0 0 0 1px rgba(255,255,255,0.05)",
      "user-select:none",
      "-webkit-user-select:none",
      "transform:scale(0.94)",
      "transform-origin:center center",
      "opacity:0",
      "transition:transform 0.12s cubic-bezier(0.2,0,0,1), opacity 0.12s ease"
    ].join(";");

    const topEmojis = getTopReactions(6);
    topEmojis.forEach((em) => {
      const selected = hasUserReacted(msg, uid, em);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = selected ? "Click to remove reaction" : "React with " + em;
      btn.style.cssText = [
        "position:relative",
        "width:36px",
        "height:36px",
        "flex-shrink:0",
        "border-radius:50%",
        "display:flex",
        "align-items:center",
        "justify-content:center",
        "cursor:pointer",
        "padding:0",
        "outline:none",
        "transition:transform 0.12s ease, background 0.12s ease, border-color 0.12s ease",
        selected
          ? "background:rgba(56,189,248,0.22);border:2px solid #38bdf8;box-shadow:0 0 10px rgba(56,189,248,0.32);"
          : "background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.08);"
      ].join(";");

      btn.appendChild(renderEmojiVisual(em, 21));

      if (selected) {
        const check = document.createElement("span");
        check.textContent = "✓";
        check.style.cssText = [
          "position:absolute",
          "right:-2px",
          "bottom:-2px",
          "width:15px",
          "height:15px",
          "border-radius:50%",
          "background:#0284c7",
          "color:#ffffff",
          "font-size:10px",
          "font-weight:800",
          "display:flex",
          "align-items:center",
          "justify-content:center",
          "border:1.5px solid #0f172a",
          "pointer-events:none"
        ].join(";");
        btn.appendChild(check);
      }

      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleMessageReaction(msg, uid, em);
      });
      bar.appendChild(btn);
    });

    const div = document.createElement("div");
    div.style.cssText = "width:1px;height:24px;background:rgba(148,163,184,0.25);margin:0 2px;";
    bar.appendChild(div);

    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.title = "See all emojis";
    moreBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>';
    moreBtn.style.cssText = [
      "width:36px",
      "height:36px",
      "flex-shrink:0",
      "border-radius:50%",
      "display:flex",
      "align-items:center",
      "justify-content:center",
      "cursor:pointer",
      "padding:0",
      "border:1px solid rgba(255,255,255,0.12)",
      "background:rgba(255,255,255,0.08)",
      "color:#e2e8f0",
      "transition:background 0.12s ease, transform 0.12s ease"
    ].join(";");
    moreBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeQuickReactBar();
      if (picker && typeof picker.onClickEmoji === "function") {
        window.__stoatActiveReactionTarget = {
          msg: msg,
          userId: uid,
          close: () => picker.close && picker.close()
        };
        picker.onClickEmoji(e, msgEl);
        setTimeout(syncReactionPickerUi, 40);
      }
    });
    bar.appendChild(moreBtn);

    document.body.appendChild(bar);

    const msgRect = msgEl.getBoundingClientRect();
    const docW = document.documentElement ? document.documentElement.clientWidth : 0;
    const vw = docW > 0 ? Math.min(window.innerWidth || docW, docW) : (window.innerWidth || 360);
    const vh = window.innerHeight || 640;
    const barW = bar.offsetWidth || 296;
    const barH = bar.offsetHeight || 48;

    let minTop = 10;
    const activeVideoModal = document.getElementById("stoat-watch-party-modal");
    if (activeVideoModal && activeVideoModal.dataset.dockMode === "theater") {
      const vr = activeVideoModal.getBoundingClientRect();
      if (vr.bottom > minTop && vr.bottom < vh * 0.75) {
        minTop = Math.round(vr.bottom + 8);
      }
    }

    let top = Math.round(msgRect.top - barH - 6);
    if (top < minTop) {
      top = Math.min(vh - barH - 12, Math.max(minTop, Math.round(msgRect.bottom + 6)));
    }
    let left;
    if (vw <= 520) {
      left = Math.round((vw - barW) / 2);
    } else {
      const anchorX = (clickEv && typeof clickEv.clientX === "number" && clickEv.clientX > 0)
        ? clickEv.clientX
        : (msgRect.left + Math.min(msgRect.width * 0.4, 160));
      left = Math.round(anchorX - barW * 0.5);
    }
    left = Math.max(12, Math.min(vw - barW - 12, left));

    bar.style.top = top + "px";
    bar.style.left = left + "px";

    requestAnimationFrame(() => {
      bar.style.opacity = "1";
      bar.style.transform = "scale(1)";
    });
  }

  function syncReactionPickerUi() {
    if (!document.getElementById("stoat-reaction-picker-css")) {
      const st = document.createElement("style");
      st.id = "stoat-reaction-picker-css";
      st.textContent = '#floating [data-emoji-id].stoat-emoji-selected { background: rgba(56, 189, 248, 0.24) !important; box-shadow: inset 0 0 0 2px #38bdf8 !important; border-radius: 8px !important; } #floating [data-emoji-id].stoat-emoji-selected::after { content: "✓"; position: absolute; right: 1px; bottom: 1px; width: 13px; height: 13px; border-radius: 50%; background: #0284c7; color: #fff; font-size: 9px; font-weight: 800; display: flex; align-items: center; justify-content: center; line-height: 1; pointer-events: none; }';
      document.head.appendChild(st);
    }

    const floating = document.getElementById("floating");
    if (!floating) return;
    const searchInput = floating.querySelector('input[placeholder*="Search for emojis"]');
    const target = window.__stoatActiveReactionTarget;

    if (!searchInput || !target || !target.msg) {
      const oldFreq = document.getElementById("stoat-picker-freq-bar");
      if (oldFreq) oldFreq.remove();
      return;
    }

    const msg = target.msg;
    const uid = target.userId || getCurrentUserId();

    const searchWrap = searchInput.closest("div")?.parentElement || searchInput.parentElement;
    let freqBar = document.getElementById("stoat-picker-freq-bar");
    if (searchWrap && !freqBar) {
      freqBar = document.createElement("div");
      freqBar.id = "stoat-picker-freq-bar";
      freqBar.style.cssText = [
        "display:flex",
        "flex-direction:column",
        "gap:5px",
        "padding:6px 12px 8px 12px",
        "margin:0 8px",
        "border-radius:10px",
        "background:rgba(15,23,42,0.55)",
        "border:1px solid rgba(148,163,184,0.18)",
        "flex-shrink:0"
      ].join(";");
      searchWrap.insertAdjacentElement("afterend", freqBar);
    }

    if (freqBar) {
      const top8 = getTopReactions(8);
      const sig = top8.map((e) => e + ":" + (hasUserReacted(msg, uid, e) ? "1" : "0")).join("|");
      if (freqBar.dataset.sig !== sig) {
        freqBar.dataset.sig = sig;
        freqBar.innerHTML = "";
        const label = document.createElement("div");
        label.textContent = "★ FREQUENTLY USED (TAP TO TOGGLE)";
        label.style.cssText = "font-size:10px;font-weight:700;letter-spacing:0.06em;color:#94a3b8;";
        freqBar.appendChild(label);

        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:4px;";
        top8.forEach((em) => {
          const sel = hasUserReacted(msg, uid, em);
          const b = document.createElement("button");
          b.type = "button";
          b.style.cssText = [
            "position:relative",
            "width:34px",
            "height:34px",
            "border-radius:8px",
            "display:flex",
            "align-items:center",
            "justify-content:center",
            "cursor:pointer",
            "padding:0",
            sel
              ? "background:rgba(56,189,248,0.24);border:2px solid #38bdf8;"
              : "background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);"
          ].join(";");
          b.appendChild(renderEmojiVisual(em, 20));
          if (sel) {
            const c = document.createElement("span");
            c.textContent = "✓";
            c.style.cssText = "position:absolute;right:-2px;bottom:-2px;width:13px;height:13px;border-radius:50%;background:#0284c7;color:#fff;font-size:9px;font-weight:800;display:flex;align-items:center;justify-content:center;";
            b.appendChild(c);
          }
          b.addEventListener("mousedown", (ev) => {
            ev.stopPropagation();
          });
          b.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            toggleMessageReaction(msg, uid, em);
            if (target.close) target.close();
          });
          row.appendChild(b);
        });
        freqBar.appendChild(row);
      }
    }

    const cells = floating.querySelectorAll("[data-emoji-id]");
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const em = cell.getAttribute("data-emoji-id");
      if (!em) continue;
      const sel = hasUserReacted(msg, uid, em);
      if (sel) {
        cell.classList.add("stoat-emoji-selected");
      } else {
        cell.classList.remove("stoat-emoji-selected");
      }
    }
  }

  function initQuickReactions() {
    if (window.__stoatQuickReactionsBound) return;
    window.__stoatQuickReactionsBound = true;

    document.addEventListener("contextmenu", () => {
      lastContextMenuAt = Date.now();
      closeQuickReactBar();
    }, true);

    document.addEventListener("scroll", () => {
      if (activeQuickMsgId) closeQuickReactBar();
    }, true);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeQuickReactBar();
    });

    document.addEventListener("click", (ev) => {
      const bar = document.getElementById("stoat-quick-react-bar");
      if (bar && bar.contains(ev.target)) return;

      if (Date.now() - lastContextMenuAt < 550) return;
      if (ev.button && ev.button !== 0) return;

      try {
        const sel = window.getSelection ? window.getSelection() : null;
        if (sel && sel.toString && sel.toString().trim().length > 0) return;
      } catch (_) {}

      const t = ev.target;
      if (!t || !t.closest) {
        closeQuickReactBar();
        return;
      }

      if (
        t.closest("#floating") ||
        t.closest("#stoat-watch-party-modal") ||
        t.closest(".Toolbar") ||
        t.closest("a, button, [role='button'], input, textarea, select, img, video, audio, canvas, pre, code")
      ) {
        closeQuickReactBar();
        return;
      }

      const msgEl = t.closest("[data-stoat-msg-id]");
      if (!msgEl) {
        closeQuickReactBar();
        return;
      }

      const msgRect = msgEl.getBoundingClientRect();
      if (ev.clientX && ev.clientX - msgRect.left < 56) {
        closeQuickReactBar();
        return;
      }
      try {
        let cur = t;
        while (cur && cur !== msgEl) {
          if (cur.classList && cur.classList.contains("add")) {
            closeQuickReactBar();
            return;
          }
          if (cur.parentElement && cur.parentElement.querySelector && cur.parentElement.querySelector(":scope > .add")) {
            closeQuickReactBar();
            return;
          }
          const cs = window.getComputedStyle(cur);
          if (cs && cs.cursor === "pointer") {
            closeQuickReactBar();
            return;
          }
          cur = cur.parentElement;
        }
      } catch (_) {}

      openQuickReactBar(msgEl, ev);
    });

    setInterval(syncReactionPickerUi, 220);
  }

  initQuickReactions();
  fixUnreadJumpBanner();
  setInterval(fixUnreadJumpBanner, 800);
  setInterval(tagTypingBars, 2000);
  setInterval(enhanceVideos, 2000);

  window.__stoatUX = {
    openThemeSwitcher: () => openThemeSwitcherModal(),
    openWatchParty: (room, label) => window.__stoatWatchParty && window.__stoatWatchParty.open(room, label)
  };
})();
