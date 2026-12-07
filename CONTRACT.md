# Anivexa Web — shared build contract

This file is the single source of truth for interfaces. Every agent MUST read it before writing code.
Do not edit files outside your assigned ownership list. ES modules, no bundler, no build step.

## Product

A calm anime discovery + watch aggregator. AniList is the catalog; the self-hosted Anivexa API supplies
episodes/streams. We host no video. Public Anivexa instance at `45.90.108.180:8003` is DEAD — the app must
use the vendored API in `server/anivexa` (default `http://127.0.0.1:4000`) via our proxy.

## Verified API facts (from live tests)

- Anivexa has NO search. AniList GraphQL is the catalog.
- `/map/:id` ~1s; `/episodes/:id` all 14 providers ~12s / 353 KB; filtered 2 providers ~6.5s; `/watch/...` ~2s.
- 12/14 providers returned episodes for AniList 16498; `animenosub` gives `error`, `animedunya` gives empty arrays.
- `episode.id` is an opaque path string, e.g. `watch/anizone/16498/sub/anizone-1`. **Never build watch URLs by
  incrementing numbers** — call `/api/anivexa/${episode.id}` directly.
- Episode objects include: `id`, `audio`, `number`, `sourceNumber`, `title`, `duration`, `filler`,
  `uncensored`, `description`. `sourceNumber` can differ from `number` (`meta.episodeOffset`).
- `meta.matchScore` exists on 7/14 providers but is binary (`1`), not a percentage. Use **Parity** vs AniList's
  `episodes` count as the visible column; do not show a fake confidence percent.
- Watch response example (anizone): `streams: [{url, type:'hls', server, subtitles:[{url,label,srclang,format:'ass',default}], storyboard, chapters, priority, isActive}]`.
- Subtitles are **`.ass`**, not VTT. Need an ASS renderer (libass-wasm/SubtitlesOctopus) with graceful fallback.
- Reanime can 302 to an encrypted FlixCloud manifest; treat proxy-decoded streams as a capability flag, not
  a hard-coded provider rule, and exclude them from automatic failover by default.
- AniList media fields needed: `id`, `title{romaji,english,native}`, `coverImage{extraLarge,large}`,
  `bannerImage`, `description(asHtml:true)`, `format`, `episodes`, `status`, `averageScore`,
  `startDate{year}`, `genres`, `siteUrl`, `airingSchedule`.
- `/map/abc` and `/episodes/abc` fall through to HTML 200 — always validate numeric IDs client-side.

## File ownership

| Agent | Owns (and only these) |
|---|---|
| A — shell + design system | `public/index.html`, `public/styles/tokens.css`, `base.css`, `layout.css`, `components.css`, `utilities.css` |
| B — core JS | `public/js/config.js`, `api.js`, `store.js`, `router.js`, `utils.js`, `components/nav.js`, `components/toast.js` |
| C — catalog views | `public/js/views/discover.js`, `search.js`, `title.js`, `components/providerMatrix.js`, `public/styles/views/catalog.css` |
| D — manage views | `public/js/views/library.js`, `calendar.js`, `settings.js`, `public/styles/views/manage.css` |
| E — watch experience | `public/js/views/watch.js`, `components/player.js`, `components/subtitles.js`, `components/episodeRail.js`, `public/styles/views/watch.css` |
| F — server | `server/proxy.js`, `server/cache.js`, `server/telemetry.js`, `package.json`, `scripts/start.sh`, `README.md` |
| G — smart features | `public/js/components/commandPalette.js`, `components/genreRoulette.js`, `components/miniPlayer.js`, `public/styles/features/*.css` |
| Integrator (main agent) | `public/js/main.js`, this contract, vendored `server/anivexa` |

## Routes (router parses hash-free history paths)

`/` discover · `/search?q=...&genre=...&format=...&status=...&year=...&page=1` ·
`/anime/:id` · `/watch/:id?ep=<opaque episode id>&provider=<name>&audio=sub|dub` ·
`/library` · `/calendar` · `/account` · `/settings` · `/settings/status` · `/settings/tools`

## Shared JS interfaces

