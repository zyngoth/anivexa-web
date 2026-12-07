import { API_BASE } from './config.js';
import { getSettings } from './store.js';
import { isNumericId } from './utils.js';

// The fields every catalog view may rely on. Extra fields are harmless.
const MEDIA_FIELDS = `
  id
  title { romaji english native }
  coverImage { extraLarge large }
  bannerImage
  description(asHtml: true)
  format
  episodes
  status
  averageScore
  startDate { year month day }
  genres
  siteUrl
  isAdult
  airingSchedule { nodes { airingAt episode } }
  nextAiringEpisode { airingAt timeUntilAiring episode }
`;

const PAGE_INFO = 'pageInfo { hasNextPage currentPage lastPage total perPage }';

const SEARCH_QUERY = `
  query SearchAnime(
    $search: String, $genre_in: [String], $format_in: [MediaFormat],
    $status_in: [MediaStatus], $startGreater: FuzzyDateInt, $startLesser: FuzzyDateInt,
    $sort: [MediaSort], $page: Int, $perPage: Int, $isAdult: Boolean
  ) {
    Page(page: $page, perPage: $perPage) {
      ${PAGE_INFO}
      media(
        search: $search, type: ANIME, genre_in: $genre_in,
        format_in: $format_in, status_in: $status_in,
        startDate_greater: $startGreater, startDate_lesser: $startLesser,
        sort: $sort, isAdult: $isAdult
      ) { ${MEDIA_FIELDS} }
    }
  }
`;

const MEDIA_QUERY = `
  query Media($id: Int) {
    Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} }
  }
`;

const AIRING_QUERY = `
  query Airing($page: Int, $perPage: Int, $now: Int) {
    Page(page: $page, perPage: $perPage) {
      ${PAGE_INFO}
      airingSchedules(airingAt_greater: $now, sort: TIME) {
        airingAt
        episode
        media { ${MEDIA_FIELDS} }
      }
    }
  }
`;

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function debugTelemetryEnabled() {
  try { return getSettings()?.debugTelemetry === true; } catch { return false; }
}

function pushTelemetry(entry) {
  if (!debugTelemetryEnabled()) return;
  const record = { ts: Date.now(), ...entry };
  try {
    const g = typeof globalThis !== 'undefined' ? globalThis : undefined;
    if (g) {
      const key = '__anivexaTelemetry';
      const list = Array.isArray(g[key]) ? g[key] : (g[key] = []);
      list.push(record);
      if (list.length > 200) list.splice(0, list.length - 200);
    }
  } catch { /* noop */ }
  const prefix = '[anivexa:telemetry]';
  try {
    if (record.level === 'error') console.error(prefix, record);
    else console.debug(prefix, record);
  } catch { /* noop */ }
}

const nowMs = () => ((typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now());

function logTelemetry(context, url, started, { ok, status, error } = {}) {
  pushTelemetry({
    level: ok ? 'info' : 'error',
    type: 'request',
    context,
    url: String(url),
    ok: !!ok,
    status: status ?? null,
    ms: Math.max(0, Math.round(nowMs() - started)),
    ...(error ? { message: error?.message || String(error) } : {}),
  });
}

function asArray(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value.filter((item) => item != null && item !== '');
  return [value];
}

function pickString(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function pickPlaylistKey(obj) {
  if (!obj || typeof obj !== 'object') return '';
  for (const key of ['playlist_key', 'playlistKey', 'decrypt_key', 'decryptKey', 'key']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key].trim();
    if (typeof obj[key] === 'number') return String(obj[key]);
  }
  return '';
}

function errorMessage(payload) {
  const errors = payload?.errors;
  if (Array.isArray(errors) && errors.length) {
    return errors.map((error) => (typeof error === 'string' ? error : error?.message || 'GraphQL error')).join('; ');
  }
  return pickString(payload, ['error', 'message', 'detail', 'statusText']) || '';
}

async function readJson(response, context) {
  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    throw new Error(`${context}: could not read response (${error.message})`);
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    const contentType = response.headers?.get?.('content-type') || 'unknown content type';
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 120) || 'empty body';
    throw new Error(`${context}: expected JSON, got ${contentType} (${preview})`);
  }

  if (!response.ok) {
    const detail = errorMessage(payload) || `HTTP ${response.status}`;
    throw new Error(`${context} failed (${response.status}): ${detail}`);
  }
  if (payload?.errors && !payload?.data && !Array.isArray(payload?.media)) {
    throw new Error(`${context}: ${errorMessage(payload)}`);
  }
  return payload;
}

