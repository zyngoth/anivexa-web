// ASS subtitle overlay. libass-wasm / SubtitlesOctopus is loaded only when a
// subtitle track is actually selected. We never use native VTT tracks.
//
// The engine, worker and wasm are vendored same-origin under /vendor/libass/:
// a cross-origin worker URL throws a SecurityError in the browser. The worker
// resolves `subtitles-octopus-worker.wasm` relative to its own script URL, so
// keeping both files in that directory is required.
import { toast } from './toast.js';

const ASS_BASE = '/vendor/libass/';
const ENGINE_URL = `${ASS_BASE}subtitles-octopus.js`;
const WORKER_URL = `${ASS_BASE}subtitles-octopus-worker.js`;
const LEGACY_WORKER_URL = `${ASS_BASE}subtitles-octopus-worker-legacy.js`;
const LOAD_TIMEOUT = 15000;

let enginePromise = null;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class' || key === 'className') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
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

function loadEngine() {
  if (enginePromise) return enginePromise;
  enginePromise = new Promise((resolve, reject) => {
    if (window.SubtitlesOctopus) {
      resolve(window.SubtitlesOctopus);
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
      finish(reject, new Error('Subtitle engine timed out'));
    }, LOAD_TIMEOUT);
    script.src = ENGINE_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.SubtitlesOctopus !== 'function') {
        script.remove();
        finish(reject, new Error('Subtitle engine did not initialise'));
        return;
      }
      finish(resolve, window.SubtitlesOctopus);
    };
    script.onerror = () => {
      script.remove();
      finish(reject, new Error('Subtitle engine could not be downloaded'));
    };
    document.head.append(script);
  }).catch((error) => {
    enginePromise = null; // allow a later retry
    throw error;
  });
  return enginePromise;
}

