# Reviewer findings (to fix)

Aligned with the earlier contract. Already fixed by the integrator and DO NOT redo:
- `api.js` PAGE_INFO no longer has `hasPreviousPage`.
- `api.js` `anilist()` omits null/undefined variables.
- `watch.js` falls back to a single provider when the full fan-out times out.
- `player.js` relays the poster through `/api/media` to avoid CORS.

## CRITICAL
1. XSS: `public/js/views/title.js` `plainText()` does `holder.innerHTML = upstream HTML` then reads text. Reproduced with `<img src=x onerror=...>`. Fix with an inert `<template>` / DOMParser, never live `innerHTML`; convert `<br>` to newlines; output only via `textContent`/escaped markup.

## HIGH
2. `public/js/views/discover.js`: `loadAiring()` and `loadTrending()` share a `generation` token; trending invalidates airing so Airing Today stays skeleton forever. Use independent tokens.
3. `public/js/components/subtitles.js`: libass worker URL is cross-origin jsDelivr → `SecurityError`. Subtitles never initialize. Vendor `subtitles-octopus-worker.js` AND its `.wasm` same-origin (e.g. `public/vendor/libass/`) and pass same-origin `workerUrl`/`legacyWorkerUrl`. Verify relative wasm resolution works.
4. `server/proxy.js`: `/api/media` is an unrestricted HTTP(S) relay; confirmed can fetch `http://127.0.0.1:4000/api/health`. Bind to `127.0.0.1` by default (`HOST` env override) and reject loopback/private/link-local/link targets after DNS resolution AND after redirects, plus allowlist known media hosts if practical. Keep legitimate HLS/subtitle/image relaying working.

## MEDIUM
5. `hideMature` setting is dead. Add `isAdult` to AniList `MEDIA_FIELDS`; add `$isAdult: Boolean` to catalog queries and pass `false` when `hideMature` is enabled; client-filter airing entries by `media.isAdult`. Add a detail-page adult warning in title.js if the media is adult and the setting is off.
6. `server/proxy.js`: AniList telemetry double-counts successful cache misses (`recordProxy` in loader and after cache). Record exactly once per inbound request, including failures.
7. `public/js/components/player.js`: native-HLS fallback assigns `video.src` after `await loadHls()` before checking `destroyed`/token. Guard immediately after await and before native fallback.
8. `public/js/views/settings.js`: health, ID converter, and JSON runner share one generation token; fast submit leaves a panel stuck. Separate tokens.

## LOW
9. `public/js/views/search.js`: error handler `if (!destroyed && ticket !== requestId) return;` lets errors render on unmounted DOM and can leave an interval cooldown. Use `if (destroyed || ticket !== requestId) return;`.
10. `public/js/main.js`: `renderNotFound()` interpolates `route.path` raw into `innerHTML`. Use `textContent` or `escapeHtml`.
11. `public/js/views/watch.js`: `safeDecode(params.epId)` double-decodes an already-decoded query value. Use `params.epId` directly.

## Verified OK
Module imports/routes; providerMatrix → episodeRail → watch → player with opaque ids; normalizeWatch ASS tracks; HLS manifest rewriting; Range 206; traversal rejection; numeric id guards; cache headers; store/toast shapes; cleanup. Core flow works end to end.

Verdict: ship after critical + high fixes.
