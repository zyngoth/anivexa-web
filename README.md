# Anivexa Web

A calm anime discovery + watch aggregator. AniList is the catalog and identity layer; the vendored
Anivexa API supplies episode lists and stream links. This app hosts **no video** — playback always
comes from third-party providers.

> The public Anivexa instance at `45.90.108.180:8003` is dead. Use the vendored API in
> `server/anivexa`, reached through this app's proxy.

## Quick start

```bash
npm start
```

Open <http://localhost:4001>. `npm start` starts both processes:

| Process | Default port | Purpose |
|---|---|---|
| Vendored Anivexa API | `4000` | Episode maps, provider fan-out, watch links |
| Anivexa Web proxy + static server | `4001` | Frontend, AniList relay, media relay, telemetry |

Run only one piece at a time with `npm run api` or `npm run proxy`.

The topbar motion toggle and the command-palette motion command are admin-only. Other admin powers
can be added later from the `/account` admin card.

## Proxy endpoints

- `POST /api/anilist` — GraphQL relay to `https://graphql.anilist.co`, cached by request body for
  ~5 minutes. Rate-limit responses fall back to cached data when available.
- `GET /api/anivexa/*` — forwards to the local API. `/map/*` is cached for 30 days, `/episodes/*`
  for 10 minutes, and `/watch/*` for 2 minutes. Responses carry `X-Proxy-Cache` (`hit`, `miss`,
  `stale`) and `X-Proxy-Fetched-At`.
- `GET|HEAD /api/media?url=<absolute http(s) URL>` — Range-capable CORS relay for HLS manifests,
  segments, keys, and subtitles. Relative URIs in `.m3u8`/`.m3u` manifests are rewritten through
  the same endpoint.
- `GET /api/health` — `{ ok, uptime, telemetry }` with rolling 24-hour success/failure counts and
  median latency by endpoint and provider.
- `GET /api/auth/me`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout` —
  real server accounts with SQLite-backed sessions in an httpOnly cookie. The first registered
  account becomes `admin`; later accounts are `user`.

All API responses are JSON and include permissive CORS headers. Unknown non-API paths fall back to
`public/index.html` for client-side routing.

## Environment variables

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `4001` | Proxy/static server port. Also used by `npm run test:health`. |
| `ANIVEXA_API_PORT` | `4000` | Port used by `npm start` for the vendored API. |
| `ANIVEXA_ORIGIN` | `http://127.0.0.1:4000` | Where the proxy forwards `/api/anivexa/*`. |
| `PROXY_USER_AGENT` | `AnivexaWeb/1.0 ...` | User-Agent sent to AniList and media hosts. |
| `PROXY_TIMEOUT_MS` | `30000` | Upstream API/AniList timeout. |
| `MEDIA_TIMEOUT_MS` | `15000` | Media relay connect/header timeout. |
| `ANILIST_TTL_MS` | `300000` | AniList cache TTL. |
| `ANILIST_STALE_TTL_MS` | `86400000` | How long an AniList copy stays available as stale fallback. |
| `MAP_TTL_MS` / `MAP_STALE_TTL_MS` | `30d` / `60d` | `/map/*` cache windows. |
| `EPISODES_TTL_MS` / `EPISODES_STALE_TTL_MS` | `10m` / `24h` | `/episodes/*` cache windows. |
| `WATCH_TTL_MS` / `WATCH_STALE_TTL_MS` | `2m` / `30m` | `/watch/*` cache windows. |
| `AUTH_DB_PATH` | `data/auth.sqlite` | SQLite file for users and sessions. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | — | Optional bootstrap admin; otherwise the first signup is admin. |

`npm start` forces `CACHE_ENABLED=false` on the vendored API so caching happens in one place: the
proxy.

## Smoke check

```bash
npm run proxy          # in one terminal
PORT=4001 npm run test:health
curl -fsS http://127.0.0.1:4001/
```

## Honest limitations

- The vendored API is **HTTP-only** and has no health endpoint, so proxy telemetry is derived from
  traffic actually passing through the proxy, not from provider heartbeats.
- Subtitles are **`.ass`**, not WebVTT. The player uses an ASS renderer when available and degrades
  to a clear "unavailable" state otherwise.
- Reanime can 302 into **encrypted FlixCloud** manifests. Those streams are a capability flag, not a
  provider guarantee, and are excluded from automatic failover by default.
- Provider availability changes constantly. `episode.id` is opaque; never synthesize watch URLs by
  incrementing numbers.
- No video is stored or hosted here. If an upstream host blocks the local network, playback may fail
  even when metadata loads.
- Telemetry is in-memory and rolling for 24 hours; it resets when the proxy restarts.