### `config.js`
```js
export const API_BASE = '/api';
export const PROVIDERS = ['anihq','reanime','anikoto','animegg','animenosub','anizone','aniwaves','pahenime','kaa','animedunya','animeonsen','anipm','animeheaven','mmani'];
export const PROVIDER_LABELS = { /* name -> pretty label */ };
export const GENRES = [/* AniList genre names */];
export const FORMATS = [/* [value,label] pairs */];
export const SETTINGS_DEFAULTS = {
  theme: 'dark', defaultAudio: 'sub', preferredProviders: ['anihq','anizone','pahenime'],
  hideMature: true, adultMode: false, adultModePreviousHideMature: true,
  calendarPersonal: true, allowProxyDecoded: false, autoFailover: true, subtitleLanguage: 'en'
};
export const STATUS = { READY:'ready', PARTIAL:'partial', PROXY:'proxy', EMPTY:'empty', NOMATCH:'nomatch' };
```
`adultMode` is a topbar toggle backed by a native confirmation dialog. When on, it takes
precedence over `hideMature`: catalog searches use AniList `isAdult: true`, airing/listing
views filter to adult-tagged entries, and `[data-adult-mode="on"]` swaps in the crimson
"Krazii" token palette. `adultModePreviousHideMature` restores the prior content filter.
`calendarPersonal` makes `/calendar` default to the watchlist-only schedule; the view also accepts
`?mode=personal|all` as a one-off override. `GENRES` and `FORMATS` are the shared facet/roulette
constants; `search.js` and `genreRoulette.js` import them instead of keeping private copies.

### `api.js`
```js
export function anilist(query, variables = {}) -> Promise<data>       // POST /api/anilist
export function searchAnime({ search, genre, year, format, status, page, sort, perPage }) -> {media, pageInfo}
export function getMedia(id) -> media object
export function getAiring({ page, perPage }) -> {airingSchedules, pageInfo}
export function getMap(id) -> mappings object                          // GET /api/anivexa/map/:id -> .mappings
export function getEpisodes(id, { providers = [], map = false } = {}) -> raw JSON
export function getWatch(episode) -> normalized { streams: [...] }     // GET /api/anivexa/${episode.id}
export function normalizeWatch(raw) -> { streams: [...] }             // tolerant of reanime shape
export function getHealth() -> telemetry summary
```
All functions throw `Error` with a readable `.message` on failure.

### `auth.js`
```js
loadAuth() / getAuth() / currentUser() / isAuthenticated() / isAdmin()
subscribe(fn) -> unsubscribe
register({ name, email, password }) / login({ email, password }) / logout()
```
Server-backed sessions use the httpOnly `av_session` cookie and SQLite at `data/auth.sqlite`
(override with `AUTH_DB_PATH`). The first registered account becomes `admin`; later accounts are
`user`. `ADMIN_EMAIL`/`ADMIN_PASSWORD`/`ADMIN_NAME` optionally seed a bootstrap admin. Motion
controls in the topbar and command palette are admin-only; other admin powers are deferred.

### `store.js`
```js
getSettings() / setSetting(key, value) / subscribe(fn) -> unsubscribe
getWatchlist() / getWatchlistStatus(id) / setWatchlistStatus(media, status) / removeFromWatchlist(id)
getProgress(id) / saveProgress(id, data) / getContinueWatching()
getEpisodeProgressMap(id) / saveEpisodeProgress(id, episodeId, data)
exportData() / importData(jsonString)
```
Statuses: `watching`, `planning`, `completed`, `dropped`. Watchlist entry: full minimal media object + status + updatedAt.
Progress: `{ episode, seconds, duration, provider, audio, episodeTitle, mediaTitle, coverImage, updatedAt }`
plus optional nested `episodes` map keyed by opaque episode id or string episode number:
`{ [key]: { seconds, duration, completedAt, updatedAt } }`. The top-level shape stays stable so
`getContinueWatching()` and existing shelves do not change; the nested map powers the watch heatmap,
streak and "resume from last gap". Persist under one localStorage key `anivexa-web:v1`; emit
`av:store` CustomEvent on every mutation.

### `router.js`
```js
export function onRoute(fn) -> unsubscribe                 // fn({path, name, params, query})
export function navigate(path, { replace = false } = {})
export function getRoute()
export function startRouter(mount)                         // popstate + delegated clicks on a[data-link]
```
Route object: `{ path, name, params, query }`; names: `discover`, `search`, `title`, `watch`, `library`,
`calendar`, `account`, `settings`, `status`, `tools`.