function proxied(url) {
  if (typeof url !== 'string' || !url) return '';
  if (/^(https?:)?\/\//i.test(url)) return `/api/media?url=${encodeURIComponent(url)}`;
  return url;
}

function isAss(track) {
  const format = String(track?.format || '').toLowerCase();
  const url = String(track?.url || '').toLowerCase();
  return format === 'ass' || format === 'ssa' || url.endsWith('.ass') || url.endsWith('.ssa');
}

function cleanTracks(input) {
  const seen = new Set();
  return (Array.isArray(input) ? input : [])
    .filter((track) => track && track.url && isAss(track))
    .filter((track) => {
      if (seen.has(String(track.url))) return false;
      seen.add(String(track.url));
      return true;
    })
    .map((track) => ({
      url: String(track.url),
      label: String(track.label || track.srclang || 'Subtitles'),
      srclang: String(track.srclang || ''),
      default: Boolean(track.default),
    }));
}

/**
 * mountSubtitles({ video, container, tracks, settings })
 *   -> { destroy(), setTracks(tracks), setEnabled(bool), setLanguage(code) }
 */
export function mountSubtitles({ video, container, canvasContainer, tracks = [], settings = {} } = {}) {
  let destroyed = false;
  let generation = 0;
  let all = cleanTracks(tracks);
  let failed = new Map();
  let renderer = null;
  let rendererUrl = null;
  const cleanups = [];
  let enabled = true;
  let userTouched = false;
  let preferred = String(settings?.subtitleLanguage || settings?.language || 'en').toLowerCase();
  let selectedUrl = null;

  const root = el('div', { class: 'watch-subs', role: 'group', 'aria-label': 'Subtitles' });
  const select = el('select', { class: 'select watch-subs__select', 'aria-label': 'Subtitles' });
  const filter = el('input', {
    class: 'input watch-subs__filter',
    type: 'search',
    placeholder: 'Filter',
    'aria-label': 'Filter subtitle tracks',
    hidden: true,
  });
  const status = el('span', { class: 'watch-subs__status muted', role: 'status', 'aria-live': 'polite' });
  const pill = el('button', {
    type: 'button',
    class: 'watch-subs__pill',
    hidden: true,
    title: 'Subtitles unavailable (ASS). Show details',
    'aria-label': 'Subtitles unavailable (ASS). Show details',
    onclick: () => toast('Subtitles unavailable (ASS). The video is still playing.', { type: 'warn' }),
  }, 'Subs unavailable');

  root.append(filter, select, status, pill);
  container?.append(root);

  const listen = (target, type, handler) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };
  listen(select, 'change', () => {
    userTouched = true;
    choose(select.value || null);
  });
  function applyFilter() {
    const needle = filter.value.trim().toLowerCase();
    for (const option of select.options) {
      if (!option.value) continue;
      const track = all.find((item) => item.url === option.value);
      option.hidden = needle ? !`${track?.label || ''} ${track?.srclang || ''}`.toLowerCase().includes(needle) : false;
    }
  }
  listen(filter, 'input', applyFilter);

  function sorted() {
    const langRank = (track) => {
      const lang = String(track.srclang || '').toLowerCase();
      if (preferred && (lang === preferred || lang.startsWith(`${preferred}-`))) return 0;
      if (lang === 'en' || lang.startsWith('en-')) return 1;
      return 2;
    };
    return [...all].sort((a, b) => (
      langRank(a) - langRank(b) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    ));
  }

  function bestTrack() {
    return sorted().find((track) => !failed.has(track.url)) || null;
  }

  function rebuildOptions() {
    const keep = select.value;
    select.replaceChildren(el('option', { value: '' }, 'Off'));
    for (const track of sorted()) {
      const unavailable = failed.has(track.url);
      const parts = [track.label];
      if (track.srclang && track.srclang.toLowerCase() !== track.label.toLowerCase()) parts.push(`(${track.srclang})`);
      if (unavailable) parts.push('— unavailable');
      select.append(el('option', {
        value: track.url,
        disabled: unavailable,
        'data-language': track.srclang,
      }, parts.join(' ')));
    }
    if (keep && all.some((track) => track.url === keep) && !failed.has(keep)) select.value = keep;
    else select.value = selectedUrl && !failed.has(selectedUrl) ? selectedUrl : '';
    filter.hidden = all.length <= 6;
    if (filter.hidden) filter.value = '';
    pill.hidden = failed.size === 0;
    status.textContent = failed.size ? `${failed.size} subtitle track${failed.size === 1 ? '' : 's'} unavailable` : '';
    applyFilter();
  }

  async function fetchTrackText(track) {
    const url = proxied(track.url);
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`Subtitle download failed (${response.status})`);
    const text = await response.text();
    // A valid ASS/SSA file always contains a script-info or events section.
    if (!/\[script info\]|\[events\]/i.test(text.slice(0, 8192))) {
      const error = new Error('failed to parse');
      error.parseError = true;
      throw error;
    }
    return text;
  }

  function failTrack(track, error) {
    const message = String(error?.message || error || 'Subtitles unavailable (ASS)');
    failed.set(track.url, message);
    if (rendererUrl === track.url && renderer) {
      try { renderer.freeTrack?.(); } catch { /* renderer already disposed */ }
    }
    selectedUrl = null;
    if (select) select.value = '';
    const parse = /failed to parse|parse error|invalid script/i.test(message);
    toast(parse ? 'failed to parse — subtitle skipped' : 'Subtitles unavailable (ASS)', { type: 'error' });
    rebuildOptions();
  }

  async function choose(url, token = ++generation) {
    if (destroyed) return;
    if (!url) {
      selectedUrl = null;
      try { renderer?.freeTrack?.(); } catch { /* noop */ }
      rebuildOptions();
      return;
    }
    const track = all.find((item) => item.url === url);
    if (!track || failed.has(track.url)) return;
    status.textContent = 'Loading subtitles…';
    try {
      const text = await fetchTrackText(track);
      if (destroyed || token !== generation) return;
      const Engine = await loadEngine();
      if (destroyed || token !== generation) return;
      if (!renderer) {
        // Let the engine create and own its canvas + wrapper so its resize
        // bookkeeping stays valid; dispose() removes them.
        renderer = new Engine({
          video,
          subContent: text,
          workerUrl: WORKER_URL,
          legacyWorkerUrl: LEGACY_WORKER_URL,
          renderMode: 'wasm-blend',
          targetFps: 24,
          onError: (error) => {
            if (destroyed || !selectedUrl) return;
            const active = all.find((item) => item.url === selectedUrl);
            if (active) failTrack(active, error || new Error('Subtitle engine error'));
          },
        });
        rendererUrl = track.url;
      } else if (rendererUrl !== track.url) {
        renderer.setTrack?.(text);
        rendererUrl = track.url;
      }
      selectedUrl = track.url;
      status.textContent = '';
      rebuildOptions();
    } catch (error) {
      if (destroyed || token !== generation) return;
      failTrack(track, error);
    }
  }

  function rebuild(tracks) {
    all = cleanTracks(tracks);
    const keep = selectedUrl;
    selectedUrl = all.some((track) => track.url === keep) && !failed.has(keep) ? keep : null;
    if (!selectedUrl && renderer) {
      try { renderer.freeTrack?.(); } catch { /* noop */ }
      rendererUrl = null;
    }
    rebuildOptions();
    if (!enabled || userTouched) {
      if (enabled && selectedUrl) choose(selectedUrl);
      return;
    }
    const lang = (track) => String(track.srclang || '').toLowerCase();
    const auto = all.find((track) => track.default && !failed.has(track.url)) ||
      sorted().find((track) => preferred && lang(track).startsWith(preferred) && !failed.has(track.url)) ||
      sorted().find((track) => lang(track) === 'en' && !failed.has(track.url));
    if (auto) choose(auto.url);
  }

  rebuildOptions();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      for (const off of cleanups) off();
      cleanups.length = 0;
      try { renderer?.dispose?.(); } catch { /* best effort */ }
      renderer = null;
      canvasContainer?.querySelector('.libassjs-canvas-parent')?.remove();
      root.remove();
      container?.replaceChildren();
    },
    setTracks(tracks) {
      if (!destroyed) rebuild(tracks);
    },
    setEnabled(value) {
      if (destroyed) return;
      userTouched = true;
      enabled = Boolean(value);
      if (!enabled) {
        generation += 1;
        selectedUrl = null;
        try { renderer?.freeTrack?.(); } catch { /* noop */ }
        rebuildOptions();
        return;
      }
      const target = all.find((track) => track.url === selectedUrl && !failed.has(track.url)) || bestTrack();
      if (target) choose(target.url);
      else rebuildOptions();
    },
    setLanguage(code) {
      if (destroyed) return;
      userTouched = true;
      preferred = String(code || 'en').toLowerCase();
      const target = bestTrack();
      if (enabled && target) choose(target.url);
      else rebuildOptions();
    },
  };
}

export default mountSubtitles;