/** POST a GraphQL document to our proxy and unwrap AniList's `data`. */
export async function anilist(query, variables = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new Error('anilist: a query string is required');
  }
  // AniList rejects explicit nulls on optional filter arguments with
  // "Illegal operator and value combination". Omit them instead.
  const definedVariables = Object.fromEntries(
    Object.entries(variables || {}).filter(([, value]) => value !== null && value !== undefined),
  );
  const url = `${API_BASE}/anilist`;
  const started = nowMs();
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: definedVariables }),
    });
  } catch (error) {
    logTelemetry('AniList request', url, started, { ok: false, error });
    throw new Error(`AniList request failed: ${error.message}`);
  }

  try {
    const payload = await readJson(response, 'AniList request');
    if (Array.isArray(payload?.errors) && payload.errors.length) {
      throw new Error(`AniList: ${errorMessage(payload)}`);
    }
    if (!payload?.data) throw new Error('AniList returned no data');
    logTelemetry('AniList request', url, started, { ok: true, status: response.status });
    return payload.data;
  } catch (error) {
    logTelemetry('AniList request', url, started, { ok: false, status: response?.status, error });
    throw error;
  }
}

function normalizeEnumList(value) {
  return asArray(value)
    .map((entry) => String(entry).trim().toUpperCase())
    .filter(Boolean);
}

/** AniList catalog search. Returns { media, pageInfo }. */
export async function searchAnime({
  search, genre, year, format, status, page, sort, perPage,
} = {}) {
  const queryText = typeof search === 'string' ? search.trim() : '';
  const genres = asArray(genre).map((entry) => String(entry).trim()).filter(Boolean);
  const formats = normalizeEnumList(format);
  const statuses = normalizeEnumList(status);
  const sorts = normalizeEnumList(sort);
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(perPage) || 20));
  const numericYear = Number(year);
  const validYear = Number.isInteger(numericYear) && numericYear >= 1900 && numericYear <= 2200;

  const prefs = getSettings() || {};
  const adultMode = prefs.adultMode === true;
  const hideMature = adultMode ? false : prefs.hideMature === true;
  const variables = {
    search: queryText || null,
    genre_in: genres.length ? genres : null,
    format_in: formats.length ? formats : null,
    status_in: statuses.length ? statuses : null,
    startGreater: validYear ? Number(`${numericYear}0000`) : null,
    startLesser: validYear ? Number(`${numericYear + 1}0000`) : null,
    sort: sorts.length ? sorts : (queryText ? ['SEARCH_MATCH', 'POPULARITY_DESC'] : ['POPULARITY_DESC']),
    page: pageNumber,
    perPage: pageSize,
    isAdult: adultMode ? true : hideMature ? false : undefined,
  };

  const data = await anilist(SEARCH_QUERY, variables);
  const result = data?.Page || {};
  return {
    media: Array.isArray(result.media) ? result.media : [],
    pageInfo: result.pageInfo || {},
  };
}

/** A single AniList anime by numeric id. */
export async function getMedia(id) {
  if (!isNumericId(id)) throw new Error(`Invalid AniList id: ${id}`);
  const data = await anilist(MEDIA_QUERY, { id: Number(id) });
  const media = data?.Media;
  if (!media) throw new Error(`Anime ${id} was not found on AniList`);
  return media;
}

