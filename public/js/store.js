import { SETTINGS_DEFAULTS, STORAGE_KEY } from './config.js';
import { isNumericId } from './utils.js';

const EVENT_NAME = 'av:store';
const STATUSES = new Set(['watching', 'planning', 'completed', 'dropped']);
const PROGRESS_FIELDS = [
  'episode', 'seconds', 'duration', 'provider', 'audio',
  'episodeTitle', 'mediaTitle', 'coverImage', 'isAdult', 'episodes',
];
const MEDIA_PREF_KEYS = new Set(['subtitleLanguage', 'audio', 'quality']);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// Episode keys are opaque provider ids (or string episode numbers), never
// array indexes. Reject prototype keys before they reach a plain object.
const safeEpisodeKey = (value) => {
  const key = String(value ?? '');
  if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') return '';
  return key;
};

function sanitizeEpisodeRecord(value) {
  const source = cleanObject(value);
  const record = {};
  if (hasOwn(source, 'seconds')) record.seconds = Math.max(0, Number(source.seconds) || 0);
  if (hasOwn(source, 'duration')) record.duration = Math.max(0, Number(source.duration) || 0);
  if (hasOwn(source, 'completedAt') && source.completedAt != null && source.completedAt !== '') {
    const completed = source.completedAt;
    if (typeof completed === 'string') record.completedAt = completed;
    else if (Number.isFinite(Number(completed))) record.completedAt = Number(completed);
  }
  record.updatedAt = Number(source.updatedAt) || Date.now();
  return record;
}

function sanitizeEpisodeMap(value) {
  const out = Object.create(null);
  if (!isRecord(value)) return out;
  for (const [rawKey, item] of Object.entries(value)) {
    const key = safeEpisodeKey(rawKey);
    if (!key || !isRecord(item)) continue;
    out[key] = sanitizeEpisodeRecord(item);
  }
  return out;
}

function sanitizeMediaPrefValue(key, value) {
  if (key === 'audio') return value === 'sub' || value === 'dub' ? value : undefined;
  if (key === 'quality') {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const normalized = String(value).trim().toLowerCase();
    return normalized ? normalized : undefined;
  }
  if (key === 'subtitleLanguage') {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const normalized = String(value).trim();
    return normalized ? normalized.slice(0, 16) : undefined;
  }
  return undefined;
}

function sanitizeMediaPrefs(id, value) {
  const source = cleanObject(value);
  const out = { id: Number(id) };
  for (const key of MEDIA_PREF_KEYS) {
    if (!hasOwn(source, key)) continue;
    const normalized = sanitizeMediaPrefValue(key, source[key]);
    if (normalized !== undefined) out[key] = normalized;
  }
  return out;
}

function storage() {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function cleanObject(value) {
  const out = {};
  if (!isRecord(value)) return out;
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof item === 'function') continue;
    out[key] = item;
  }
  return out;
}

function defaultState() {
  return {
    version: 1,
    settings: {
      ...SETTINGS_DEFAULTS,
      preferredProviders: [...SETTINGS_DEFAULTS.preferredProviders],
    },
    watchlist: Object.create(null),
    progress: Object.create(null),
    mediaPrefs: Object.create(null),
  };
}

function sanitizeSetting(key, value) {
  const fallback = SETTINGS_DEFAULTS[key];
  if (Array.isArray(fallback)) {
    return Array.isArray(value)
      ? value.filter((item) => typeof item === 'string' || typeof item === 'number').map(String)
      : [...fallback];
  }
  if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
  if (typeof fallback === 'string') return typeof value === 'string' ? value : fallback;
  return value;
}

function sanitizeWatchlistEntry(id, value) {
  const entry = cleanObject(value);
  entry.id = Number(id);
  entry.status = STATUSES.has(entry.status) ? entry.status : 'planning';
  entry.updatedAt = Number(entry.updatedAt) || Date.now();
  return entry;
}

