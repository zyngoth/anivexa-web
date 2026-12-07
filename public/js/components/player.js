// Native video player with lazy hls.js, ASS subtitles, custom controls,
// keyboard shortcuts and automatic provider failover.
import { getWatch } from '../api.js';
import { PROVIDER_LABELS } from '../config.js';
import * as store from '../store.js';
import { toast } from '../components/toast.js';
import { mountSubtitles } from './subtitles.js';
import { startDownload, updateDownload, finishDownload, failDownload, toggleDownloads } from './downloads.js';

const HLS_ENGINE = '/vendor/hls/hls.min.js';
const HLS_TIMEOUT = 12000;
const PROGRESS_INTERVAL = 5000;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const SKIP_INTRO_SECONDS = 85;
const TELEMETRY_MAX = 200;

let hlsPromise = null;

function debugTelemetryEnabled() {
  try { return store.getSettings?.()?.debugTelemetry === true; } catch { return false; }
}

function telemetry(event, detail = {}) {
  const entry = { ts: new Date().toISOString(), event, ...detail };
  try {
    const buf = Array.isArray(window.__anivexaTelemetry) ? window.__anivexaTelemetry : [];
    buf.push(entry);
    if (buf.length > TELEMETRY_MAX) buf.splice(0, buf.length - TELEMETRY_MAX);
    window.__anivexaTelemetry = buf;
  } catch { /* noop */ }
  if (debugTelemetryEnabled()) {
    try { console.info('[anivexa:telemetry]', event, detail); } catch { /* noop */ }
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class' || key === 'className') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const ICON_PATHS = {
  play: '<path d="M8 4.8v14.4L19 12z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
  back: '<path d="M12 5a7.5 7.5 0 1 0 7 4.8"/><path d="M12 2.5v4h4"/>',
  forward: '<path d="M12 5a7.5 7.5 0 1 1-7 4.8"/><path d="M12 2.5v4H8"/>',
  volume: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 9a4 4 0 0 1 0 6"/>',
  muted: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="m16 9 5 6M21 9l-5 6"/>',
  pip: '<rect x="3" y="4.5" width="18" height="14" rx="2.5"/><rect x="12" y="11" width="7" height="5" rx="1"/>',
  download: '<path d="M12 3.5v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 20h15"/>',
  fullscreen: '<path d="M8.5 3.5h-5v5"/><path d="M15.5 3.5h5v5"/><path d="M20.5 15.5v5h-5"/><path d="M3.5 15.5v5h5"/>',
  fullscreenExit: '<path d="M3.5 8.5h5v-5"/><path d="M20.5 8.5h-5v-5"/><path d="M20.5 15.5h-5v5"/><path d="M3.5 15.5h5v5"/>',
  more: '<circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', focusable: 'false',
  })) svg.setAttribute(key, value);
  svg.innerHTML = ICON_PATHS[name] || '';
  return svg;
}