### `utils.js`
`h(tag, attrs, ...children)`, `escapeHtml`, `debounce`, `formatTime`, `formatRelative`, `clamp`,
`classNames`, `formatNumber`, `providerLabel`, `isNumericId`.

### Components
```js
mountNav(container) -> { update(route), focusSearch(), toggleAdultMode(), openRoulette(), destroy() }
toast(message, { type='info', duration=5000, action } = {}) -> dismiss fn

mountCommandPalette({ commands, onOpen, onClose })
  -> { open(), close(), update(commands), destroy() }
  // Global Ctrl/Cmd+Shift+K native <dialog>. Command shape:
  // { id, label, hint, group, keywords = [], icon, run() }. Closes before run(); errors toast.

mountSearchSuggestions(input, { form, onNavigate }) -> { setQuery(value), close(), destroy() }
  // Live one-character combobox panel: query shortcut, title previews, and related genres.
  // Uses searchAnime() and closes on submit, outside pointerdown, Escape, or route change.

mountGenreRoulette(container, { onNavigate }) -> { button, destroy() }
  // Replaces the old dice button. Native popover with manual fallback; genre/format/year filters
  // spell into searchAnime() and reveal an animated result card.

renderAccount(container, { toast }) -> { destroy() }
  // /account view: sign in/create account, profile card, role pill, sign out, admin card.

mountMiniPlayerHost(container) -> { takeOver(payload), reclaim(match), release(), updateStatus(),
  isActive(), getState(), destroy(), host }
getMiniPlayer() / hasMiniPlayer()
  // Mount once in main.js outside <main>. Handoff moves the existing .watch-player tree, keeping
  // HLS/subtitles/playback; reclaim restores it to the watch view without refetching streams.

mountProviderMatrix(container, { media, onProviderChange, initialProvider, initialAudio })
  -> { destroy(), refresh(), getSelection() }
  // Progressive: cache hit instant, preferred providers (~5s) first, full fan-out (~12s) background.
  // States: skeleton with live counter, partial rows + collapsed unavailable accordion,
  // empty state + [Retry All] + [Open on AniList], stale/offline banner. aria-live=polite on header.
  // getSelection() adds fastestProvider/fastestLatencyMs; telemetry refreshes every 45s. Healthiest
  // playable row gets a "Fastest <latency>" badge and opt-in "Use fastest now" button only.

mountEpisodeRail(container, { episodes, currentId, watchedIds, onSelect, referenceCount,
  mode, audio, provider, currentEpisode, progressByEpisode, completion, onResume })
  -> { destroy() }
  // Grid on title page, list on watch page. Missing episodes vs AniList count rendered dashed/disabled.
  // Optional progressByEpisode/completion add heat classes, a streak chip and "Resume from last gap".

mountSubtitles({ video, container, tracks, settings }) -> { destroy(), setTracks(tracks), setEnabled(bool), setLanguage(code) }
  // ASS via same-origin vendored libass-wasm under /vendor/libass/; if unavailable show
  // "Subtitles unavailable (ASS)" pill and keep playing.

mountPlayer(container, { media, episode, provider, audio, candidates = [], settings,
  onProgress, onEnded, onError, onSourceChange })
  -> { destroy(), switchEpisode(episode), getState(), getVideo(), getRoot(), play(), pause(),
       setCallbacks(), setSettings() }
  // hls.js from same-origin /vendor/hls/, native <video>, custom native buttons/range, keyboard
  // shortcuts, PiP, speed, subtitle picker, auto-failover preserving timestamp, role=status toast
  // on failover. onSourceChange reports player-initiated provider/episode swaps to the host view.
  // getVideo()/getRoot()/play()/pause()/setCallbacks() support the mini-player handoff.
```

### Views
Each view module exports `renderX(container, params) -> { destroy() }`.
`params`: discover `{}`; search `{route}`; title `{id}`; watch `{id, epId, provider, audio}`;
library `{}`; calendar `{route?}` (`?mode=personal|all` overrides the saved `calendarPersonal`);
settings `{section='settings'|'status'|'tools'}`.
Watch ends each episode with a 10-second Up Next countdown (cancelable via Stay here, replay or any
player interaction), renders heat/streak/completion state in the rail, and hands the player to the
global mini host when navigating away mid-playback.

## Shared CSS contract