/** Upcoming airing entries. Returns { airingSchedules, pageInfo }. */
export async function getAiring({ page, perPage } = {}) {
  const variables = {
    page: Math.max(1, Number(page) || 1),
    perPage: Math.min(50, Math.max(1, Number(perPage) || 20)),
    now: Math.floor(Date.now() / 1000),
  };
  const data = await anilist(AIRING_QUERY, variables);
  const result = data?.Page || {};
  const prefs = getSettings() || {};
  const adultMode = prefs.adultMode === true;
  const hideMature = adultMode ? false : prefs.hideMature === true;
  const airingSchedules = Array.isArray(result.airingSchedules) ? result.airingSchedules : [];
  return {
    airingSchedules: adultMode
      ? airingSchedules.filter((entry) => entry?.media?.isAdult === true)
      : hideMature
        ? airingSchedules.filter((entry) => !entry?.media?.isAdult)
        : airingSchedules,
    pageInfo: result.pageInfo || {},
  };
}

/** AniZip/id map for a title. Returns the `mappings` object. */
export async function getMap(id) {
  if (!isNumericId(id)) throw new Error(`Invalid AniList id: ${id}`);
  const url = `${API_BASE}/anivexa/map/${id}`;
  const started = nowMs();
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    logTelemetry(`Map request for ${id}`, url, started, { ok: false, error });
    throw new Error(`Map request failed: ${error.message}`);
  }
  try {
    const payload = await readJson(response, `Map request for ${id}`);
    if (payload?.error && !payload?.mappings) throw new Error(String(payload.error));
    logTelemetry(`Map request for ${id}`, url, started, { ok: true, status: response.status });
    return payload?.mappings || {};
  } catch (error) {
    logTelemetry(`Map request for ${id}`, url, started, { ok: false, status: response.status, error });
    throw error;
  }
}

/** Raw provider episode payload. Never fabricate a URL from episode numbers. */
export async function getEpisodes(id, { providers = [], map = false } = {}) {
  if (!isNumericId(id)) throw new Error(`Invalid AniList id: ${id}`);
  const names = asArray(providers)
    .map((name) => String(name).trim().toLowerCase())
    .filter((name) => /^[a-z0-9_-]+$/.test(name));
  const providerPath = names.length ? `/${names.join('/')}` : '';
  const suffix = names.length ? `?map=${map ? 'true' : 'false'}` : '';
  const context = `Episodes request for ${id}`;
  const url = `${API_BASE}/anivexa/episodes${providerPath}/${id}${suffix}`;
  const started = nowMs();

  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    logTelemetry(context, url, started, { ok: false, error });
    throw new Error(`${context} failed: ${error.message}`);
  }
  try {
    const payload = await readJson(response, context);
    if (payload?.error && !Object.keys(payload).some((key) => key !== 'error' && key !== '_unknownProviders')) {
      throw new Error(String(payload.error));
    }
    logTelemetry(context, url, started, { ok: true, status: response.status });
    return payload;
  } catch (error) {
    logTelemetry(context, url, started, { ok: false, status: response.status, error });
    throw error;
  }
}

const SUBTITLE_KEYS = new Set([
  'subtitles', 'subtitle', 'subtitleTracks', 'captions', 'captionTracks', 'tracks', 'subs',
]);
const STREAM_URL_KEYS = ['url', 'stream_url', 'streamUrl', 'src', 'hls', 'file', 'playbackUrl', 'playback_url'];
const SKIP_TRAVERSAL_KEYS = new Set([
  'storyboard', 'storyboards', 'chapters', 'thumbnails_vtt', 'thumbnail', 'mappings',
  'failedServers', 'embeds', 'allServers', 'serverList',
]);

function isSubtitleLike(node) {
  if (!node || typeof node !== 'object') return false;
  const hasUrl = STREAM_URL_KEYS.some((key) => typeof node[key] === 'string' && node[key]);
  if (!hasUrl) return false;
  const format = String(node.format || node.type || '').toLowerCase();
  return !!(node.srclang || node.language || node.lang || /^(ass|ssa|vtt|srt|webvtt)$/.test(format));
}