function setIcon(button, name) {
  button?.replaceChildren(icon(name));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatTime(value) {
  const seconds = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${String(mins).padStart(2, '0')}:${secs}` : `${mins}:${secs}`;
}

function providerLabel(name) {
  if (!name) return 'Unknown source';
  return PROVIDER_LABELS?.[name] || String(name).replace(/(^|[-_])\w/g, (part) => part.replace(/[-_]/, '').toUpperCase());
}

function proxied(url) {
  if (typeof url !== 'string' || !url) return '';
  if (/^(https?:)?\/\//i.test(url)) return `/api/media?url=${encodeURIComponent(url)}`;
  return url;
}

function loadHls() {
  if (hlsPromise) return hlsPromise;
  hlsPromise = new Promise((resolve, reject) => {
    if (window.Hls) {
      resolve(window.Hls);
      return;
    }
    const script = document.createElement('script');
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      script.remove();
      finish(reject, new Error('HLS engine timed out'));
    }, HLS_TIMEOUT);
    script.src = HLS_ENGINE;
    script.async = true;
    script.onload = () => {
      if (typeof window.Hls !== 'function') {
        script.remove();
        finish(reject, new Error('HLS engine did not initialise'));
        return;
      }
      finish(resolve, window.Hls);
    };
    script.onerror = () => {
      script.remove();
      finish(reject, new Error('HLS engine could not be downloaded'));
    };
    document.head.append(script);
  }).catch((error) => {
    hlsPromise = null;
    throw error;
  });
  return hlsPromise;
}

function streamNeedsProxy(stream) {
  if (!stream) return false;
  return Boolean(
    stream.requiresProxy || stream.proxy || stream.encrypted || stream.proxyDecoded ||
    /flixcloud/i.test(String(stream.server || ''))
  );
}

function candidateNeedsProxy(episode) {
  if (!episode) return false;
  return Boolean(
    episode.requiresProxy || episode.proxy || episode.proxyDecoded ||
    /flixcloud/i.test(String(episode.server || ''))
  );
}

function pickStream(data) {
  let streams = Array.isArray(data?.streams) ? data.streams.slice() : [];
  if (!streams.length && data?.stream?.url) streams = [data.stream];
  if (!streams.length && data?.stream_url) streams = [{ ...data, url: data.stream_url, type: 'hls' }];
  streams = streams.filter((stream) => stream && stream.url);
  const allowProxy = true; // stream-level proxy gating happens before pickStream
  const usable = streams.filter((stream) => allowProxy && !streamNeedsProxy(stream));
  const pool = usable.length ? usable : streams;
  const byPriority = (a, b) => Number(b.priority || 0) - Number(a.priority || 0);
  return [...pool].sort((a, b) => {
    if (Boolean(a.isActive) !== Boolean(b.isActive)) return a.isActive ? -1 : 1;
    return byPriority(a, b);
  })[0] || null;
}

/**
 * mountPlayer(container, { media, episode, provider, audio, candidates,
 *   settings, onProgress, onEnded, onError, onSourceChange })
 *   -> { destroy(), switchEpisode(episode), setCandidates(), setSubtitleTracks(),
 *        setSubtitleLanguage(), getState(), getVideo(), getRoot(), play(),
 *        pause(), setCallbacks(), setSettings() }
 *
 * Callbacks are mutable so a handed-off player can be reattached to a fresh
 * watch view without reloading its stream or losing its listeners.
 */
export function mountPlayer(container, opts = {}) {
  const { media = null, candidates = [] } = opts;
  const noop = () => {};
  const handlers = {
    onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : noop,
    onEnded: typeof opts.onEnded === 'function' ? opts.onEnded : noop,
    onError: typeof opts.onError === 'function' ? opts.onError : noop,
    onSourceChange: typeof opts.onSourceChange === 'function' ? opts.onSourceChange : noop,
  };
  const settings = opts.settings || {};
  const animeId = media?.id || opts.mediaId || null;
  const readMediaPrefs = () => {
    if (!animeId) return null;
    try {
      if (typeof store.getMediaPrefs === 'function') return store.getMediaPrefs(animeId) || null;
      const progress = store.getProgress?.(animeId);
      return progress && progress.prefs && typeof progress.prefs === 'object' ? progress.prefs : null;
    } catch { return null; }
  };
  const writeMediaPref = (patch) => {
    if (!animeId || !patch || typeof patch !== 'object') return;
    try {
      if (typeof store.setMediaPref === 'function') {
        store.setMediaPref(animeId, patch);
        return;
      }
      const progress = store.getProgress?.(animeId);
      if (progress && progress.prefs && typeof progress.prefs === 'object') {
        store.saveProgress?.(animeId, { ...progress, prefs: { ...progress.prefs, ...patch } });
      }
    } catch { /* noop */ }
  };
  let currentEpisode = opts.episode || null;
  let currentProvider = opts.provider || currentEpisode?.provider || null;
  let currentAudio = opts.audio || currentEpisode?.audio || null;
  const candidateList = Array.isArray(candidates) ? candidates.filter((ep) => ep && ep.id != null) : [];

  let destroyed = false;
  let loadToken = 0;
  let sourceToken = 0;
  let hls = null;
  let subtitles = null;
  let subtitlesEnabled = true;
  let source = null;
  let watchDownloads = [];
  let watchdog = null;
  let hideTimer = null;
  let switchTimer = null;
  let lastProgressAt = 0;
  let seeking = false;
  let currentLevel = -1;
  let qualityLevels = [];
  const tried = new Set();
  const cleanups = [];

  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };
  const clearWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = null;
  };

  const root = el('div', { class: 'watch-player', tabindex: '0' });
  const frame = el('div', { class: 'watch-player__frame' });
  const video = el('video', {
    class: 'watch-player__video',
    playsinline: true,
    preload: 'metadata',
    crossorigin: 'anonymous',
    'aria-label': 'Anime video',
  });
  const statusRegion = el('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const loading = el('div', { class: 'watch-player__loading', role: 'status' },
    el('span', { class: 'spinner', 'aria-hidden': 'true' }),
    el('div', { class: 'watch-player__loading-copy' },
      el('span', { class: 'watch-player__loading-text', text: 'Connecting to provider…' }),
      el('span', {
        class: 'watch-player__loading-shimmer av-shimmer', 'aria-hidden': 'true', 'data-motion-loop': true,
      }),
    ),
  );
  const ended = el('div', { class: 'watch-player__ended', hidden: true },
    el('strong', { class: 'watch-player__ended-title', text: 'Episode complete' }),
    el('span', { class: 'watch-player__ended-sub muted', text: 'Up next' }),
    el('div', { class: 'watch-player__ended-actions' },
      el('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'next' }, 'Play next'),
      el('button', { type: 'button', class: 'btn btn--ghost', 'data-action': 'replay' }, 'Replay'),
    ),
  );
  const failed = el('div', { class: 'watch-player__failed', hidden: true },
    el('strong', { text: 'No playable source right now' }),
    el('p', { class: 'muted watch-player__failed-detail' }),
    el('div', { class: 'watch-player__failed-sources', role: 'group', 'aria-label': 'Try another source' }),
    el('div', { class: 'watch-player__failed-actions' },
      el('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'retry', 'aria-label': 'Retry current source' }, 'Retry source'),
      media?.siteUrl ? el('a', { class: 'btn btn--ghost', href: media.siteUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open on AniList') : null,
    ),
  );
  // Sits above every other frame overlay so a source swap never flashes black.
  const switching = el('div', { class: 'watch-player__switching', hidden: true, 'aria-hidden': 'true' },
    el('span', { class: 'spinner', 'aria-hidden': 'true' }),
    el('span', { class: 'watch-player__switching-text', text: 'Switching stream…' }),
  );

  frame.append(video, loading, ended, failed, switching);

  const playBtn = el('button', { type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Play', 'data-action': 'play' }, icon('play'));
  const backBtn = el('button', { type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Back 10 seconds', 'data-action': 'back' }, icon('back'));
  const fwdBtn = el('button', { type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Forward 10 seconds', 'data-action': 'forward' }, icon('forward'));
  const muteBtn = el('button', { type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Mute', 'data-action': 'mute' }, icon('volume'));
  const volume = el('input', {
    class: 'watch-ctrl__range watch-ctrl__volume', type: 'range', min: '0', max: '100', step: '1',
    value: '100', 'aria-label': 'Volume', 'aria-valuetext': '100%',
  });
  const timeLabel = el('span', { class: 'watch-ctrl__time mono', text: '0:00 / 0:00' });
  const seek = el('input', {
    class: 'watch-ctrl__range watch-ctrl__seek', type: 'range', min: '0', max: '1000', step: '1',
    value: '0', 'aria-label': 'Seek', 'aria-valuetext': '0:00 of 0:00',
  });
  const speed = el('select', { class: 'select watch-ctrl__select', 'aria-label': 'Playback speed' },
    ...SPEEDS.map((value) => el('option', { value: String(value), selected: value === 1 }, `${value}×`)),
  );
  const quality = el('select', { class: 'select watch-ctrl__select', 'aria-label': 'Quality', hidden: true },
    el('option', { value: '-1' }, 'Auto'),
  );
  const subSlot = el('div', { class: 'watch-ctrl__subs' });
  const pipBtn = el('button', {
    type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Picture in picture', 'data-action': 'pip',
    hidden: !document.pictureInPictureEnabled,
  }, icon('pip'));
  const downloadBtn = el('button', {
    type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Download', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-action': 'download',
  }, icon('download'));
  const downloadMenu = el('div', { class: 'watch-download-menu', role: 'menu', hidden: true },
    el('button', { type: 'button', class: 'watch-download-menu__item', role: 'menuitem', 'data-action': 'download-episode' }, 'Download episode'),
    el('button', { type: 'button', class: 'watch-download-menu__item', role: 'menuitem', 'data-action': 'download-season' }, 'Download season (.zip)'),
    el('button', { type: 'button', class: 'watch-download-menu__item', role: 'menuitem', 'data-action': 'downloads-panel' }, 'Downloads'),
  );
  const downloadWrap = el('div', { class: 'watch-download' }, downloadBtn, downloadMenu);
  const fullBtn = el('button', { type: 'button', class: 'btn btn--icon watch-ctrl', 'aria-label': 'Enter fullscreen', 'data-action': 'fullscreen' }, icon('fullscreen'));
  const skipIntroBtn = el('button', {
    type: 'button',
    class: 'btn btn--ghost watch-ctrl watch-ctrl--skip',
    'aria-label': `Skip intro ${SKIP_INTRO_SECONDS} seconds`,
    title: `Skip ${SKIP_INTRO_SECONDS}s (I)`,
    'data-action': 'skip-intro',
    hidden: true,
  }, `Skip ${SKIP_INTRO_SECONDS}s`);

  const shortcutsClose = el('button', {
    type: 'button',
    class: 'watch-shortcuts__close btn btn--ghost btn--icon',
    'aria-label': 'Close keyboard shortcuts',
    'data-action': 'close-shortcuts',
  }, '×');
  const shortcutsPanel = el('div', {
    class: 'watch-shortcuts',
    role: 'dialog',
    'aria-modal': 'false',
    'aria-label': 'Keyboard shortcuts',
    hidden: true,
  },
    el('div', { class: 'watch-shortcuts__head' },
      el('strong', { text: 'Keyboard shortcuts' }),
      shortcutsClose,
    ),
    el('div', { class: 'watch-shortcuts__body' },
      ...[
        ['Space / K', 'Play or pause'],
        ['J / ←', 'Seek backward 10s / 5s'],
        ['L / →', 'Seek forward 10s / 5s'],
        ['↑ / ↓', 'Volume up / down'],
        ['M', 'Mute or unmute'],
        ['F', 'Fullscreen'],
        ['C', 'Toggle subtitles'],
        ['I', `Skip intro ${SKIP_INTRO_SECONDS}s`],
        ['[ / ]', 'Playback speed'],
        ['Shift+N / Shift+P', 'Next / previous episode'],
        ['?', 'Show keyboard shortcuts'],
      ].map(([key, desc]) => el('div', { class: 'watch-shortcuts__row' },
        el('kbd', { class: 'watch-shortcuts__key mono', text: key }),
        el('span', { class: 'watch-shortcuts__desc', text: desc }),
      )),
    ),
  );

  const moreBtn = el('button', {
    type: 'button',
    class: 'btn btn--icon watch-ctrl watch-ctrl--more',
    'aria-label': 'More controls',
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    'data-action': 'more',
  }, icon('more'));
  const morePanel = el('div', { class: 'watch-player__more-panel', role: 'group', 'aria-label': 'More player controls', hidden: false },
    backBtn, fwdBtn, muteBtn, volume, speed, quality, subSlot, downloadWrap, pipBtn,
  );
  const moreWrap = el('div', { class: 'watch-player__more' }, moreBtn, morePanel);

  const seekRow = el('div', { class: 'watch-player__seekrow' }, seek, timeLabel);
  const ctrlRow = el('div', { class: 'watch-player__ctrlrow' },
    el('div', { class: 'watch-player__ctrlgroup watch-player__ctrlgroup--primary' }, playBtn),
    el('div', { class: 'watch-player__ctrlgroup watch-player__ctrlgroup--end' }, skipIntroBtn, moreWrap, fullBtn),
  );
  const controls = el('div', { class: 'watch-player__controls' }, seekRow, ctrlRow);
  root.append(frame, controls, shortcutsPanel, statusRegion);
  container.replaceChildren(root);

  function announce(message) {
    statusRegion.textContent = message;
  }

  function closeDownloadMenu() {
    if (downloadMenu.hidden) return;
    downloadMenu.hidden = true;
    downloadBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleDownloadMenu() {
    const nextHidden = !downloadMenu.hidden;
    downloadMenu.hidden = nextHidden;
    downloadBtn.setAttribute('aria-expanded', String(!nextHidden));
    if (!nextHidden) {
      const first = downloadMenu.querySelector('[role="menuitem"]');
      first?.focus?.();
    }
  }

  const mobileControlsMq = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 600px)') : null;
  function isMobileControls() { return Boolean(mobileControlsMq?.matches); }
  function closeMoreMenu({ restoreFocus = false } = {}) {
    if (morePanel.hidden) return;
    morePanel.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    root.classList.remove('has-more-menu');
    if (restoreFocus) moreBtn.focus?.();
  }
  function openMoreMenu() {
    if (!isMobileControls() || !morePanel.hidden) return;
    closeDownloadMenu();
    morePanel.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    root.classList.add('has-more-menu');
    const first = morePanel.querySelector('button:not([hidden]), [href], input, select, textarea');
    first?.focus?.();
  }
  function toggleMoreMenu() {
    if (morePanel.hidden) openMoreMenu();
    else closeMoreMenu({ restoreFocus: true });
  }
  function syncMoreMenuMode() {
    if (!isMobileControls()) {
      morePanel.hidden = false;
      moreBtn.setAttribute('aria-expanded', 'false');
      root.classList.remove('has-more-menu');
    } else if (!root.classList.contains('has-more-menu')) {
      morePanel.hidden = true;
      moreBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function safeFilename(name) {
    return String(name || 'anivexa-download')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || 'anivexa-download';
  }

  async function validateDownloadUrl(url) {
    if (!url) return { ok: false, reason: 'Missing download URL' };
    try {
      const res = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
      const type = String(res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok) {
        let detail = '';
        try {
          const get = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-0' }, credentials: 'same-origin' });
          const data = await get.clone().json().catch(() => null);
          detail = data?.detail || data?.error || '';
          if (get.body) await get.body.cancel().catch(() => {});
        } catch {}
        return { ok: false, reason: detail || `Server returned ${res.status}` };
      }
      if (type.includes('text/html') || type.includes('application/json')) {
        return { ok: false, reason: 'Server returned a web page/error instead of media' };
      }
      return { ok: true, contentType: type };
    } catch (error) {
      return { ok: false, reason: error?.message || 'Download validation failed' };
    }
  }

  function triggerDownloadDirect(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || '';
    a.rel = 'noopener noreferrer';
    document.body.append(a);
    a.click();
    a.remove();
    return { ok: true };
  }

  async function triggerDownload(url, filename) {
    if (!url) return { ok: false, reason: 'Missing download URL' };
    const check = await validateDownloadUrl(url);
    if (!check.ok) return check;
    return triggerDownloadDirect(url, filename);
  }

  function isM3u8Url(u) {
    return /\.m3u8(\?|$)/i.test(String(u || ''));
  }

  function currentEpisodeDownloadUrl() {
    const candidates = [];
    const push = (value) => {
      const u = typeof value === 'string' ? value : value?.url || value?.download?.url || value?.download || '';
      if (u && !candidates.includes(u)) candidates.push(u);
    };
    push(source?.download);
    watchDownloads.forEach(push);
    push(source?.url);
    const direct = candidates.find((u) => !isM3u8Url(u));
    if (direct) return { url: direct, kind: 'direct' };
    const hls = candidates.find((u) => isM3u8Url(u));
    if (hls) return { url: hls, kind: 'hls' };
    return { url: '', kind: 'none' };
  }

  async function downloadCurrentEpisode() {
    const { url, kind } = currentEpisodeDownloadUrl();
    const mediaTitle = media?.title?.english || media?.title?.romaji || media?.title?.native || 'Anime';
    const epNum = currentEpisode?.number != null ? `-ep-${currentEpisode.number}` : '';
    const ext = kind === 'hls' ? '.mp4' : /\.webm(\?|$)/i.test(url) ? '.webm' : /\.mkv(\?|$)/i.test(url) ? '.mkv' : '.mp4';
    const filename = safeFilename(`${mediaTitle}${epNum}`) + ext;
    const label = `${mediaTitle}${currentEpisode?.number != null ? ` — Ep ${currentEpisode.number}` : ''}`;

    if (!url) {
      const jobId = startDownload(label, { detail: 'Checking source…' });
      failDownload(jobId, 'No downloadable source available for this episode.');
      telemetry('download.unavailable', { episodeId: currentEpisode?.id || null });
      return;
    }

    const isHls = kind === 'hls';
    const jobId = startDownload(label, { detail: isHls ? 'Preparing server MP4 transcode…' : 'Checking download…' });
    telemetry('download.start', { type: isHls ? 'hls-transcode' : 'direct', episodeId: currentEpisode?.id || null, url });
    try {
      const dlUrl = `/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}`;
      if (isHls) {
        // HLS transcode can take a while before first bytes; skip preflight HEAD and start download.
        triggerDownloadDirect(dlUrl, filename);
        finishDownload(jobId, { status: 'success', detail: 'Server transcode started — browser will save MP4 when ready' });
        return;
      }
      const result = await triggerDownload(dlUrl, filename);
      if (result.ok) {
        finishDownload(jobId, { status: 'success', detail: 'Download started in browser' });
      } else {
        // If direct download failed because it's actually HLS, retry via transcode.
        if (/HLS|mpegurl|manifest/i.test(result.reason || '')) {
          updateDownload(jobId, { detail: 'Detected HLS — starting server MP4 transcode…', status: 'packaging' });
          const hlsUrl = `/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(safeFilename(`${mediaTitle}${epNum}`) + '.mp4')}`;
          triggerDownloadDirect(hlsUrl, safeFilename(`${mediaTitle}${epNum}`) + '.mp4');
          finishDownload(jobId, { status: 'success', detail: 'Server transcode started — browser will save MP4 when ready' });
        } else {
          failDownload(jobId, result.reason || 'Download failed');
          telemetry('download.error', { type: 'direct', message: result.reason || 'Download failed' });
        }
      }
    } catch (error) {
      failDownload(jobId, error?.message || 'Download could not be started');
      telemetry('download.error', { type: kind, message: error?.message || String(error) });
    }
  }

  function captureLastFrame() {
    try {
      if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return '';
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.72);
    } catch {
      // Cross-origin streams can taint the canvas; the frosted layer still works.
      return '';
    }
  }

  function showSwitchOverlay(message) {
    if (destroyed) return;
    const frame = captureLastFrame();
    switching.style.backgroundImage = frame
      ? `linear-gradient(rgb(11 13 18 / 58%), rgb(11 13 18 / 58%)), url("${frame}")`
      : '';
    switching.querySelector('.watch-player__switching-text').textContent = message || 'Switching stream…';
    switching.hidden = false;
    if (switchTimer) clearTimeout(switchTimer);
    switchTimer = setTimeout(hideSwitchOverlay, 12000);
  }

  function hideSwitchOverlay() {
    if (switchTimer) {
      clearTimeout(switchTimer);
      switchTimer = null;
    }
    switching.hidden = true;
  }

  // The shared toast stack owns dismissal; tag the newest toast so watch.css
  // can slide it in (or fade it in when motion is paused/reduced).
  function markSwitchToast() {
    if (destroyed) return;
    const node = document.querySelector('.av-toast-stack')?.lastElementChild;
    if (!node || node.classList.contains('watch-switch-toast')) return;
    node.classList.add('watch-switch-toast');
    if (!window.AnivexaMotion?.motionEnabled?.()) {
      node.classList.add('watch-switch-toast--fade');
      node.style.opacity = '0';
      void node.offsetWidth;
      node.style.opacity = '1';
    }
  }

  function playLabel() {
    setIcon(playBtn, video.paused ? 'play' : 'pause');
    playBtn.setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
  }

  function syncSkipIntro() {
    const show = !video.paused && !video.ended;
    skipIntroBtn.hidden = !show;
    skipIntroBtn.tabIndex = show ? 0 : -1;
  }

  function togglePlay() {
    if (video.paused || video.ended) video.play().catch(() => {});
    else video.pause();
  }

  function seekBy(seconds) {
    if (!Number.isFinite(video.duration)) return;
    video.currentTime = clamp(video.currentTime + seconds, 0, video.duration);
    updateTime();
  }

  function paintVolume() {
    const level = Math.round((video.muted ? 0 : video.volume) * 100);
    volume.value = String(level);
    volume.setAttribute('aria-valuetext', `${level}%`);
    setIcon(muteBtn, video.muted || level === 0 ? 'muted' : 'volume');
    muteBtn.setAttribute('aria-label', video.muted || level === 0 ? 'Unmute' : 'Mute');
  }

  function setVolume(value, { unmute = false } = {}) {
    if (unmute) video.muted = false;
    video.volume = clamp(value, 0, 1);
    paintVolume();
  }

  function updateTime() {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const now = video.currentTime || 0;
    if (!seeking) seek.value = String(duration ? Math.round((now / duration) * 1000) : 0);
    seek.setAttribute('aria-valuetext', `${formatTime(now)} of ${formatTime(duration)}`);
    timeLabel.textContent = `${formatTime(now)} / ${formatTime(duration)}`;
    if (duration && video.buffered.length) {
      const end = video.buffered.end(video.buffered.length - 1);
      seek.style.setProperty('--buffered', `${clamp((end / duration) * 100, 0, 100)}%`);
    } else {
      seek.style.setProperty('--buffered', '0%');
    }
  }

  function preferredQualityHeight() {
    const raw = String(settings.quality ?? 'auto').trim().toLowerCase();
    if (!raw || raw === 'auto' || raw === 'default') return 0;
    const height = Number.parseInt(raw, 10);
    return Number.isFinite(height) && height > 0 ? height : 0;
  }

  function updateQualityLabel(levelIndex) {
    const autoOpt = quality.querySelector('option[value="-1"]');
    if (!autoOpt) return;
    const idx = Number.isFinite(Number(levelIndex)) ? Number(levelIndex)
      : (hls && Number.isFinite(hls.currentLevel) && hls.currentLevel >= 0 ? hls.currentLevel : -1);
    const level = idx >= 0 ? qualityLevels[idx] : null;
    const height = Number(level?.height) || 0;
    const autoText = height ? `Auto (${height}p)` : 'Auto';
    autoOpt.textContent = autoText;
    // Keep the selected visible label clear when a fixed quality is chosen.
    if (currentLevel >= 0) {
      const selected = qualityLevels[currentLevel];
      const selectedHeight = Number(selected?.height) || 0;
      const selectedLabel = selectedHeight ? `${selectedHeight}p` : (selected?.name || 'Selected');
      const opt = quality.querySelector(`option[value="${currentLevel}"]`);
      if (opt) opt.textContent = selectedLabel;
    }
  }

  // Applies the preferred height once the manifest is parsed. 'Auto' stays
  // hls.js's adaptive level (-1); a fixed height chooses the closest level.
  function applyQualityPreference() {
    if (!hls) return;
    const target = preferredQualityHeight();
    const levels = Array.isArray(qualityLevels) ? qualityLevels : [];
    let best = -1;
    let bestGap = Infinity;
    if (target) {
      levels.forEach((level, index) => {
        const height = Number(level?.height) || 0;
        if (!height) return;
        const gap = Math.abs(height - target);
        if (gap < bestGap) {
          bestGap = gap;
          best = index;
        }
      });
    }
    currentLevel = best;
    hls.currentLevel = best;
    quality.value = String(best);
    updateQualityLabel();
  }

  function showControls() {
    if (destroyed) return;
    root.classList.remove('is-controls-hidden');
    if (hideTimer) clearTimeout(hideTimer);
    const isFullscreen = Boolean(document.fullscreenElement);
    const hideDelay = isFullscreen ? 5000 : 2800;
    hideTimer = setTimeout(() => {
      if (destroyed || video.paused || video.ended) return;
      if (isFullscreen) {
        const active = document.activeElement;
        if ((controls.contains(active) || active === root) && typeof active.blur === 'function') {
          active.blur();
        }
      }
      const focused = document.activeElement;
      if (controls.contains(focused) || focused === root) return;
      closeDownloadMenu();
      root.classList.add('is-controls-hidden');
    }, hideDelay);
  }

  function emitNext() {
    root.dispatchEvent(new CustomEvent('av:player:next', { bubbles: true }));
  }

  function emitPrevious() {
    root.dispatchEvent(new CustomEvent('av:player:previous', { bubbles: true }));
  }

  function toggleSubtitles() {
    subtitlesEnabled = !subtitlesEnabled;
    subtitles?.setEnabled(subtitlesEnabled);
    announce(subtitlesEnabled ? 'Subtitles on' : 'Subtitles off');
  }

  function skipIntro() {
    if (!Number.isFinite(video.duration)) return;
    const before = video.currentTime || 0;
    const next = clamp(before + SKIP_INTRO_SECONDS, 0, video.duration);
    video.currentTime = next;
    updateTime();
    announce(`Skipped ${Math.round(next - before)} seconds`);
    telemetry('player.skip_intro', { from: before, to: next, episodeId: currentEpisode?.id || null });
  }

  let shortcutsReturnFocus = null;
  function openShortcuts() {
    if (!shortcutsPanel.hidden) return;
    shortcutsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    shortcutsPanel.hidden = false;
    root.classList.add('has-shortcuts');
    shortcutsClose.focus?.();
    announce('Keyboard shortcuts opened');
  }
  function closeShortcuts({ restoreFocus = true } = {}) {
    if (shortcutsPanel.hidden) return;
    shortcutsPanel.hidden = true;
    root.classList.remove('has-shortcuts');
    if (restoreFocus) {
      const target = shortcutsReturnFocus && shortcutsReturnFocus.isConnected ? shortcutsReturnFocus : root;
      target?.focus?.();
    }
    shortcutsReturnFocus = null;
  }
  function toggleShortcuts() {
    if (shortcutsPanel.hidden) openShortcuts();
    else closeShortcuts();
  }

  function changeSpeed(delta) {
    const index = SPEEDS.findIndex((value) => value >= video.playbackRate - 0.001);
    const next = clamp((index < 0 ? SPEEDS.indexOf(1) : index) + delta, 0, SPEEDS.length - 1);
    video.playbackRate = SPEEDS[next];
    speed.value = String(SPEEDS[next]);
    announce(`Speed ${SPEEDS[next]}×`);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else root.requestFullscreen?.().catch(() => announce('Fullscreen is unavailable'));
  }

  function progressPayload(force = false, extra = {}) {
    const seconds = Math.floor(video.currentTime || 0);
    const duration = Math.floor(video.duration || 0);
    const now = Date.now();
    if (!force && (!duration || seconds < 1 || now - lastProgressAt < PROGRESS_INTERVAL)) return;
    if (!force && seconds === 0) return;
    lastProgressAt = now;
    const title = media?.title || {};
    handlers.onProgress({
      mediaId: media?.id || opts.mediaId || null,
      episode: currentEpisode,
      episodeId: currentEpisode?.id || null,
      number: currentEpisode?.number ?? null,
      seconds,
      duration,
      provider: currentProvider,
      audio: currentAudio,
      episodeTitle: currentEpisode?.title || null,
      mediaTitle: title.romaji || title.english || title.native || null,
      coverImage: media?.coverImage?.large || media?.coverImage?.extraLarge || null,
      sourceUrl: source?.url || null,
      ...extra,
    });
  }

  function resetMedia() {
    clearWatchdog();
    if (hls) {
      try { hls.destroy(); } catch { /* noop */ }
      hls = null;
    }
    quality.replaceChildren(el('option', { value: '-1' }, 'Auto'));
    quality.hidden = true;
    qualityLevels = [];
    currentLevel = -1;
    video.removeAttribute('src');
    video.removeAttribute('data-source');
    try { video.load(); } catch { /* noop */ }
    source = null;
    ended.hidden = true;
    failed.hidden = true;
    loading.hidden = false;
    skipIntroBtn.hidden = true;
  }

  function startWatchdog(token) {
    clearWatchdog();
    watchdog = setTimeout(() => {
      if (!destroyed && token === loadToken && video.readyState < 2) {
        handleFailure(new Error('provider timed out'), { preserveTime: video.currentTime || 0 });
      }
    }, HLS_TIMEOUT);
  }

  async function attachSource(url, stream, token) {
    // The video element has crossorigin="anonymous" for HLS, so a direct
    // AniList poster would be fetched in CORS mode and blocked. Relay it.
    const posterUrl = media?.bannerImage || currentEpisode?.image || '';
    video.poster = posterUrl
      ? `/api/media?url=${encodeURIComponent(posterUrl)}`
      : '';
    video.setAttribute('data-source', url);
    source = stream;
    const isHls = /\.m3u8(\?|$)/i.test(url) || String(stream.type).toLowerCase() === 'hls' || String(stream.type).toLowerCase() === 'm3u8';
    if (isHls) {
      let Hls = null;
      try {
        Hls = await loadHls();
      } catch (error) {
        // A slow engine load can resolve after a newer episode; never write
        // its source into the video in that case.
        if (destroyed || token !== loadToken) return;
        if (!video.canPlayType('application/vnd.apple.mpegurl')) throw error;
      }
      if (destroyed || token !== loadToken) return;
      if (Hls && Hls.isSupported()) {
        hls = new Hls({
          enableWorker: false,
          manifestLoadingTimeOut: HLS_TIMEOUT,
          manifestLoadingMaxRetry: 1,
          levelLoadingTimeOut: HLS_TIMEOUT,
          fragLoadingTimeOut: HLS_TIMEOUT,
          maxBufferLength: 30,
          backBufferLength: 60,
        });
        hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          if (destroyed || token !== loadToken) return;
          const levels = Array.isArray(data?.levels) ? data.levels : [];
          qualityLevels = levels;
          quality.replaceChildren(el('option', { value: '-1' }, 'Auto'));
          levels.forEach((level, index) => {
            const label = level.height ? `${level.height}p` : (level.name || `Level ${index + 1}`);
            quality.append(el('option', { value: String(index) }, label));
          });
          quality.hidden = levels.length < 2;
          applyQualityPreference();
          updateQualityLabel();
        });
        hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
          if (destroyed || token !== loadToken) return;
          updateQualityLabel(data?.level);
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (destroyed || token !== loadToken || !data?.fatal) return;
          handleFailure(new Error(data?.details || 'stream error'), { preserveTime: video.currentTime || 0 });
        });
        hls.attachMedia(video);
        hls.loadSource(url);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        if (destroyed || token !== loadToken) return;
        video.src = url;
      } else {
        throw new Error('HLS is not supported in this browser');
      }
    } else {
      video.src = url;
      video.load();
    }
    startWatchdog(token);
  }

  function renderFailed(err, { reason = '' } = {}) {
    clearWatchdog();
    hideSwitchOverlay();
    if (hls) {
      try { hls.destroy(); } catch { /* noop */ }
      hls = null;
    }
    loading.hidden = true;
    ended.hidden = true;
    failed.hidden = false;
    const detail = err?.message || 'The stream could not be opened.';
    const reasonText = reason || failureReason(err);
    failed.querySelector('.watch-player__failed-detail').textContent = reasonText && reasonText !== detail
      ? `Source failed: ${reasonText}. ${detail}`
      : `Source failed: ${detail}`;
    const list = failed.querySelector('.watch-player__failed-sources');
    list.replaceChildren();
    const options = [currentEpisode, ...candidateList].filter((ep, index, arr) => (
      ep && arr.findIndex((other) => String(other.id) === String(ep.id)) === index
    ));
    if (!options.length) list.append(el('span', { class: 'muted', text: 'No alternative providers were found.' }));
    for (const ep of options) {
      list.append(el('button', {
        type: 'button',
        class: 'chip',
        'aria-label': `Try ${providerLabel(ep.provider || currentProvider)}, episode ${ep.number ?? ''}`,
        onclick: () => {
          tried.delete(String(ep.id));
          load(ep, { preserveTime: video.currentTime || 0, showOverlay: true });
        },
      }, `${providerLabel(ep.provider || currentProvider)} · ${ep.audio || currentAudio || 'sub'}`));
    }
    announce(`No playable source. ${reasonText}. ${detail}`);
    telemetry('player.source_exhausted', { episodeId: currentEpisode?.id || null, reason: reasonText, message: detail });
    handlers.onError(err instanceof Error ? err : new Error(String(err)));
  }

  function undoAction(fn) {
    const action = () => fn();
    action.label = 'Undo';
    action.onClick = action;
    return action;
  }

  function failureReason(err) {
    const msg = String(err?.message || err || 'unknown error');
    if (/timeout|timed out/i.test(msg)) return 'timeout';
    if (/404|not found/i.test(msg)) return '404';
    if (/403|forbidden/i.test(msg)) return '403';
    if (/network|fetch/i.test(msg)) return 'network error';
    return msg.slice(0, 80);
  }

  function handleFailure(err, { preserveTime = 0 } = {}) {
    if (destroyed) return;
    clearWatchdog();
    const at = Math.floor(preserveTime || video.currentTime || 0);
    const previous = currentEpisode;
    const reason = failureReason(err);
    tried.add(String(previous?.id));
    telemetry('player.source_failure', {
      episodeId: previous?.id || null,
      provider: currentProvider,
      reason,
      message: String(err?.message || err || ''),
    });

    const allowProxy = settings.allowProxyDecoded === true;
    const next = candidateList.find((ep) => (
      ep && ep.id && String(ep.id) !== String(previous?.id) &&
      !tried.has(String(ep.id)) &&
      (allowProxy || !candidateNeedsProxy(ep))
    ));

    if (settings.autoFailover === false || !next) {
      renderFailed(err, { reason });
      return;
    }

    const failoverMsg = `Source failed: ${reason}; trying ${providerLabel(next.provider)}…`;
    announce(failoverMsg);
    // Overlay first: resetMedia clears the last frame, and the frosted layer
    // must already be covering it when that happens.
    showSwitchOverlay(failoverMsg);
    toast(`Switched to ${providerLabel(next.provider)} · ${formatTime(at)}`, {
      type: 'info',
      duration: 4000,
      action: undoAction(() => {
        tried.delete(String(previous?.id));
        load(previous, { preserveTime: at, showOverlay: true });
      }),
    });
    markSwitchToast();
    telemetry('player.failover', { from: currentProvider, to: next.provider, reason, episodeId: next?.id || null });
    load(next, { preserveTime: at });
  }

  async function load(episode, { preserveTime = 0, showOverlay = false } = {}) {
    if (destroyed) return;
    const token = ++loadToken;
    sourceToken = token;
    const previousId = String(currentEpisode?.id ?? '');
    if (episode) currentEpisode = episode;
    currentProvider = currentEpisode?.provider || currentProvider || opts.provider;
    currentAudio = currentEpisode?.audio || currentAudio || opts.audio;
    const nextId = String(currentEpisode?.id ?? '');
    if (previousId && nextId && nextId !== previousId) {
      try {
        handlers.onSourceChange({
          episode: currentEpisode,
          provider: currentProvider,
          audio: currentAudio,
        });
      } catch { /* A broken consumer must not stop playback. */ }
    }
    if (showOverlay) showSwitchOverlay(`Switching to ${providerLabel(currentProvider)}…`);
    resetMedia();
    loading.querySelector('.watch-player__loading-text').textContent = `Loading ${providerLabel(currentProvider)}…`;
    announce(`Loading ${providerLabel(currentProvider)}, episode ${currentEpisode?.number ?? ''}`);
    try {
      const allowProxy = settings.allowProxyDecoded === true;
      const data = await getWatch(currentEpisode);
      if (destroyed || token !== loadToken) return;
      watchDownloads = Array.isArray(data?.downloads) ? data.downloads : [];
      const streams = Array.isArray(data?.streams) ? data.streams : [];
      if (!streams.length && data?.stream?.url) streams.push(data.stream);
      if (!streams.length && data?.stream_url) streams.push({ ...data, url: data.stream_url, type: 'hls' });
      const blocked = (stream) => streamNeedsProxy(stream) || Boolean(stream?.playlistKey);
      const playable = streams.filter((stream) => stream?.url && (allowProxy || !blocked(stream)));
      if (!playable.length) throw new Error(streams.length ? 'Stream needs proxy decoding (disabled in settings)' : 'No streams returned by provider');
      source = pickStream({ streams: playable });
      if (!source) throw new Error('No usable stream returned by provider');
      subtitles?.setTracks(source.subtitles || []);
      await attachSource(proxied(source.url), source, token);
      if (destroyed || token !== loadToken) return;
      loading.hidden = true;
      if (preserveTime > 0) video.currentTime = preserveTime;
      // Autoplay only kicks in when enabled; the catch stays so a blocked
      // play() (no user gesture) leaves the video paused at the controls.
      if (settings.autoplay !== false) video.play().catch(() => {});
      else playLabel();
      updateTime();
    } catch (error) {
      if (destroyed || token !== loadToken) return;
      handleFailure(error, { preserveTime: preserveTime || video.currentTime || 0 });
    }
  }

  listen(seek, 'input', () => {
    seeking = true;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const at = (Number(seek.value) / 1000) * duration;
    timeLabel.textContent = `${formatTime(at)} / ${formatTime(duration)}`;
    seek.setAttribute('aria-valuetext', `${formatTime(at)} of ${formatTime(duration)}`);
  });
  listen(seek, 'change', () => {
    seeking = false;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    video.currentTime = (Number(seek.value) / 1000) * duration;
    updateTime();
  });
  listen(volume, 'input', () => setVolume(Number(volume.value) / 100, { unmute: true }));
  listen(speed, 'change', () => { video.playbackRate = Number(speed.value) || 1; });
  listen(quality, 'change', () => {
    const next = Number(quality.value);
    currentLevel = Number.isFinite(next) && next >= 0 ? next : -1;
    if (hls) hls.currentLevel = currentLevel;
    const level = currentLevel >= 0 ? qualityLevels[currentLevel] : null;
    const height = Number(level?.height) || 0;
    // Persist the height (not the index), so the preference survives a
    // provider switch that exposes a different level ladder.
    store.setSetting?.('quality', height ? String(height) : 'auto');
    updateQualityLabel();
    announce(currentLevel < 0 ? 'Quality auto' : `Quality ${height ? `${height}p` : level?.name || 'selected'}`);
    telemetry('player.quality', { quality: height ? `${height}p` : 'auto', episodeId: currentEpisode?.id || null });
  });
  listen(ended, 'click', (event) => {
    const action = event.target?.dataset?.action;
    if (action === 'next') emitNext();
    if (action === 'replay') {
      ended.hidden = true;
      // Hosts may be running an Up Next countdown; replay is an explicit stop.
      root.dispatchEvent(new CustomEvent('av:player:replay', { bubbles: true }));
      video.currentTime = 0;
      video.play().catch(() => {});
    }
  });
  listen(failed, 'click', (event) => {
    if (event.target?.dataset?.action === 'retry') {
      tried.delete(String(currentEpisode?.id));
      load(currentEpisode, { preserveTime: video.currentTime || 0, showOverlay: true });
    }
  });

  listen(video, 'play', () => { playLabel(); syncSkipIntro(); showControls(); });
  listen(video, 'pause', () => { playLabel(); syncSkipIntro(); showControls(); progressPayload(true); });
  listen(video, 'timeupdate', () => { updateTime(); progressPayload(); });
  listen(video, 'durationchange', updateTime);
  listen(video, 'progress', updateTime);
  listen(video, 'volumechange', paintVolume);
  listen(video, 'loadedmetadata', () => { clearWatchdog(); updateTime(); });
  // Hide only once a frame is actually decodable, so the overlay never gives
  // way to a blank video surface.
  listen(video, 'loadeddata', hideSwitchOverlay);
  listen(video, 'playing', () => { clearWatchdog(); showControls(); hideSwitchOverlay(); });
  listen(video, 'ended', () => {
    progressPayload(true, { ended: true });
    syncSkipIntro();
    const nextTitle = settings.nextTitle;
    ended.querySelector('.watch-player__ended-sub').textContent = nextTitle ? `Up next: ${nextTitle}` : 'Up next';
    ended.hidden = false;
    showControls();
    handlers.onEnded({ episode: currentEpisode, provider: currentProvider, audio: currentAudio });
  });
  listen(video, 'error', () => {
    if (destroyed || sourceToken !== loadToken || !video.getAttribute('data-source')) return;
    handleFailure(new Error(video.error?.message || 'video playback failed'), { preserveTime: video.currentTime || 0 });
  });
  listen(video, 'enterpictureinpicture', () => pipBtn.setAttribute('aria-label', 'Leave picture in picture'));
  listen(video, 'leavepictureinpicture', () => pipBtn.setAttribute('aria-label', 'Picture in picture'));

  listen(root, 'click', (event) => {
    const action = event.target?.closest?.('[data-action]')?.dataset?.action;
    showControls();
    if (action === 'download') {
      toggleDownloadMenu();
      return;
    }
    if (action === 'download-episode') {
      closeDownloadMenu();
      downloadCurrentEpisode();
      return;
    }
    if (action === 'download-season') {
      closeDownloadMenu();
      root.dispatchEvent(new CustomEvent('av:player:download-season', {
        bubbles: true,
        detail: {
          episode: currentEpisode,
          media,
          provider: currentProvider,
          audio: currentAudio,
        },
      }));
      return;
    }
    if (action === 'downloads-panel') {
      closeDownloadMenu();
      toggleDownloads();
      return;
    }
    if (action === 'more') {
      toggleMoreMenu();
      return;
    }
    if (action === 'close-shortcuts') {
      closeShortcuts();
      return;
    }
    if (action === 'skip-intro') {
      skipIntro();
      return;
    }
    if (action && action !== 'download' && action !== 'more') closeDownloadMenu();
    if (isMobileControls() && action && action !== 'more' && !moreWrap.contains(event.target)) closeMoreMenu();
    if (!shortcutsPanel.hidden && !event.target?.closest?.('.watch-shortcuts__head, .watch-shortcuts__body')) {
      closeShortcuts({ restoreFocus: false });
    }
    if (action === 'play') togglePlay();
    else if (action === 'back') seekBy(-10);
    else if (action === 'forward') seekBy(10);
    else if (action === 'mute') {
      video.muted = !video.muted;
      paintVolume();
    } else if (action === 'fullscreen') toggleFullscreen();
    else if (action === 'pip') {
      if (document.pictureInPictureElement) document.exitPictureInPicture?.().catch(() => {});
      else video.requestPictureInPicture?.().catch(() => announce('Picture in picture is unavailable'));
    }
  });
  listen(document, 'pointerdown', (event) => {
    if (!downloadMenu.hidden && !downloadWrap.contains(event.target)) closeDownloadMenu();
    if (isMobileControls() && !morePanel.hidden && !moreWrap.contains(event.target)) closeMoreMenu();
  });
  if (mobileControlsMq) {
    const onMq = () => syncMoreMenuMode();
    mobileControlsMq.addEventListener?.('change', onMq);
    cleanups.push(() => mobileControlsMq.removeEventListener?.('change', onMq));
  }
  listen(root, 'pointermove', showControls);
  listen(root, 'pointerdown', showControls);
  listen(root, 'focusin', showControls);
  listen(root, 'dblclick', (event) => {
    if (event.target === video || event.target === frame) toggleFullscreen();
  });
  listen(root, 'av:player:subtitles', (event) => {
    const action = event.detail?.action || 'toggle';
    if (action === 'toggle') toggleSubtitles();
    if (action === 'on') { subtitlesEnabled = true; subtitles?.setEnabled(true); }
    if (action === 'off') { subtitlesEnabled = false; subtitles?.setEnabled(false); }
  });

  listen(document, 'fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    setIcon(fullBtn, active ? 'fullscreenExit' : 'fullscreen');
    fullBtn.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
    showControls();
  });
  listen(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') progressPayload(true);
  });

  listen(root, 'keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') {
      if (!shortcutsPanel.hidden) {
        event.preventDefault();
        closeShortcuts();
        return;
      }
      if (!downloadMenu.hidden) {
        event.preventDefault();
        closeDownloadMenu();
        downloadBtn.focus?.();
        return;
      }
      if (isMobileControls() && !morePanel.hidden) {
        event.preventDefault();
        closeMoreMenu({ restoreFocus: true });
        return;
      }
    }
    if (!shortcutsPanel.hidden && event.key === 'Tab') {
      const focusable = [...shortcutsPanel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((node) => !node.disabled && node.offsetParent !== null);
      if (focusable.length) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus();
        }
      } else {
        event.preventDefault();
      }
      return;
    }
    const target = event.target;
    if (target?.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target?.tagName || '')) return;
    const key = event.key;
    const lower = key.toLowerCase();
    const isQuestion = key === '?' || (event.shiftKey && key === '/');
    let handled = true;
    if (isQuestion) toggleShortcuts();
    else if (!shortcutsPanel.hidden) handled = false;
    else if (key === ' ' || lower === 'k') togglePlay();
    else if (lower === 'j') seekBy(-10);
    else if (lower === 'l') seekBy(10);
    else if (key === 'ArrowLeft') seekBy(-5);
    else if (key === 'ArrowRight') seekBy(5);
    else if (key === 'ArrowUp') setVolume(video.volume + 0.05, { unmute: true });
    else if (key === 'ArrowDown') setVolume(video.volume - 0.05, { unmute: true });
    else if (lower === 'm') {
      video.muted = !video.muted;
      paintVolume();
    } else if (lower === 'f') toggleFullscreen();
    else if (lower === 'c') toggleSubtitles();
    else if (lower === 'i') skipIntro();
    else if (key === '[') changeSpeed(-1);
    else if (key === ']') changeSpeed(1);
    else if (event.shiftKey && lower === 'n') emitNext();
    else if (event.shiftKey && lower === 'p') emitPrevious();
    else handled = false;
    if (handled) {
      event.preventDefault();
      showControls();
    }
  });

  subtitles = mountSubtitles({
    video,
    container: subSlot,
    canvasContainer: frame,
    tracks: [],
    settings,
  });
  const rememberedPrefs = readMediaPrefs();
  if (rememberedPrefs?.subtitleLanguage && typeof subtitles?.setLanguage === 'function') {
    subtitles.setLanguage(String(rememberedPrefs.subtitleLanguage));
  }
  listen(subSlot, 'change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (!target.classList.contains('watch-subs__select')) return;
    const opt = target.selectedOptions?.[0];
    const lang = opt?.dataset?.language || (target.value ? '' : 'off');
    if (lang) writeMediaPref({ subtitleLanguage: String(lang).toLowerCase() });
  });
  setVolume(clamp(settings.volume == null ? 1 : Number(settings.volume), 0, 1));
  playLabel();
  syncSkipIntro();
  syncMoreMenuMode();
  showControls();
  if (currentEpisode) load(currentEpisode);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      loadToken += 1;
      clearWatchdog();
      if (hideTimer) clearTimeout(hideTimer);
      hideSwitchOverlay();
      for (const off of cleanups) off();
      cleanups.length = 0;
      try { hls?.destroy(); } catch { /* noop */ }
      hls = null;
      subtitles?.destroy();
      subtitles = null;
      video.pause();
      video.removeAttribute('src');
      try { video.load(); } catch { /* noop */ }
      root.remove();
      container.replaceChildren();
    },
    switchEpisode(episode) {
      if (destroyed || !episode) return;
      if (typeof episode === 'string') {
        const found = [currentEpisode, ...candidateList].find((ep) => String(ep?.id) === episode);
        if (!found) return;
        episode = found;
      }
      tried.delete(String(episode.id));
      load(episode, { preserveTime: 0, showOverlay: true });
    },
    setCandidates(next) {
      if (destroyed || !Array.isArray(next)) return;
      candidateList.splice(0, candidateList.length, ...next.filter((ep) => ep && ep.id != null));
    },
    setSubtitleTracks(tracks) {
      if (destroyed) return;
      subtitles?.setTracks(tracks);
      const pref = readMediaPrefs();
      if (pref?.subtitleLanguage && subtitles?.setLanguage) subtitles.setLanguage(String(pref.subtitleLanguage));
    },
    setSubtitleLanguage(code) {
      if (destroyed) return;
      subtitles?.setLanguage(code);
    },
    // A mini-player handoff reparents the existing tree; these helpers let the
    // host drive playback without reaching into the video element itself.
    getVideo() {
      return destroyed ? null : video;
    },
    getRoot() {
      return destroyed ? null : root;
    },
    play() {
      if (destroyed) return Promise.resolve();
      return video.play().catch(() => {});
    },
    pause() {
      if (!destroyed) video.pause();
    },
    setCallbacks(next = {}) {
      if (destroyed || !next || typeof next !== 'object') return;
      for (const name of ['onProgress', 'onEnded', 'onError', 'onSourceChange']) {
        if (typeof next[name] === 'function') handlers[name] = next[name];
      }
    },
    setSettings(next = {}) {
      if (destroyed || !next || typeof next !== 'object') return;
      for (const [key, value] of Object.entries(next)) settings[key] = value;
      // Quality can be re-applied to the live HLS ladder immediately.
      // Autoplay only governs the next source load, so it needs no live action.
      if ('quality' in next) applyQualityPreference();
    },
    getState() {
      return {
        episodeId: currentEpisode?.id || null,
        number: currentEpisode?.number ?? null,
        provider: currentProvider,
        audio: currentAudio,
        currentTime: video.currentTime || 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        paused: video.paused,
        ended: video.ended,
        muted: video.muted,
        volume: video.volume,
        playbackRate: video.playbackRate,
        quality: currentLevel,
        subtitle: subtitlesEnabled,
        sourceUrl: source?.url || null,
        fullscreen: Boolean(document.fullscreenElement),
        pictureInPicture: Boolean(document.pictureInPictureElement),
      };
    },
  };
}

export default mountPlayer;
