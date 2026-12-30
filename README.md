# Stoat Plus (`stoat-plus`)

A drop-in, zero-compile enhancement suite for self-hosted **[Stoat](https://github.com/stoatchat/self-hosted)** (`v0.16.6` / `for-web v0.19.1+`) deployments. Built to work cleanly on top of official Docker images without rebuilding Rust or SolidJS containers.

Companion native forks (rebased onto current upstream):
- [`RobBott/stoatchat`](https://github.com/RobBott/stoatchat) — Rust backend patches (`#1108` invite-only registration, `#1110` TextChannel WebPush recipients in `pushd`, inline Safari media headers)
- [`RobBott/for-web`](https://github.com/RobBott/for-web) — Native SolidJS theme presets, quick reaction bar, mobile pinch-to-zoom, and iOS video frame thumbnails
- [`RobBott/self-hosted`](https://github.com/RobBott/self-hosted) — Hardened `generate_config.sh` (`-pubout` VAPID public key extraction)

---

## What's Included

### 1. "All Messages" & Voice-Join WebPush Relay (`push-relay/`)
Upstream Stoat currently only sends WebPush notifications for DMs and explicit `@mentions` — ignoring `"All Messages"` on server text channels (`stoatchat/stoatchat#1110`).
- Direct-network Node.js relay (`stoat-push-relay.cjs`) — **no `docker.sock` required**
- Connects directly to MongoDB and Valkey/Redis (using non-blocking `SCAN`) over the Docker network
- Multi-server isolated; strictly respects per-channel and per-server mute / `"mention"` / `"none"` / `"all"` notification settings
- Publishes slim notification payloads straight to RabbitMQ so `pushd` delivers them reliably without hitting payload size limits

### 2. Discord-Style UX Pack (`web/discord-ux.js`)
- **Explorer Drawer:** Pins, Media, Links, and Saved Messages tabs
- **Reply-Chain Thread Drawer** (`Thread` action on replies)
- **Forward Message Modal** (scoped to the current server)
- **Reaction-Voted Polls** (`/poll`)
- **Voice Notes Recorder** (`/voice`) + **WebRTC Voice Noise Suppression** toggle & **Mute/Deafen hotkeys** (`Ctrl+Shift+M/D` or `Alt+M/D`)
- **Spoiler Media Blur** (`[spoiler]`, `||spoiler||`, `/spoiler`, `SPOILER_` prefix)
- **Slash-Command Palette** (`/poll`, `/voice`, `/pins`, `/party`, `/theme`, etc.)
- **Scheduled Events & Personal DM Reminders UI** hooks

### 3. Modern Minimal Design & Theme Studio (`web/custom-themes.js`)
- Built-in theme gallery & chat style presets saved per user and per server
- Quick Reaction bar on tap/hover with favorite emoji frequency memory
- Auto-closing emoji picker with active reaction checkmarks
- Mobile Safari / Android video thumbnail & inline playback helpers
- Optional automatic WebPush subscription sync (configured via `vapidPublicKey`)

### 4. Generic Synced Watch Party Player (`watch-party/` + `web/watch-party.js`)
- Zero-dependency Node.js room sync server (`watch-party/server.mjs`)
- Isolated per-channel/per-server rooms with **Play / Pause / Seek / Queue** sync and drift correction
- Supports direct **MP4/WebM**, **HLS (`.m3u8`)** (via Safari native HLS or lazy-loaded `hls.js`), and **YouTube** (`youtube-nocookie.com` embed)
- Client-side playback only — media URLs are **never** proxied through your server
- Optional Stoat `x-session-token` auth verification against `STOAT_API_URL`

### 5. Self-Hosted Ops Toolkit (`ops/`)
- `stoat-media-optimizer.sh` — Background FFmpeg transcoding (VAAPI with libx264 fallback) to universal 8-bit H.264 `+faststart` + `poster.jpg` extraction + automatic garbage collection of deleted attachments
- `stoat-watchdog.sh` — Cron-safe self-healer for RabbitMQ `InvalidChannelState` drops, missing `events` Docker DNS aliases after host reboots, optional LiveKit TLS cert-renewal restarts, and optional invite-only reusable server invites / shared-server mutual friends
- `stoat-backup.sh` — Nightly MongoDB dump, config archive, and hardlinked incremental MinIO/Silo snapshots with retention pruning and optional mirror target
- `stoat-reset-password.sh` — CLI admin password reset when SMTP is not configured
- `Caddyfile.example` — Hardened Caddy reverse-proxy config with full `stoat-*` container names, `GET/HEAD`-only `@fastmedia` rule (preserving `POST /autumn/attachments` uploads), and `/watch-party*` routing
- `docker-compose.stoat-plus.yml` — Drop-in Compose overlay for `stoat-push-relay` and `stoat-watch-party`

---

## Quick Start

1. **Copy the web scripts & config into your Stoat web-dist directory:**
   ```bash
   cp web/stoat-plus.config.example.js /path/to/web-dist/stoat-plus.config.js
   cp web/custom-themes.js web/discord-ux.js web/watch-party.js /path/to/web-dist/
   ```
   Edit `stoat-plus.config.js` with your optional `defaultServerId`, `defaultChannelId`, `vapidPublicKey`, and `watchPartyChannelNames`.

2. **Load them in your `index.html` right before `</body>`:**
   ```html
   <script src="/stoat-plus.config.js?v=1" defer></script>
   <script src="/watch-party.js?v=1" defer></script>
   <script src="/custom-themes.js?v=1" defer></script>
   <script src="/discord-ux.js?v=1" defer></script>
   ```
   *(Bump `?v=` whenever you update the scripts.)*

3. **Configure & start the push relay + Watch Party services:**
   ```bash
   cp push-relay/.env.example push-relay/.env
   # Set STOAT_PUBLIC_URL and STOAT_RABBIT_PASS in push-relay/.env
   docker compose -f /path/to/self-hosted/compose.yml -f ops/docker-compose.stoat-plus.yml up -d --build
   ```
   Make sure the RabbitMQ management plugin is enabled (`docker exec stoat-rabbit rabbitmq-plugins enable rabbitmq_management`).

4. **Update your `Caddyfile`:**
   Merge the `/watch-party*`, `@fastmedia` (`method GET HEAD`), and `Cache-Control` headers from `ops/Caddyfile.example`, then validate:
   ```bash
   docker exec stoat-caddy caddy validate --config /etc/caddy/Caddyfile
   ```

5. **Optional cron jobs (`ops/`):**
   ```cron
   * * * * * /opt/stoat/stoat-plus/ops/stoat-watchdog.sh
   * * * * * /opt/stoat/stoat-plus/ops/stoat-media-optimizer.sh
   0 3 * * * /opt/stoat/stoat-plus/ops/stoat-backup.sh
   ```

---

## Configuration Reference

### Push Relay (`push-relay/.env`)
| Variable | Default | Description |
| :--- | :--- | :--- |
| `STOAT_PUBLIC_URL` | *(required)* | Public HTTPS URL of your Stoat instance (no trailing slash) |
| `STOAT_RABBIT_PASS` | *(required)* | RabbitMQ management password |
| `STOAT_RABBIT_USER` | `rabbituser` | RabbitMQ management username |
| `STOAT_RABBIT_URL` | auto-detected | Management base URL (e.g. `http://stoat-rabbit:15672`) |
| `STOAT_ENABLE_VOICE_ALERTS` | `true` | Send WebPush alerts when someone joins an empty voice channel |
| `STOAT_VOICE_COOLDOWN_MS` | `600000` | Cooldown per voice channel between join alerts |
| `STOAT_IGNORE_BOT_CHANNELS` | `customization` | Comma-separated channel names/IDs where unmentioned bot chatter is suppressed |

### Watch Party Server (`watch-party/server.mjs`)
| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `14720` | HTTP listen port |
| `STOAT_API_URL` | `""` | Internal Stoat API URL for verifying `x-session-token` |
| `STOAT_AUTH_REQUIRED` | `true` | Require a valid Stoat session token on mutating `POST` calls |
| `ALLOWED_ORIGIN` | `STOAT_PUBLIC_URL` | Exact CORS origin allowed (omitted when empty) |
| `ALLOWED_MEDIA_HOSTS` | *(any public host)* | Optional comma-separated allowlist; loopback/RFC1918 hosts are always blocked |
| `RATE_LIMIT_PER_MIN` | `60` | Per-IP rate limit on mutating `POST` requests |

---

## Privacy Check

Before publishing changes, run:
```bash
./scripts/privacy-check.sh .
```

## License

Licensed under **AGPL-3.0** (matching upstream Stoat). See [LICENSE](./LICENSE).