function normalizeSubtitle(track) {
  if (typeof track === 'string') {
    const format = /\.(ass|ssa|vtt|srt)(\?|$)/i.exec(track)?.[1]?.toLowerCase() || 'vtt';
    return { url: track, label: format.toUpperCase(), srclang: '', format, default: false };
  }
  if (!track || typeof track !== 'object') return null;
  const url = pickString(track, STREAM_URL_KEYS);
  if (!url) return null;
  const format = pickString(track, ['format', 'mime', 'mimeType', 'type']) ||
    /\.(ass|ssa|vtt|srt)(\?|$)/i.exec(url)?.[1]?.toLowerCase() || 'ass';
  const label = pickString(track, ['label', 'name', 'title']) || format.toUpperCase();
  const srclang = pickString(track, ['srclang', 'language', 'lang', 'code', 'locale']);
  const result = { ...track, url, label, srclang, format };
  result.default = track.default === true || track.isDefault === true || track.default === 'true';
  return result;
}

function dedupeTracks(tracks) {
  const seen = new Set();
  const out = [];
  for (const track of tracks) {
    const normalized = normalizeSubtitle(track);
    if (!normalized || seen.has(normalized.url)) continue;
    seen.add(normalized.url);
    out.push(normalized);
  }
  return out;
}

function collectSubtitles(node, out, seen) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    node.forEach((item) => collectSubtitles(item, out, seen));
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (SUBTITLE_KEYS.has(key) && value) {
      const list = Array.isArray(value) ? value : [value];
      out.push(...list);
    }
    if (value && typeof value === 'object' && !SKIP_TRAVERSAL_KEYS.has(key)) {
      collectSubtitles(value, out, seen);
    }
  }
}

function streamFromNode(node, inherited) {
  const url = pickString(node, STREAM_URL_KEYS);
  if (!url || isSubtitleLike(node)) return null;

  const playlistKey = pickPlaylistKey(node) || inherited.playlistKey || '';
  const type = pickString(node, ['type', 'mimeType']) ||
    (/\.m3u8(\?|$)/i.test(url) || /\/manifest/i.test(url) ? 'hls' :
      /\.mp4(\?|$)/i.test(url) ? 'mp4' : 'hls');
  const server = pickString(node, ['server', 'serverName', 'name', 'provider']) || inherited.server || '';
  const embed = pickString(node, ['embed', 'embedUrl', 'embed_url', 'dataLink']) || inherited.embed || '';

  const stream = {
    ...node,
    url,
    type,
    server,
    requiresProxy: !!playlistKey,
    subtitles: dedupeTracks([
      ...asArray(node.subtitles || node.captions || node.tracks || node.subs),
      ...asArray(inherited.subtitles),
    ]),
  };
  if (embed) stream.embed = embed;
  if (playlistKey) {
    stream.playlistKey = playlistKey;
    stream.key = node.key || playlistKey;
  }
  return stream;
}

function collectStreams(node, out, seen, inherited = {}) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);

  if (Array.isArray(node)) {
    node.forEach((item) => collectStreams(item, out, seen, inherited));
    return;
  }

  const own = streamFromNode(node, inherited);
  if (own) out.push(own);

  const nextInherited = {
    server: pickString(node, ['server', 'serverName', 'name', 'provider']) || inherited.server || '',
    embed: pickString(node, ['embed', 'embedUrl', 'embed_url', 'dataLink']) || inherited.embed || '',
    playlistKey: pickPlaylistKey(node) || inherited.playlistKey || '',
    subtitles: node.subtitles || node.captions || node.tracks || node.subs || inherited.subtitles,
  };

  for (const [key, value] of Object.entries(node)) {
    if (value == null || typeof value !== 'object') continue;
    if (STREAM_URL_KEYS.includes(key) || SUBTITLE_KEYS.has(key) || SKIP_TRAVERSAL_KEYS.has(key)) continue;
    collectStreams(value, out, seen, nextInherited);
  }
}

/**
 * Normalize any supported watch payload into { streams, requiresProxy }.
 * Handles anizone (`streams: [...]`) and reanime (`stream_url`, `playlist_key`,
 * `embed`, `key`, nested `streams`) shapes without assuming either.
 */
