// Provider comparison matrix: progressive preferred-provider check, then full fan-out.
import { PROVIDERS, PROVIDER_LABELS, STATUS } from '../config.js';
import * as api from '../api.js';
import * as store from '../store.js';
import { escapeHtml } from '../utils.js';
import { toast } from '../components/toast.js';

const esc = (value) => escapeHtml(String(value ?? ''));
const SIX_HOURS = 6 * 60 * 60 * 1000;
const TEN_MINUTES = 10 * 60 * 1000;
const TELEMETRY_INITIAL_DELAY_MS = 300;
const TELEMETRY_REFRESH_MS = 45000;

// Session-only cache; avoids re-fan-out when a user navigates back to a title.
const rowCache = new Map();

const STATUS_TEXT = {
  [STATUS.READY]: 'Ready',
  [STATUS.PARTIAL]: 'Partial',
  [STATUS.PROXY]: 'Proxy',
  [STATUS.EMPTY]: 'Empty',
  [STATUS.NOMATCH]: 'No match',
};

function labelOf(name) {
  return PROVIDER_LABELS?.[name] || String(name || '').replace(/(^|_)(\w)/g, (_, __, c) => c.toUpperCase());
}

function prettyNumber(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function episodeList(value) {
  return (Array.isArray(value) ? value : []).filter((episode) => episode && episode.id);
}

function fetchedAt(raw) {
  const candidates = [
    raw?.fetchedAt, raw?.cachedAt, raw?.updatedAt,
    raw?.meta?.fetchedAt, raw?.meta?.cachedAt, raw?.meta?.updatedAt,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate > 1e12 ? candidate : candidate * 1000;
    }
    if (typeof candidate === 'string' && candidate) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function latencyText(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const value = Number(ms);
  return value < 1000 ? `${Math.round(value)}ms` : `~${(value / 1000).toFixed(1)}s`;
}

function validLatency(ms) {
  const value = Number(ms);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function telemetryLatency(entry) {
  if (entry == null) return null;
  if (typeof entry !== 'object') return validLatency(entry);
  for (const key of ['medianSuccessLatencyMs', 'medianLatencyMs', 'p50Ms', 'medianLatency', 'median', 'latencyMs']) {
    const value = validLatency(entry[key]);
    if (value != null) return value;
  }
  return null;
}

function parityText(count, expected) {
  const target = prettyNumber(expected);
  if (!target || target < 1) return '<span class="muted">—</span>';
  const diff = count - target;
  if (diff === 0) return '<span class="pm-parity pm-parity--exact">Exact</span>';
  const suffix = Math.abs(diff) === 1 ? 'ep' : 'eps';
  const sign = diff > 0 ? '+' : '';
  return `<span class="pm-parity">${sign}${diff} ${suffix}</span>`;
}

function isPlayable(row, allowProxyDecoded) {
  if (!row) return false;
  if (row.status === STATUS.NOMATCH || row.status === STATUS.EMPTY) return false;
  if (row.status === STATUS.PROXY && !allowProxyDecoded) return false;
  return row.sub.length + row.dub.length > 0;
}

export function mountProviderMatrix(container, options = {}) {
  const { media, onProviderChange, initialProvider, initialAudio } = options;
  const mediaId = media?.id ?? options.id ?? null;
  const initialProviderName = PROVIDERS.includes(initialProvider) ? initialProvider : null;
  let settings = {};
  try {
    settings = store.getSettings?.() || {};
  } catch {
    settings = {};
  }
  const allowProxyDecoded = Boolean(settings.allowProxyDecoded);
  const preferred = Array.isArray(settings.preferredProviders) && settings.preferredProviders.length
    ? settings.preferredProviders.filter((name) => PROVIDERS.includes(name))
    : ['anihq', 'anizone', 'pahenime'];

  const rows = new Map();
  const latencies = new Map();
  const telemetry = new Map();
  const seenRows = new Set();
  let selection = {
    provider: initialProvider || preferred[0] || PROVIDERS[0],
    audio: initialAudio || settings.defaultAudio || 'sub',
  };
  let filter = 'all';
  let stopped = false;
  let destroyed = false;
  let epoch = 0;
  let startedAt = Date.now();
  let counterTimer = null;
  let telemetryTimer = null;
  let loadedFromCache = false;
  let fullDone = false;
  let lastNotified = '';

  const cached = mediaId ? rowCache.get(mediaId) : null;
  if (cached && Date.now() - cached.at < TEN_MINUTES && cached.rows instanceof Map) {
    cached.rows.forEach((row, name) => rows.set(name, row));
    loadedFromCache = true;
    startedAt = cached.at;
  }

  container.classList.add('pm-host');
  // Opt in to the view-owned motion hooks without taking over catalog styling.
  container.dataset.pmMotion = 'watch';
  container.innerHTML = '<div class="pm" data-slot="root"></div>';
  const root = container.querySelector('[data-slot="root"]');

  function playableForAudio(row, audio) {
    return isPlayable(row, allowProxyDecoded) && Boolean(row?.[audio]?.length);
  }

  // Telemetry wins when any playable provider reports a usable latency. The
  // fan-out timing is only a fallback for a completely silent telemetry read.
  function fastestFor(audio) {
    const candidates = [];
    const collect = (fromTelemetry) => {
      for (const name of PROVIDERS) {
        const row = rows.get(name);
        if (!playableForAudio(row, audio)) continue;
        const ms = fromTelemetry ? telemetryLatency(telemetry.get(name)) : validLatency(row?.latencyMs);
        if (ms != null) candidates.push({ provider: name, latencyMs: ms });
      }
    };
    collect(true);
    if (!candidates.length) collect(false);
    if (!candidates.length) return null;
    candidates.sort((a, b) => a.latencyMs - b.latencyMs
      || PROVIDERS.indexOf(a.provider) - PROVIDERS.indexOf(b.provider));
    return candidates[0];
  }

  // Stable priority: preferred providers first, then the configured provider order.
  function rankOf(name) {
    const preferredIndex = preferred.indexOf(name);
    const providerIndex = PROVIDERS.indexOf(name);
    return (preferredIndex < 0 ? PROVIDERS.length : preferredIndex) * PROVIDERS.length + providerIndex;
  }

  function sortProviders(names) {
    return [...names].sort((a, b) => rankOf(a) - rankOf(b));
  }

  function buildRow(name, raw, batchMs) {
    const episodes = raw?.episodes;
    const sub = episodeList(episodes?.sub);
    const dub = episodeList(episodes?.dub);
    const meta = raw?.meta || {};
    const failed = Boolean(raw?.error || raw?.stack || !episodes || typeof episodes !== 'object');
    const proxyDecoded = Boolean(meta.proxyDecoded || meta.encrypted || raw?.proxyDecoded || raw?.proxy);
    const expected = prettyNumber(media?.episodes);
    const total = Math.max(sub.length, dub.length);
    let status;
    if (failed) status = STATUS.NOMATCH;
    else if (!sub.length && !dub.length) status = STATUS.EMPTY;
    else if (proxyDecoded) status = STATUS.PROXY;
    else if ((sub.length > 0) !== (dub.length > 0) || (expected && total < expected)) status = STATUS.PARTIAL;
    else status = STATUS.READY;
    const stamp = fetchedAt(raw);
    return {
      name,
      sub,
      dub,
      status,
      proxyDecoded,
      // Only used as a binary hint; never rendered as a percentage.
      verified: prettyNumber(meta.matchScore) > 0,
      offset: prettyNumber(meta.episodeOffset) || 0,
      latencyMs: batchMs,
      stale: stamp ? Date.now() - stamp > SIX_HOURS : false,
      error: typeof raw?.error === 'string' ? raw.error : null,
      loadedAt: Date.now(),
    };
  }

  function applyData(raw, batchMs) {
    if (!raw || typeof raw !== 'object') return;
    for (const name of PROVIDERS) {
      if (!Object.prototype.hasOwnProperty.call(raw, name)) continue;
      rows.set(name, buildRow(name, raw[name], batchMs));
    }
    if (mediaId) rowCache.set(mediaId, { rows: new Map(rows), at: Date.now() });
  }

  function getSelection() {
    const row = rows.get(selection.provider);
    const list = selection.audio === 'dub' ? row?.dub : row?.sub;
    const fastest = fastestFor(selection.audio);
    return {
      provider: selection.provider,
      audio: selection.audio,
      name: labelOf(selection.provider),
      episodes: Array.isArray(list) ? list.slice() : [],
      status: row?.status ?? null,
      verified: Boolean(row?.verified),
      fastestProvider: fastest?.provider ?? null,
      fastestLatencyMs: fastest?.latencyMs ?? null,
    };
  }

  function initialProviderPending() {
    return Boolean(initialProviderName && !fullDone && !rows.has(initialProviderName));
  }

  function notify() {
    if (destroyed || initialProviderPending()) return;
    const current = getSelection();
    const key = `${current.provider}|${current.audio}|${current.episodes.length}|${current.status}`
      + `|${current.fastestProvider || ''}|${current.fastestLatencyMs ?? ''}`;
    if (key === lastNotified) return;
    lastNotified = key;
    try {
      onProviderChange?.(current);
    } catch {
      // A broken consumer must not break the matrix.
    }
  }

  // The selected provider must always have episodes in the active audio track.
  // With no DUB episodes anywhere we keep the audio choice but mark no row selected.
  function resolveSelection() {
    const playable = sortProviders(PROVIDERS)
      .map((name) => rows.get(name))
      .filter((row) => playableForAudio(row, selection.audio));
    if (!playable.length) return false;
    if (playableForAudio(rows.get(selection.provider), selection.audio)) return false;
    // A saved provider can be outside the preferred tier. Wait for its row
    // before replacing it with a faster provider that happened to load first.
    if (initialProviderName && selection.provider === initialProviderName && !fullDone) return false;
    selection.provider = playable[0].name;
    return true;
  }

  function unavailableNames() {
    return PROVIDERS.filter((name) => {
      const row = rows.get(name);
      return row && [STATUS.NOMATCH, STATUS.EMPTY].includes(row.status);
    });
  }

  function filteredRows() {
    const unavailable = new Set(unavailableNames());
    const names = PROVIDERS.filter((name) => rows.has(name) && !unavailable.has(name));
    if (filter === 'playable') return sortProviders(names.filter((name) => isPlayable(rows.get(name), allowProxyDecoded)));
    if (filter === 'dub') return sortProviders(names.filter((name) => playableForAudio(rows.get(name), 'dub')));
    return sortProviders(names);
  }

  function rowHtml(row, entering = false, index = 0, fastest = null) {
    const audioReady = playableForAudio(row, selection.audio);
    const selected = selection.provider === row.name && audioReady;
    const status = STATUS_TEXT[row.status] || row.status || 'Unknown';
    const statusKey = String(row.status || 'nomatch').toLowerCase();
    const starred = preferred.includes(row.name);
    const tooltip = [
      row.verified ? 'Verified match' : null,
      row.offset ? `Episode offset ${row.offset}` : null,
      row.error ? row.error : null,
    ].filter(Boolean).join(' · ');
    return `
      <div class="pm-row${selected ? ' pm-row--selected' : ''}${entering ? ' pm-row--enter' : ''}"
           role="row" data-provider="${esc(row.name)}"
           style="--pm-row-index:${Math.min(Math.max(index, 0), 18)}">
        <div class="pm-cell pm-provider" role="cell" data-label="Provider">
          ${starred ? '<span class="pm-star" aria-label="Preferred provider" title="Preferred provider">★</span>' : ''}
          <span class="pm-provider__name">${esc(labelOf(row.name))}</span>
          ${fastest?.provider === row.name
            ? `<span class="pm-fastest" title="Fastest available source for this audio">Fastest <span class="pm-fastest__ms">${esc(latencyText(fastest.latencyMs))}</span></span>`
            : ''}
          ${row.verified ? '<span class="pm-verified" title="Verified match" aria-label="Verified match">✓</span>' : ''}
          <span class="pm-provider__key">${esc(row.name)}</span>
          ${tooltip ? `<span class="sr-only">${esc(tooltip)}</span>` : ''}
        </div>
        <div class="pm-cell" role="cell" data-label="Status">
          <span class="pm-status pm-status--${esc(statusKey)}"><span class="pm-dot" aria-hidden="true"></span>${esc(status)}</span>
        </div>
        <div class="pm-cell pm-count" role="cell" data-label="SUB eps">${row.sub.length || '—'}</div>
        <div class="pm-cell pm-count" role="cell" data-label="DUB eps">${row.dub.length || '—'}</div>
        <div class="pm-cell" role="cell" data-label="Parity">${parityText(Math.max(row.sub.length, row.dub.length), media?.episodes)}</div>
        <div class="pm-cell pm-latency" role="cell" data-label="Latency">${esc(latencyText(latencies.get(row.name) ?? row.latencyMs))}</div>
        <div class="pm-cell pm-action-cell" role="cell" data-label="Action">
          <button type="button" class="btn btn--ghost btn--small pm-action" data-action="select" data-provider="${esc(row.name)}"
                  aria-pressed="${selected}" ${audioReady ? '' : `disabled title="No ${esc(selection.audio.toUpperCase())} episodes available from this provider"`}>${selected ? 'Selected' : 'Select'}</button>
        </div>
      </div>`;
  }

  // The segmented thumb is rebuilt after each render because the chips are
  // recreated; it only moves, so reduced motion simply snaps to the new track.
  function syncAudioThumb() {
    const audio = root.querySelector('.pm-audio');
    if (!audio) return;
    let thumb = audio.querySelector('.pm-audio__thumb');
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'pm-audio__thumb';
      thumb.setAttribute('aria-hidden', 'true');
      audio.appendChild(thumb);
    }
    const active = audio.querySelector(`.chip[data-audio="${selection.audio}"]`);
    if (active) {
      thumb.style.setProperty('--pm-thumb-x', `${active.offsetLeft}px`);
      thumb.style.setProperty('--pm-thumb-w', `${active.offsetWidth}px`);
    }
  }

  function render() {
    if (destroyed) return;
    const active = document.activeElement;
    const focusKey = active && root.contains(active) && active.dataset?.action
      ? `${active.dataset.action}:${active.dataset.filter || active.dataset.audio || active.dataset.provider || ''}`
      : null;

    const unavailable = unavailableNames();
    const visible = filteredRows();
    const fastest = fastestFor(selection.audio);
    const pending = stopped ? [] : PROVIDERS.filter((name) => !rows.has(name));
    const anyPlayable = PROVIDERS.some((name) => isPlayable(rows.get(name), allowProxyDecoded));
    const allLoaded = rows.size >= PROVIDERS.length;
    const staleCount = [...rows.values()].filter((row) => row.stale).length;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const noDub = selection.audio === 'dub' && rows.size > 0
      && !PROVIDERS.some((name) => playableForAudio(rows.get(name), 'dub'));

    // One compact progress bar replaces the old stack of placeholder rows.
    const checking = !stopped && !fullDone && pending.length ? `
      <div class="pm-checking" data-slot="checking" role="status">
        <div class="pm-checking__meta">
          <span class="spinner" aria-hidden="true"></span>
          <span>Checking ${pending.length} remaining provider${pending.length === 1 ? '' : 's'}…</span>
          <span class="pm-elapsed muted">${Math.max(1, Math.round((Date.now() - startedAt) / 1000))}s elapsed</span>
          <button type="button" class="btn btn--ghost btn--small" data-action="stop">Use loaded providers</button>
        </div>
        <div class="pm-progress"><span style="width:${Math.round((rows.size / PROVIDERS.length) * 100)}%"></span></div>
      </div>` : '';

    const banners = `
      ${offline ? '<div class="pm-banner pm-banner--warn" role="status">You appear to be offline. Cached provider results may be shown.</div>' : ''}
      ${staleCount ? `<div class="pm-banner pm-banner--warn" role="status">${staleCount} provider result${staleCount === 1 ? '' : 's'} are over 6 hours old. <button type="button" class="btn btn--ghost btn--small" data-action="refresh">Refresh all</button></div>` : ''}
      ${loadedFromCache ? '<div class="pm-banner pm-banner--info" role="status">Using recently checked providers. <button type="button" class="btn btn--ghost btn--small" data-action="refresh">Check again</button></div>' : ''}
      ${noDub ? '<div class="pm-banner pm-banner--warn pm-banner--audio" role="status">No provider has DUB episodes for this title yet. <button type="button" class="btn btn--ghost btn--small" data-action="audio" data-audio="sub">Switch to SUB</button></div>' : ''}`;

    const toolbar = `
      <div class="pm-toolbar">
        <div class="pm-filters" role="group" aria-label="Filter providers">
          <button type="button" class="chip${filter === 'all' ? ' chip--active' : ''}" data-action="filter" data-filter="all" aria-pressed="${filter === 'all'}">All</button>
          <button type="button" class="chip${filter === 'playable' ? ' chip--active' : ''}" data-action="filter" data-filter="playable" aria-pressed="${filter === 'playable'}">Playable</button>
          <button type="button" class="chip${filter === 'dub' ? ' chip--active' : ''}" data-action="filter" data-filter="dub" aria-pressed="${filter === 'dub'}">Has Dub</button>
        </div>
        <div class="pm-audio" role="group" aria-label="Audio track">
          <button type="button" class="chip${selection.audio === 'sub' ? ' chip--active' : ''}" data-action="audio" data-audio="sub" aria-pressed="${selection.audio === 'sub'}">SUB</button>
          <button type="button" class="chip${selection.audio === 'dub' ? ' chip--active' : ''}" data-action="audio" data-audio="dub" aria-pressed="${selection.audio === 'dub'}">DUB</button>
        </div>
        ${fastest && fastest.provider !== selection.provider ? `
          <button type="button" class="btn btn--ghost btn--small pm-fastest-use" data-action="use-fastest">Use fastest now</button>` : ''}
        <button type="button" class="btn btn--ghost btn--small pm-refresh" data-action="refresh">Refresh all</button>
      </div>`;

    const table = `
      <div class="pm-table" role="table" aria-label="Provider availability">
        <div class="pm-row pm-row--head" role="row">
          <div class="pm-cell" role="columnheader">Provider</div>
          <div class="pm-cell" role="columnheader">Status</div>
          <div class="pm-cell" role="columnheader">SUB eps</div>
          <div class="pm-cell" role="columnheader">DUB eps</div>
          <div class="pm-cell" role="columnheader">Parity</div>
          <div class="pm-cell" role="columnheader">Latency</div>
          <div class="pm-cell" role="columnheader">Action</div>
        </div>
        ${visible.map((name, index) => rowHtml(rows.get(name), !seenRows.has(name), index, fastest)).join('')}
      </div>`;

    const accordion = unavailable.length ? `
      <details class="pm-unavailable">
        <summary>${unavailable.length} unavailable provider${unavailable.length === 1 ? '' : 's'} — show details</summary>
        <div class="pm-table pm-table--compact" role="table" aria-label="Unavailable providers">
          ${unavailable.map((name, index) => rowHtml(rows.get(name), false, index, fastest)).join('')}
        </div>
      </details>` : '';

    const empty = !stopped && allLoaded && !anyPlayable ? `
      <div class="empty-state pm-empty" role="status">
        <p>No providers have episodes for this title right now.</p>
        <div class="row">
          <button type="button" class="btn btn--ghost" data-action="refresh">Retry All</button>
          <a class="btn btn--ghost" data-link href="${esc(media?.siteUrl || (mediaId ? `https://anilist.co/anime/${mediaId}` : 'https://anilist.co'))}" target="_blank" rel="noopener noreferrer">Open on AniList</a>
        </div>
      </div>` : '';

    root.innerHTML = `
      <div class="pm-live" aria-live="polite">${rows.size} of ${PROVIDERS.length} providers loaded</div>
      ${banners}
      ${toolbar}
      ${table}
      ${checking}
      ${accordion}
      ${empty}`;

    for (const name of visible) seenRows.add(name);
    syncAudioThumb();

    if (focusKey) {
      const match = [...root.querySelectorAll('button')].find((button) =>
        !button.disabled && `${button.dataset.action}:${button.dataset.filter || button.dataset.audio || button.dataset.provider || ''}` === focusKey);
      match?.focus({ preventScroll: true });
    }
  }

  function updateElapsed() {
    const el = root.querySelector('.pm-elapsed');
    if (el) el.textContent = `${Math.max(1, Math.round((Date.now() - startedAt) / 1000))}s elapsed`;
  }

  async function loadTier(providers, full) {
    const myEpoch = epoch;
    const began = Date.now();
    try {
      const raw = await api.getEpisodes(mediaId, { providers, map: false });
      if (destroyed || myEpoch !== epoch) return;
      applyData(raw, Date.now() - began);
    } catch (err) {
      if (destroyed || myEpoch !== epoch) return;
      if (!full) toast('Preferred providers could not be checked. Falling back to the full provider list.');
    }
    if (destroyed || myEpoch !== epoch) return;
    if (full) {
      fullDone = true;
      clearInterval(counterTimer);
      counterTimer = null;
    }
    resolveSelection();
    render();
    notify();
  }

  // One delayed read, then a steady refresh. The recursive timeout keeps the
  // single handle that destroy() clears and avoids overlapping health calls.
  function scheduleTelemetry(delay) {
    if (destroyed || typeof api.getHealth !== 'function') return;
    clearTimeout(telemetryTimer);
    telemetryTimer = setTimeout(async () => {
      telemetryTimer = null;
      if (destroyed) return;
      try {
        const health = await api.getHealth();
        if (destroyed) return;
        const payload = health?.telemetry || health || {};
        const byProvider = payload.providers || payload.byProvider || {};
        telemetry.clear();
        latencies.clear();
        for (const name of PROVIDERS) {
          if (!Object.prototype.hasOwnProperty.call(byProvider, name)) continue;
          const entry = byProvider[name];
          if (entry == null) continue;
          telemetry.set(name, entry);
          const ms = telemetryLatency(entry);
          if (ms != null) latencies.set(name, ms);
        }
        render();
        notify();
      } catch {
        // Latency telemetry is optional.
      }
      if (!destroyed) scheduleTelemetry(TELEMETRY_REFRESH_MS);
    }, delay);
  }

  function loadAll() {
    if (!mediaId) {
      render();
      return;
    }
    const firstTier = initialProviderName && !preferred.includes(initialProviderName)
      ? [initialProviderName, ...preferred]
      : preferred;
    if (!loadedFromCache && firstTier.length < PROVIDERS.length) loadTier(firstTier, false);
    // Full fan-out runs in the background while the preferred rows are already usable.
    loadTier([], true);
    if (counterTimer == null && !stopped) counterTimer = setInterval(updateElapsed, 1000);
    scheduleTelemetry(TELEMETRY_INITIAL_DELAY_MS);
  }

  function refresh() {
    epoch++;
    rows.clear();
    latencies.clear();
    telemetry.clear();
    seenRows.clear();
    rowCache.delete(mediaId);
    loadedFromCache = false;
    stopped = false;
    fullDone = false;
    startedAt = Date.now();
    lastNotified = '';
    render();
    loadAll();
    notify();
  }

  function onClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button || !root.contains(button)) return;
    const action = button.dataset.action;
    if (action === 'use-fastest') {
      const best = fastestFor(selection.audio);
      if (!best || !playableForAudio(rows.get(best.provider), selection.audio)) return;
      selection.provider = best.provider;
      render();
      notify();
      const shown = latencyText(best.latencyMs);
      const toastLatency = shown.endsWith('ms') ? `${shown.slice(0, -2)} ms` : shown;
      toast(`Switched to fastest source: ${labelOf(best.provider)} (${toastLatency})`);
      return;
    }
    if (action === 'select') {
      const name = button.dataset.provider;
      if (!playableForAudio(rows.get(name), selection.audio)) return;
      selection.provider = name;
      render();
      notify();
      return;
    }
    if (action === 'filter') {
      filter = button.dataset.filter || 'all';
      render();
      return;
    }
    if (action === 'audio') {
      const audio = button.dataset.audio === 'dub' ? 'dub' : 'sub';
      if (audio === selection.audio) return;
      selection.audio = audio;
      resolveSelection();
      render();
      notify();
      return;
    }
    if (action === 'stop') {
      stopped = true;
      fullDone = true;
      epoch++;
      clearInterval(counterTimer);
      counterTimer = null;
      render();
      notify();
      return;
    }
    if (action === 'refresh') refresh();
  }

  function onOnline() { render(); }
  function onOffline() { render(); }

  root.addEventListener('click', onClick);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
  }

  resolveSelection();
  render();
  loadAll();

  return {
    destroy() {
      destroyed = true;
      epoch++;
      root.removeEventListener('click', onClick);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      }
      clearInterval(counterTimer);
      clearTimeout(telemetryTimer);
      counterTimer = null;
      telemetryTimer = null;
      rows.clear();
      latencies.clear();
      telemetry.clear();
      seenRows.clear();
    },
    refresh,
    getSelection,
  };
}