function sanitizeProgress(id, value) {
  const source = cleanObject(value);
  const entry = { id: Number(id) };
  for (const field of PROGRESS_FIELDS) {
    if (hasOwn(source, field) && source[field] != null) entry[field] = source[field];
  }
  entry.episode = entry.episode == null ? null : entry.episode;
  entry.seconds = Math.max(0, Number(entry.seconds) || 0);
  entry.duration = Math.max(0, Number(entry.duration) || 0);
  if (entry.audio !== 'sub' && entry.audio !== 'dub') delete entry.audio;
  const episodes = sanitizeEpisodeMap(source.episodes);
  if (Object.keys(episodes).length) entry.episodes = episodes;
  else delete entry.episodes;
  entry.updatedAt = Number(source.updatedAt) || Date.now();
  return entry;
}

function loadState() {
  const result = defaultState();
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) return result;

    if (isRecord(parsed.settings)) {
      for (const [key, value] of Object.entries(parsed.settings)) {
        if (hasOwn(SETTINGS_DEFAULTS, key)) result.settings[key] = sanitizeSetting(key, value);
      }
    }

    const watchlistSource = Array.isArray(parsed.watchlist)
      ? parsed.watchlist.map((entry) => [entry?.id, entry])
      : isRecord(parsed.watchlist) ? Object.entries(parsed.watchlist) : [];
    for (const [id, entry] of watchlistSource) {
      if (!isNumericId(id) || !isRecord(entry)) continue;
      result.watchlist[String(Number(id))] = sanitizeWatchlistEntry(id, entry);
    }

    const progressSource = Array.isArray(parsed.progress)
      ? parsed.progress.map((entry) => [entry?.id, entry])
      : isRecord(parsed.progress) ? Object.entries(parsed.progress) : [];
    for (const [id, entry] of progressSource) {
      if (!isNumericId(id) || !isRecord(entry)) continue;
      result.progress[String(Number(id))] = sanitizeProgress(id, entry);
    }

    const mediaPrefsSource = Array.isArray(parsed.mediaPrefs)
      ? parsed.mediaPrefs.map((entry) => [entry?.id, entry])
      : isRecord(parsed.mediaPrefs) ? Object.entries(parsed.mediaPrefs) : [];
    for (const [id, entry] of mediaPrefsSource) {
      if (!isNumericId(id) || !isRecord(entry)) continue;
      const sanitized = sanitizeMediaPrefs(id, entry);
      if (Object.keys(sanitized).length > 1) result.mediaPrefs[String(Number(id))] = sanitized;
    }
  } catch {
    // Corrupt or unavailable storage: start clean rather than crashing the app.
  }
  return result;
}

let state = loadState();

function snapshot() {
  return {
    version: 1,
    settings: { ...state.settings, preferredProviders: [...state.settings.preferredProviders] },
    watchlist: { ...state.watchlist },
    progress: { ...state.progress },
    mediaPrefs: { ...state.mediaPrefs },
  };
}

function emit(action, detail = {}) {
  if (typeof window === 'undefined' || typeof window.CustomEvent !== 'function') return;
  try {
    const current = snapshot();
    window.dispatchEvent(new window.CustomEvent(EVENT_NAME, {
      detail: {
        key: STORAGE_KEY,
        action,
        state: current,
        settings: current.settings,
        watchlist: Object.values(current.watchlist),
        progress: Object.values(current.progress),
        ...detail,
      },
    }));
  } catch {
    // A listener throwing must not break the mutation that just completed.
  }
}

function persist(action, detail = {}) {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(snapshot()));
  } catch {
    // Quota/private-mode failures should not break in-memory state.
  }
  emit(action, detail);
}

const cloneEntry = (entry) => (entry ? cleanObject(entry) : null);

/* ---------- settings ---------- */

export function getSettings() {
  return { ...state.settings, preferredProviders: [...state.settings.preferredProviders] };
}

export function setSetting(key, value) {
  if (typeof key !== 'string' || !key) throw new Error('setSetting: key is required');
  state.settings[key] = hasOwn(SETTINGS_DEFAULTS, key) ? sanitizeSetting(key, value) : value;
  persist('setting', { key });
  return state.settings[key];
}

