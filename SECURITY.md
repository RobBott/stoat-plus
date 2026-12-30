# Security Policy

## Security Design

- **No `docker.sock` in `push-relay`:** `stoat-push-relay` connects directly to MongoDB (`mongodb` driver), Valkey/Redis (RESP2 over TCP using `SCAN`, never `KEYS`), and RabbitMQ Management HTTP API over the Docker network.
- **Least-Privilege Containers:** Both `stoat-push-relay` and `stoat-watch-party` run as non-root `USER node`, with `read_only: true`, `tmpfs: ["/tmp"]`, and `no-new-privileges:true` in `ops/docker-compose.stoat-plus.yml`.
- **Watch Party Auth & Bounds:** `STOAT_AUTH_REQUIRED` defaults to `true` (verifying Stoat `x-session-token` against `STOAT_API_URL`), CORS is locked to `ALLOWED_ORIGIN` / `STOAT_PUBLIC_URL`, mutating `POST` routes are per-IP rate-limited, rooms are capped and idle-evicted, and loopback/RFC1918/link-local media URLs are rejected (plus optional `ALLOWED_MEDIA_HOSTS` allowlist).
- **Client-Side Playback Privacy Note:** Watch Party does **not** proxy media streams through your server — viewers' browsers connect directly to whichever video URL (MP4, HLS `.m3u8`, or YouTube) is loaded in the room.
- **Safe Shell & MongoDB Usage:** `ops/*.sh` scripts pass dynamic inputs via `docker exec -e` environment variables (zero string interpolation into `mongosh --eval`), validate attachment IDs/filenames strictly, and use `mktemp` + `trap` cleanup.
- **DOM XSS Hardening:** Web enhancement scripts enforce `escapeHtml()`, `sanitizeCssColor()`, and `isSafeMediaUrl()` (`http:`/`https:`/relative paths only) before injecting dynamic values into HTML.

## Automated Checks

Every push and pull request runs:
- JS syntax checks, `npm audit --omit=dev --audit-level=high`, `shellcheck -S warning`, `privacy-check.sh`, and Watch Party security/functional tests
- Docker builds for both containers
- Gitleaks secret scanning, Trivy filesystem & IaC scanning (`HIGH,CRITICAL`), and Semgrep SAST
- CodeQL (runs automatically when repository visibility is public)

## Reporting a Vulnerability

Please open a private GitHub Security Advisory (or contact the repository maintainer privately) with reproduction steps before disclosing any vulnerability publicly.