`tokens.css` must define: `--bg-canvas, --bg-surface, --bg-elevated, --border-subtle, --text-primary,
--text-secondary, --accent-primary, --status-ready, --status-warn, --status-error, --radius-sm,
--radius-md, --radius-lg, --space-1..--space-6, --shadow-popover, --font-ui, --font-mono`.
Current palette: dark `#0B0D12/#141720/#141720` surfaces, `#F4F5F9/#B4BCCA` text,
`#FFBADE/#FF4FA3` accents, `#3ED39A/#F5BE57/#FF6B6B` status; light `#F7F2F6/#FFFFFF/#F0EAF0`
surfaces, `#24131C/#5D4B5A` text, `#AD346C/#C2186B` accents, `#147D57/#8A5A06/#C43232` status.

Shared classes provided by shell CSS (use them; add view-specific classes in your own CSS file):
`.topbar`, `.topbar__brand`, `.topbar__nav`, `.topbar__actions`, `.bottom-tabs`, `.page`, `.section`,
`.section__head`, `.section__title`, `.section__meta`, `.section__body`, `.grid-posters`, `.media-card`,
`.media-card__poster`, `.media-card__body`, `.media-card__title`, `.media-card__meta`, `.media-card__score`,
`.btn`, `.btn--primary`, `.btn--ghost`, `.btn--icon`, `.input`, `.select`, `.chip`, `.chip--active`,
`.badge`, `.badge--ready`, `.badge--warn`, `.badge--error`, `.muted`, `.mono`, `.sr-only`, `.stack`, `.row`,
`.spinner`, `.skeleton`, `.empty-state`, `.toast`.

`index.html` must include: viewport meta, `data-theme` on `<html>`, `<div id="app"></div>`, `<noscript>`,
links to all six shell CSS files plus `features/command-palette.css`, `features/genre-roulette.css`,
`features/mini-player.css`, `views/catalog.css`, `views/manage.css`, `views/watch.css`, and
`<script type="module" src="/js/main.js"></script>`. Do not include CDN scripts there — player loads them lazily.
Global feature hosts (`#mini-player-mount`, command dialog) live outside `<main>` so route renders do
not remove them.

## Server contract

- `node server/proxy.js`, `PORT` default 4001, `ANIVEXA_ORIGIN` default `http://127.0.0.1:4000`.
- `POST /api/anilist` → `https://graphql.anilist.co`, cache by body hash ~5 min, handle 429 with cached fallback.
- `/api/anivexa/*` → forward GET to origin. Cache: `/map/*` 30d, `/episodes/*` 10min, `/watch/*` 2min.
  Add `X-Proxy-Cache: hit|miss|stale` and `X-Proxy-Fetched-At`. Preserve JSON + CORS.
- `/api/media?url=<absolute http(s) URL>` → Range-capable relay. For `*.m3u8`/m3u manifests, rewrite
  relative URIs to `/api/media?url=<absolute>`. Reject non-http(s) URLs. This exists for CORS/HLS/subtitles.
- `/api/health` → `{ok, uptime, telemetry}`. Telemetry: rolling 24h success/failure + median latency per
  provider and endpoint, derived from proxy traffic (API has no health endpoint).
- Serve `/public` statically with SPA fallback to `index.html`. No third-party runtime deps.
- `scripts/start.sh` starts vendored API (`PORT=4000`, `CACHE_ENABLED=false`) + proxy, traps cleanup.
- `package.json` scripts: `start`, `proxy`, `api`, `test:health` (curl smoke check).

## Behaviour rules for every agent

- No blank spinners for multi-second waits — show what is loading and an escape hatch.
- Never rely on color alone; pair status dots with text. All controls keyboard reachable, 44px touch targets.
- Respect `prefers-reduced-motion`. Escape closes popovers and restores focus.
- Use `data-link` on internal anchors so router can delegate clicks.
- Keep modules small and pure where possible. No globals except `window.AnivexaDebug` for diagnostics.
- Do not fabricate data fields the API doesn't return. If unsure, render a clear unavailable state.
- Cross-component events use `window`/root CustomEvents: `av:store`, `av:motion:change`,
  `av:command:theater`, `av:player:next`, `av:player:previous`, `av:player:replay`, `av:player:subtitles`.
- Keyboard chords are partitioned: Ctrl/Cmd+K and `/` focus header search; Ctrl/Cmd+Shift+K opens the
  command palette. Native dialogs own Escape; popovers close on Escape and restore trigger focus.