export function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  window.addEventListener(EVENT_NAME, fn);
  return () => window.removeEventListener(EVENT_NAME, fn);
}

/* ---------- watchlist ---------- */

export function getWatchlist() {
  return Object.values(state.watchlist)
    .map(cloneEntry)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

export function getWatchlistStatus(id) {
  if (!isNumericId(id)) return null;
  return state.watchlist[String(Number(id))]?.status ?? null;
}

export function setWatchlistStatus(media, status) {
  const id = isRecord(media) ? media.id : media;
  if (!isNumericId(id)) throw new Error(`Invalid media id: ${id}`);
  if (!STATUSES.has(status)) throw new Error(`Invalid watchlist status: ${status}`);
  const numericId = Number(id);
  const entry = sanitizeWatchlistEntry(numericId, { ...cleanObject(media), status, updatedAt: Date.now() });
  state.watchlist[String(numericId)] = entry;
  persist('watchlist:set', { id: numericId, status });
  return cloneEntry(entry);
}

export function removeFromWatchlist(id) {
  if (!isNumericId(id)) return false;
  const key = String(Number(id));
  if (!hasOwn(state.watchlist, key)) return false;
  delete state.watchlist[key];
  persist('watchlist:remove', { id: Number(id) });
  return true;
}

/* ---------- progress ---------- */

export function getProgress(id) {
  if (!isNumericId(id)) return null;
  return cloneEntry(state.progress[String(Number(id))]) || null;
}

export function saveProgress(id, data) {
  if (!isNumericId(id)) throw new Error(`Invalid media id: ${id}`);
  if (!isRecord(data)) throw new Error('saveProgress: progress data must be an object');
  const numericId = Number(id);
  const key = String(numericId);
  const entry = sanitizeProgress(numericId, {
    ...state.progress[key],
    ...cleanObject(data),
    updatedAt: hasOwn(data, 'updatedAt') ? data.updatedAt : Date.now(),
  });
  state.progress[key] = entry;
  persist('progress:save', { id: numericId });
  return cloneEntry(entry);
}

export function getEpisodeProgressMap(id) {
  if (!isNumericId(id)) return {};
  const entry = state.progress[String(Number(id))];
  return { ...sanitizeEpisodeMap(entry?.episodes) };
}

export function saveEpisodeProgress(id, episodeId, data = {}) {
  if (!isNumericId(id)) throw new Error(`Invalid media id: ${id}`);
  const key = safeEpisodeKey(episodeId);
  if (!key) throw new Error('saveEpisodeProgress: episode id is required');
  if (!isRecord(data)) throw new Error('saveEpisodeProgress: data must be an object');
  const numericId = Number(id);
  const episodes = sanitizeEpisodeMap(state.progress[String(numericId)]?.episodes);
  episodes[key] = sanitizeEpisodeRecord({
    ...episodes[key],
    ...cleanObject(data),
    updatedAt: hasOwn(data, 'updatedAt') ? data.updatedAt : Date.now(),
  });
  saveProgress(numericId, { episodes, updatedAt: Date.now() });
  return cloneEntry(episodes[key]);
}

export function getContinueWatching() {
  return Object.entries(state.progress)
    .map(([id, entry]) => {
      const clone = cloneEntry(entry) || {};
      // The nested per-episode heatmap is opt-in via getEpisodeProgressMap();
      // continue-watching consumers keep the original flat shape.
      delete clone.episodes;
      return { ...clone, id: Number(id) };
    })
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

/* ---------- per-media preferences ---------- */

export function getMediaPrefs(id) {
  if (!isNumericId(id)) return {};
  const entry = state.mediaPrefs[String(Number(id))];
  const out = {};
  for (const key of MEDIA_PREF_KEYS) {
    if (entry && hasOwn(entry, key) && entry[key] !== undefined) out[key] = entry[key];
  }
  return out;
}

export function setMediaPref(id, key, value) {
  if (!isNumericId(id)) throw new Error(`Invalid media id: ${id}`);
  if (!MEDIA_PREF_KEYS.has(key)) throw new Error(`Unknown media pref: ${key}`);
  const numericId = Number(id);
  const storeKey = String(numericId);
  const current = sanitizeMediaPrefs(numericId, state.mediaPrefs[storeKey]);
  const normalized = sanitizeMediaPrefValue(key, value);
  if (normalized === undefined) delete current[key];
  else current[key] = normalized;
  if (Object.keys(current).some((entryKey) => MEDIA_PREF_KEYS.has(entryKey))) {
    state.mediaPrefs[storeKey] = current;
  } else {
    delete state.mediaPrefs[storeKey];
  }
  persist('mediaPrefs:set', { id: numericId, key });
  return getMediaPrefs(numericId);
}

/* ---------- import / export ---------- */

export function exportData() {
  return JSON.stringify(snapshot(), null, 2);
}

export function importData(jsonString) {
  if (typeof jsonString !== 'string' || !jsonString.trim()) {
    throw new Error('importData: expected a JSON string');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonString);
  } catch (error) {
    throw new Error(`importData: invalid JSON (${error.message})`);
  }
  if (!isRecord(parsed)) throw new Error('importData: expected a JSON object');
  const source = isRecord(parsed.state) ? parsed.state : parsed;
  if (!['settings', 'watchlist', 'progress', 'mediaPrefs'].some((key) => hasOwn(source, key))) {
    throw new Error('importData: unrecognized data shape');
  }

  const next = defaultState();
  next.settings = { ...state.settings, preferredProviders: [...state.settings.preferredProviders] };
  next.watchlist = { ...state.watchlist };
  next.progress = { ...state.progress };
  next.mediaPrefs = { ...state.mediaPrefs };

  if (isRecord(source.settings)) {
    for (const [key, value] of Object.entries(source.settings)) {
      if (hasOwn(SETTINGS_DEFAULTS, key)) next.settings[key] = sanitizeSetting(key, value);
    }
  }

  const watchlistSource = Array.isArray(source.watchlist)
    ? source.watchlist.map((entry) => [entry?.id, entry])
    : isRecord(source.watchlist) ? Object.entries(source.watchlist) : [];
  let watchlistImported = 0;
  for (const [id, entry] of watchlistSource) {
    if (!isNumericId(id) || !isRecord(entry)) continue;
    const key = String(Number(id));
    next.watchlist[key] = sanitizeWatchlistEntry(id, { ...next.watchlist[key], ...entry });
    watchlistImported += 1;
  }

  const progressSource = Array.isArray(source.progress)
    ? source.progress.map((entry) => [entry?.id, entry])
    : isRecord(source.progress) ? Object.entries(source.progress) : [];
  let progressImported = 0;
  for (const [id, entry] of progressSource) {
    if (!isNumericId(id) || !isRecord(entry)) continue;
    const key = String(Number(id));
    next.progress[key] = sanitizeProgress(id, { ...next.progress[key], ...entry });
    progressImported += 1;
  }

  const mediaPrefsSource = Array.isArray(source.mediaPrefs)
    ? source.mediaPrefs.map((entry) => [entry?.id, entry])
    : isRecord(source.mediaPrefs) ? Object.entries(source.mediaPrefs) : [];
  let mediaPrefsImported = 0;
  for (const [id, entry] of mediaPrefsSource) {
    if (!isNumericId(id) || !isRecord(entry)) continue;
    const key = String(Number(id));
    const sanitized = sanitizeMediaPrefs(id, { ...next.mediaPrefs[key], ...entry });
    if (Object.keys(sanitized).some((entryKey) => MEDIA_PREF_KEYS.has(entryKey))) {
      next.mediaPrefs[key] = sanitized;
      mediaPrefsImported += 1;
    }
  }

  state = next;
  persist('import', { watchlistImported, progressImported, mediaPrefsImported });
  return {
    ok: true,
    settingsImported: isRecord(source.settings) ? Object.keys(source.settings).length : 0,
    watchlistImported,
    progressImported,
    mediaPrefsImported,
  };
}