export function normalizeWatch(raw) {
  const subtitleSeeds = [];
  collectSubtitles(raw, subtitleSeeds, new Set());
  const allSubtitles = dedupeTracks(subtitleSeeds);

  const candidates = [];
  collectStreams(raw, candidates, new Set());

  const byUrl = new Map();
  for (const stream of candidates) {
    const existing = byUrl.get(stream.url);
    if (!existing) {
      byUrl.set(stream.url, stream);
      continue;
    }
    existing.subtitles = dedupeTracks([...existing.subtitles, ...stream.subtitles]);
    existing.requiresProxy = existing.requiresProxy || stream.requiresProxy;
    if (!existing.playlistKey && stream.playlistKey) {
      existing.playlistKey = stream.playlistKey;
      existing.key = stream.key;
    }
  }

  const streams = Array.from(byUrl.values());
  for (const stream of streams) {
    stream.subtitles = dedupeTracks([...stream.subtitles, ...allSubtitles]);
  }
  const downloads = [];
  const seenDownloads = new Set();
  for (const item of asArray(raw?.downloads)) {
    const url = typeof item === 'string' ? item : pickString(item, ['url', 'link', 'href', 'download']);
    if (!url || seenDownloads.has(url)) continue;
    seenDownloads.add(url);
    downloads.push({
      ...(typeof item === 'object' && item ? item : {}),
      url,
      label: typeof item?.label === 'string' ? item.label : (typeof item?.name === 'string' ? item.name : 'Download'),
    });
  }
  const requiresProxy = streams.some((stream) => stream.requiresProxy || pickPlaylistKey(stream));
  return { streams, requiresProxy, downloads };
}

/** Fetch and normalize a single episode's streams via its opaque api id. */
export async function getWatch(episode) {
  const rawId = typeof episode === 'string' ? episode : episode?.id;
  if (typeof rawId !== 'string' || !rawId.trim()) {
    throw new Error('getWatch: episode id is missing');
  }
  const id = rawId.trim().replace(/^\/+/, '');
  if (/\.\.|\\|[?#]/.test(id) || id.split('/').some((part) => !part || !/^[\w.-]+$/.test(part))) {
    throw new Error(`getWatch: unsafe episode id "${rawId}"`);
  }

  const path = id.split('/').map(encodeURIComponent).join('/');
  const url = `${API_BASE}/anivexa/${path}`;
  const context = `Watch request for ${id}`;
  const started = nowMs();
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    logTelemetry(context, url, started, { ok: false, error });
    throw new Error(`Watch request failed: ${error.message}`);
  }
  try {
    const payload = await readJson(response, context);
    if (payload?.error && !payload?.streams && !payload?.stream_url && !payload?.streamUrl) {
      throw new Error(String(payload.error));
    }
    logTelemetry(context, url, started, { ok: true, status: response.status });
    return normalizeWatch(payload);
  } catch (error) {
    logTelemetry(context, url, started, { ok: false, status: response.status, error });
    throw error;
  }
}

/** Proxy telemetry summary; both nested and flattened fields are exposed. */
export async function getHealth() {
  const url = `${API_BASE}/health`;
  const context = 'Health request';
  const started = nowMs();
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    logTelemetry(context, url, started, { ok: false, error });
    throw new Error(`Health request failed: ${error.message}`);
  }
  try {
    const payload = await readJson(response, context);
    logTelemetry(context, url, started, { ok: true, status: response.status });
    const telemetry = payload?.telemetry && typeof payload.telemetry === 'object'
      ? payload.telemetry
      : payload;
    return {
      ...telemetry,
      ok: hasOwn(payload || {}, 'ok') ? payload.ok : telemetry.ok,
      uptime: hasOwn(payload || {}, 'uptime') ? payload.uptime : telemetry.uptime,
      telemetry,
    };
  } catch (error) {
    logTelemetry(context, url, started, { ok: false, status: response.status, error });
    throw error;
  }
}
