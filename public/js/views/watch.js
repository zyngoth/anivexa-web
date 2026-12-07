// Watch view: opaque episode ids, cross-provider candidates, progress and rail.
import { getMedia, getEpisodes, getWatch } from '../api.js';
import { PROVIDER_LABELS } from '../config.js';
import {
  getSettings, getProgress, getEpisodeProgressMap, saveProgress, saveEpisodeProgress, subscribe,
} from '../store.js';
import * as storeMod from '../store.js';
import { getRoute, navigate } from '../router.js';
import { isNumericId } from '../utils.js';
import { toast } from '../components/toast.js';
import { mountPlayer } from '../components/player.js';
import { mountEpisodeRail } from '../components/episodeRail.js';
import { getMiniPlayer } from '../components/miniPlayer.js';
import { startDownload, updateDownload, finishDownload, failDownload } from '../components/downloads.js';

const COMPLETE_RATIO = 0.9;
const UP_NEXT_SECONDS = 10;
const TELEMETRY_MAX = 200;

function debugTelemetryEnabled() {
  try { return getSettings()?.debugTelemetry === true; } catch { return false; }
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

function label(name) {
  return PROVIDER_LABELS?.[name] || String(name || 'Unknown source').replace(/(^|[-_])\w/g, (part) => part.replace(/[-_]/, '').toUpperCase());
}

// Upstream descriptions arrive as HTML. Parse them inertly and use only text.
function plainText(value) {
  if (typeof value !== 'string' || !value) return '';
  const parsed = new DOMParser().parseFromString(value.replace(/<br\s*\/?>/gi, '\n'), 'text/html');
  return (parsed.body.textContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function artUrl(value) {
  if (typeof value !== 'string' || !value) return '';
  return /^(https?:)?\/\//i.test(value) ? `/api/media?url=${encodeURIComponent(value)}` : value;
}

function pretty(value) {
  return String(value || '').replace(/_/g, ' ').trim();
}

// Router query values are already decoded by URLSearchParams. Decoding them
// again corrupts opaque episode ids that contain percent-encoded characters.
function numberFromId(value) {
  const match = String(value || '').match(/(?:^|[-_/])(\d+(?:\.\d+)?)\s*$/);
  return match ? Number(match[1]) : NaN;
}

function providerFromId(value) {
  const match = String(value || '').match(/^watch\/([^/]+)\//);
  return match ? match[1] : null;
}

function flattenEpisodes(raw) {
  const result = [];
  const providers = raw && !Array.isArray(raw) && raw.episodes ? { unknown: raw } : (raw || {});
  for (const [name, data] of Object.entries(providers)) {
    if (!data || typeof data !== 'object' || data.error) continue;
    const groups = data.episodes || {};
    const add = (ep, fallbackAudio) => {
      if (!ep || ep.id == null) return;
      result.push({
        ...ep,
        provider: ep.provider || name,
        audio: ep.audio || fallbackAudio,
        providerLabel: label(ep.provider || name),
      });
    };
    if (Array.isArray(groups)) groups.forEach((ep) => add(ep, 'sub'));
    else for (const audio of ['sub', 'dub']) (groups[audio] || []).forEach((ep) => add(ep, audio));
  }
  return result;
}

function urlFor(episode, animeId) {
  const query = new URLSearchParams();
  query.set('ep', String(episode.id));
  if (episode.provider) query.set('provider', String(episode.provider));
  if (episode.audio) query.set('audio', String(episode.audio));
  return `/watch/${animeId}?${query.toString()}`;
}

function recordForEpisode(map, episode) {
  if (!map || !episode) return null;
  return map[String(episode.id)] || map[String(episode.number)] || map[`ep:${episode.number}`] || null;
}

function isCompleteRecord(record) {
  if (!record) return false;
  if (record.completedAt) return true;
  const duration = Number(record.duration) || 0;
  return duration > 0 && Number(record.seconds) >= duration * COMPLETE_RATIO;
}

function recordIsWatched(record) {
  if (!record) return false;
  return isCompleteRecord(record) || (Number(record.seconds) || 0) > 0;
}

/**
 * renderWatch(container, { id, epId, provider, audio }) -> { destroy() }
 */
export function renderWatch(container, params = {}) {
  const animeId = params.id;
  const requestedId = params.epId;
  const requestedProvider = params.provider || providerFromId(requestedId);
  const requestedAudio = params.audio === 'dub' ? 'dub' : (params.audio || null);
  const numericId = isNumericId(animeId);

  let destroyed = false;
  let player = null;
  let rail = null;
  let unsubscribe = null;
  let initToken = 0;
  let media = null;
  let allEpisodes = [];
  let current = null;
  let sequence = [];
  let candidates = [];
  let sourceAnimToken = 0;
  let theater = false;
  let audioSegment = null;
  let audioThumb = null;
  let handedOff = false;
  let upNext = null;
  const episodeWriteCache = new Map();
  const watched = new Set();
  const cleanups = [];

  const readMediaPrefs = () => {
    try {
      if (typeof storeMod.getMediaPrefs === 'function') return storeMod.getMediaPrefs(animeId) || null;
      const progress = getProgress(animeId);
      return progress && progress.prefs && typeof progress.prefs === 'object' ? progress.prefs : null;
    } catch { return null; }
  };
  const writeMediaPref = (patch) => {
    if (!patch || typeof patch !== 'object') return;
    try {
      if (typeof storeMod.setMediaPref === 'function') {
        storeMod.setMediaPref(animeId, patch);
        return;
      }
      const progress = getProgress(animeId);
      if (progress && progress.prefs && typeof progress.prefs === 'object') {
        saveProgress(animeId, { ...progress, prefs: { ...progress.prefs, ...patch } });
      }
    } catch { /* noop */ }
  };

  const root = el('div', { class: 'watch-page page' });
  const backdropArt = el('img', {
    class: 'watch-backdrop__art', alt: '', decoding: 'async', 'data-motion-loop': true,
  });
  const backdrop = el('div', { class: 'watch-backdrop', 'aria-hidden': 'true', hidden: true }, backdropArt);

  const backLink = el('a', {
    class: 'btn btn--ghost watch-head__back',
    href: numericId ? `/anime/${animeId}` : '/',
    'data-link': '',
    'aria-label': numericId ? 'Back to title details' : 'Back to Discover',
  },
    el('span', { class: 'watch-head__back-icon', 'aria-hidden': 'true', text: '←' }),
    el('span', { class: 'watch-head__back-label', text: 'Back' }),
  );
  const headTitle = el('h1', { class: 'watch-head__title', text: 'Loading episode…' });
  const headMeta = el('div', { class: 'watch-head__meta muted', text: 'Fetching providers' });
  const theaterBtn = el('button', {
    type: 'button',
    class: 'btn btn--ghost watch-head__theater',
    'aria-label': 'Enter theater mode',
    'aria-pressed': 'false',
    title: 'Theater mode (T)',
    onclick: () => setTheater(!theater),
  },
    el('span', { class: 'watch-head__theater-icon', 'aria-hidden': 'true', text: '▭' }),
    el('span', { class: 'watch-head__theater-label', text: 'Theater' }),
  );
  const keyHelp = el('details', { class: 'watch-help' },
    el('summary', {
      class: 'watch-help__summary',
      'aria-label': 'Keyboard shortcuts',
      title: 'Keyboard shortcuts',
    }, '?'),
    el('div', { class: 'watch-help__panel' },
      el('strong', { text: 'Keyboard shortcuts' }),
      el('p', { class: 'watch-keyhelp muted' },
        'Space/K play · J/L ±10s · ←/→ seek · ↑/↓ volume · M mute · F fullscreen · C subtitles · Shift+N/P episode · [/] speed · T theater',
      ),
    ),
  );
  const head = el('header', { class: 'watch-head' },
    backLink,
    el('div', { class: 'watch-head__info' },
      el('span', { class: 'watch-eyebrow', text: 'Now watching' }), headTitle, headMeta,
    ),
    theaterBtn,
    keyHelp,
  );

  const playerSlot = el('div', { class: 'watch-player-slot' });
  const sourceBar = el('div', { class: 'watch-sourcebar', hidden: true });
  const failoverDot = el('span', {
    class: 'watch-source__failover-dot', 'aria-hidden': 'true', 'data-motion-loop': true,
  });
  const main = el('div', {
    class: 'watch-main', role: 'region', 'aria-label': 'Player and sources',
  }, playerSlot, sourceBar);

  const railSlot = el('div', { class: 'watch-rail-slot' });
  const railPane = el('aside', { class: 'watch-rail-pane', 'aria-label': 'Episodes' }, railSlot);

  const infoPoster = el('img', {
    class: 'watch-info__poster', alt: '', loading: 'lazy', decoding: 'async', hidden: true,
  });
  const infoArt = el('div', { class: 'watch-info__art' }, infoPoster);
  const infoTitle = el('h2', { class: 'watch-info__title', text: 'Anime details' });
  const infoBadges = el('div', { class: 'watch-info__badges', 'aria-label': 'Details' });
  const infoSynopsis = el('p', { class: 'watch-info__synopsis', text: 'Synopsis unavailable for this title.' });
  const infoMore = el('button', {
    type: 'button', class: 'watch-info__more', 'aria-expanded': 'false', hidden: true,
    onclick: () => {
      const expanded = infoSynopsis.classList.toggle('is-expanded');
      infoMore.textContent = expanded ? 'Show less' : 'Read more';
      infoMore.setAttribute('aria-expanded', String(expanded));
    },
  }, 'Read more');
  const infoNext = el('div', { class: 'watch-info__next' });
  const infoFooter = el('div', { class: 'watch-info__footer' });
  const infoBody = el('div', { class: 'watch-info__body' }, infoTitle, infoBadges, infoSynopsis, infoMore, infoNext, infoFooter);
  const infoPane = el('aside', { class: 'watch-info', 'aria-label': 'About this anime' }, infoArt, infoBody);
  // Details follow the player/source bar in the same left column; the rail is
  // the only right-hand column.
  main.append(infoPane);

  root.append(backdrop, head, el('div', { class: 'watch-layout' }, main, railPane));
  container.replaceChildren(root);

  const listen = (target, type, handler) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };

  // Mirrors the shell motion gates so panel transitions never fight the
  // global pause control or a reduced-motion preference.
  function motionAllowed() {
    const docEl = document.documentElement;
    if (!docEl.classList.contains('has-motion') || docEl.classList.contains('motion-paused')) return false;
    return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
  }

  // Theater mode is view-local: it never touches the persisted settings store.
  function setTheater(next) {
    theater = Boolean(next);
    root.classList.toggle('is-theater', theater);
    theaterBtn.setAttribute('aria-pressed', String(theater));
    theaterBtn.setAttribute('aria-label', theater ? 'Exit theater mode' : 'Enter theater mode');
    theaterBtn.title = theater ? 'Exit theater mode (T)' : 'Theater mode (T)';
    theaterBtn.querySelector('.watch-head__theater-label').textContent = theater ? 'Exit theater' : 'Theater';
    railPane.inert = theater;
    if (theater) railPane.setAttribute('aria-hidden', 'true');
    else railPane.removeAttribute('aria-hidden');
  }

  listen(document, 'keydown', (event) => {
    if (destroyed || event.altKey || event.ctrlKey || event.metaKey) return;
    if (String(event.key || '').toLowerCase() !== 't') return;
    const target = event.target;
    if (target?.isContentEditable || /^(INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(target?.tagName || '')) return;
    event.preventDefault();
    setTheater(!theater);
  });

  // The command palette dispatches this event; no global method is installed.
  listen(window, 'av:command:theater', () => {
    if (destroyed) return;
    setTheater(!theater);
    toast(`Theater mode ${theater ? 'on' : 'off'}`, { type: 'info' });
  });

  // The SUB/DUB thumb is absolutely positioned, so remeasure whenever the
  // source bar is rebuilt and whenever its available width changes.
  function syncAudioThumb() {
    if (!audioSegment || !audioThumb) return;
    const active = audioSegment.querySelector('[aria-pressed="true"]');
    if (!active) return;
    audioThumb.style.width = `${active.offsetWidth}px`;
    audioThumb.style.transform = `translateX(${active.offsetLeft}px)`;
  }
  listen(window, 'resize', syncAudioThumb);

  function hideSourceBar() {
    if (sourceBar.hidden) return;
    sourceAnimToken += 1;
    const token = sourceAnimToken;
    sourceBar.classList.remove('is-opening');
    if (!motionAllowed()) {
      sourceBar.classList.remove('is-closing');
      sourceBar.hidden = true;
      return;
    }
    sourceBar.classList.add('is-closing');
    const onEnd = (event) => {
      if (event.target === sourceBar) finish();
    };
    const finish = () => {
      sourceBar.removeEventListener('animationend', onEnd);
      if (destroyed || token !== sourceAnimToken) return;
      sourceBar.hidden = true;
      sourceBar.classList.remove('is-closing');
    };
    sourceBar.addEventListener('animationend', onEnd);
    setTimeout(finish, 320); // fallback if animations are interrupted
  }

  function showSourceBar() {
    sourceAnimToken += 1;
    const wasHidden = sourceBar.hidden || sourceBar.classList.contains('is-closing');
    sourceBar.classList.remove('is-opening', 'is-closing');
    sourceBar.hidden = false;
    if (!wasHidden || !motionAllowed()) return;
    void sourceBar.offsetWidth; // restart the entrance for a freshly filled panel
    sourceBar.classList.add('is-opening');
  }

  function syncFailoverDot() {
    failoverDot.classList.toggle('is-on', playerSettings.autoFailover !== false);
  }

  function showLoading(text) {
    playerSlot.replaceChildren(el('div', { class: 'watch-loading', role: 'status' },
      el('span', { class: 'spinner', 'aria-hidden': 'true' }),
      el('div', { class: 'watch-loading__cluster' },
        el('strong', { text: 'Preparing the player' }),
        el('p', { class: 'muted', text }),
        el('span', { class: 'watch-loading__shimmer av-shimmer', 'aria-hidden': 'true', 'data-motion-loop': true }),
        el('span', {
          class: 'watch-loading__shimmer watch-loading__shimmer--short av-shimmer',
          'aria-hidden': 'true', 'data-motion-loop': true,
        }),
      ),
      el('a', {
        class: 'btn btn--ghost',
        href: `https://anilist.co/anime/${animeId}`,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, 'Open on AniList'),
    ));
  }

  function showError(error) {
    playerSlot.replaceChildren(el('div', { class: 'watch-error empty-state' },
      el('strong', { text: 'This episode could not be loaded' }),
      el('p', { class: 'muted', text: error?.message || 'The provider did not return a usable response.' }),
      el('div', { class: 'row' },
        el('button', {
          type: 'button',
          class: 'btn btn--primary',
          onclick: () => { if (!destroyed) init(); },
        }, 'Retry'),
        el('a', { class: 'btn btn--ghost', href: '/', 'data-link': '' }, 'Back to discover'),
      ),
    ));
    hideSourceBar();
  }

  function seedWatched() {
    try {
      const progress = getProgress(animeId);
      const upto = Number(progress?.episode);
      if (Number.isFinite(upto) && upto > 0) {
        for (const ep of allEpisodes) if (Number(ep.number) <= upto) watched.add(String(ep.id));
      }
      const map = getEpisodeProgressMap(animeId);
      for (const ep of allEpisodes) {
        if (recordIsWatched(recordForEpisode(map, ep))) watched.add(String(ep.id));
      }
      for (const [key, record] of Object.entries(map)) {
        episodeWriteCache.set(key, {
          seconds: Number(record.seconds) || 0,
          duration: Number(record.duration) || 0,
          completed: isCompleteRecord(record),
        });
      }
    } catch { /* progress is optional */ }
  }

  function pickCurrent() {
    const byId = allEpisodes.find((ep) => String(ep.id) === requestedId);
    if (byId) return byId;
    const rememberedAudio = !requestedAudio ? (readMediaPrefs()?.audio || null) : null;
    const wantedAudio = requestedAudio || rememberedAudio;
    const fallbackNumber = numberFromId(requestedId);
    const matches = Number.isFinite(fallbackNumber)
      ? allEpisodes.filter((ep) => Number(ep.number) === fallbackNumber)
      : [];
    const withProvider = matches.filter((ep) => !requestedProvider || ep.provider === requestedProvider);
    const withAudio = withProvider.filter((ep) => !wantedAudio || ep.audio === wantedAudio);
    return withAudio[0] || withProvider[0] || matches[0] || allEpisodes[0] || null;
  }

  function buildSequence() {
    const preferred = allEpisodes.filter((ep) => (
      (!current.provider || ep.provider === current.provider) &&
      (!current.audio || ep.audio === current.audio)
    ));
    const pool = preferred.length > 1 ? preferred : allEpisodes;
    const seen = new Set();
    return pool
      .filter((ep) => {
        const key = String(ep.number ?? ep.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => Number(a.number) - Number(b.number));
  }

  // One compact summary drives the rail's heat chip and its "last gap" jump.
  function deriveCompletion() {
    const map = getEpisodeProgressMap(animeId);
    const ordered = sequence.length ? sequence : allEpisodes;
    const currentIndex = ordered.findIndex((ep) => String(ep.id) === String(current?.id));
    let streak = 0;
    for (let i = 0; i <= (currentIndex < 0 ? -1 : currentIndex); i += 1) {
      streak = isCompleteRecord(recordForEpisode(map, ordered[i])) ? streak + 1 : 0;
    }
    const completed = ordered.filter((ep) => isCompleteRecord(recordForEpisode(map, ep))).length;
    const partial = ordered.filter((ep) => {
      const record = recordForEpisode(map, ep);
      return record && !isCompleteRecord(record) && (Number(record.seconds) || 0) > 0;
    }).length;
    let index = streak;
    while (index < ordered.length && (watched.has(String(ordered[index].id)) || recordIsWatched(recordForEpisode(map, ordered[index])))) {
      index += 1;
    }
    return {
      streak,
      completed,
      partial,
      total: ordered.length,
      next: index < ordered.length ? ordered[index] : null,
    };
  }

  function buildCandidates() {
    const same = allEpisodes.filter((ep) => (
      String(ep.id) !== String(current.id) && Number(ep.number) === Number(current.number)
    ));
    const rank = (ep) => (
      (ep.audio === current.audio ? 0 : 10) +
      (requestedProvider && ep.provider === requestedProvider ? -2 : 0)
    );
    return same.sort((a, b) => rank(a) - rank(b));
  }

  function mountRail() {
    rail?.destroy();
    const completion = deriveCompletion();
    rail = mountEpisodeRail(railSlot, {
      episodes: allEpisodes,
      currentId: current?.id,
      watchedIds: [...watched],
      onSelect: (episode) => goToEpisode(episode),
      referenceCount: Number(media?.episodes) || 0,
      mode: 'grid',
      audio: current?.audio,
      provider: current?.provider,
      currentEpisode: current,
      progressByEpisode: getEpisodeProgressMap(animeId),
      completion,
      onResume: completion.next ? (episode) => goToEpisode(episode) : null,
    });
  }

  function goToEpisode(episode, replace = false) {
    if (!episode || destroyed) return;
    if (upNext) cancelUpNext({ restore: false });
    const path = urlFor(episode, animeId);
    if (replace) window.history.replaceState(window.history.state || {}, '', path);
    else navigate(path);
  }

  // Keep the watch view in sync when the player picks a different source.
  // This is state-only: it never calls back into player.switchEpisode().
  function applyCurrentEpisode(episode, { replaceUrl = true } = {}) {
    if (!episode || destroyed) return false;
    const id = String(episode.id ?? '');
    if (id && id === String(current?.id ?? '')) return false;
    current = episode;
    watched.add(id);
    sequence = buildSequence();
    candidates = buildCandidates();
    player?.setCandidates?.(candidates);
    updateHead();
    renderSourceBar();
    mountRail();
    goToEpisode(episode, replaceUrl);
    return true;
  }

  // Same episode number, different provider/audio: swap the stream in place so
  // the user does not wait for another full provider fan-out.
  function switchLocally(episode) {
    if (!applyCurrentEpisode(episode)) return;
    if (episode?.audio) writeMediaPref({ audio: String(episode.audio) });
    player?.switchEpisode(episode);
  }

  function sourceOptions() {
    const seen = new Set();
    return [current, ...candidates].filter((ep) => {
      if (!ep) return false;
      const key = `${ep.provider}|${ep.audio}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function renderSourceBar() {
    sourceBar.replaceChildren();
    audioSegment = null;
    audioThumb = null;
    if (!current) {
      hideSourceBar();
      return;
    }
    const options = sourceOptions();
    const activeAudio = String(current.audio || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub';
    sourceBar.append(
      el('div', { class: 'watch-source__head' },
        el('span', { class: 'watch-eyebrow', text: 'Streams' }),
        el('span', { class: 'watch-source__count muted', text: `${options.length} source${options.length === 1 ? '' : 's'}` }),
      ),
    );

    // Segmented SUB/DUB switch. The thumb is measured from the active option
    // so a rebuilt bar (or a resized viewport) never leaves it stranded.
    const segment = el('div', {
      class: 'watch-source__audio-switch', role: 'group', 'aria-label': 'Audio track',
      dataset: { audio: activeAudio },
    });
    const thumb = el('span', { class: 'watch-source__audio-thumb', 'aria-hidden': 'true' });
    for (const audio of ['sub', 'dub']) {
      segment.append(el('button', {
        type: 'button',
        class: 'watch-source__audio-option',
        'data-audio': audio,
        'aria-pressed': String(activeAudio === audio),
        'aria-label': `${audio.toUpperCase()} audio`,
        title: `${audio.toUpperCase()} audio`,
        onclick: () => {
          if (destroyed || audio === activeAudio) return;
          const match = options.find((ep) => String(ep.audio || 'sub').toLowerCase() === audio);
          if (match) switchLocally(match);
          else toast(`${audio.toUpperCase()} audio is unavailable for this stream`, { type: 'info' });
        },
      }, audio.toUpperCase()));
    }
    segment.append(thumb);
    audioSegment = segment;
    audioThumb = thumb;
    sourceBar.append(segment);

    // Explicit SUB/DUB rows: every pill is a real opaque episode id.
    for (const audio of ['sub', 'dub']) {
      const tracks = options.filter((ep) => String(ep.audio || 'sub').toLowerCase() === audio);
      const pills = tracks.length
        ? tracks.map((ep) => {
          const active = String(ep.id) === String(current.id);
          return el('button', {
            type: 'button',
            class: `watch-source__pill${active ? ' watch-source__pill--active' : ''}`,
            'aria-pressed': String(active),
            'aria-label': `${label(ep.provider)} ${audio.toUpperCase()}${active ? ', active' : ''}`,
            onclick: () => { if (!destroyed && !active) switchLocally(ep); },
          }, label(ep.provider));
        })
        : [el('span', { class: 'watch-source__empty muted', text: 'Unavailable' })];
      sourceBar.append(
        el('div', { class: 'watch-source__row' },
          el('span', {
            class: `watch-source__audio-label${activeAudio === audio ? ' is-active' : ''}`,
            text: audio.toUpperCase(),
          }),
          el('div', {
            class: 'watch-source__pills', role: 'group', 'aria-label': `${audio.toUpperCase()} providers`,
          }, ...pills),
        ),
      );
    }

    const failover = el('input', {
      type: 'checkbox',
      class: 'watch-source__checkbox',
      checked: playerSettings.autoFailover !== false,
      'aria-label': 'Automatic provider failover',
      onchange: () => {
        playerSettings.autoFailover = failover.checked;
        syncFailoverDot();
        toast(`Automatic failover ${failover.checked ? 'on' : 'off'}`, { type: 'info' });
      },
    });

    const subtitleBtn = el('button', {
      type: 'button',
      class: 'btn btn--ghost watch-source__subs',
      'aria-label': 'Toggle subtitles',
      onclick: () => {
        const playerEl = playerSlot.querySelector('.watch-player');
        playerEl?.dispatchEvent(new CustomEvent('av:player:subtitles', { bubbles: true, detail: { action: 'toggle' } }));
      },
    }, 'Subtitles');

    const index = sequence.findIndex((ep) => String(ep.id) === String(current.id));
    const prevBtn = el('button', {
      type: 'button',
      class: 'btn btn--ghost',
      'aria-label': index > 0 ? `Previous episode ${sequence[index - 1].number}` : 'No previous episode',
      disabled: index <= 0,
      onclick: () => index > 0 && goToEpisode(sequence[index - 1]),
    }, '‹ Prev');
    const nextBtn = el('button', {
      type: 'button',
      class: 'btn btn--ghost',
      'aria-label': index >= 0 && index < sequence.length - 1 ? `Next episode ${sequence[index + 1].number}` : 'No next episode',
      disabled: index < 0 || index >= sequence.length - 1,
      onclick: () => index >= 0 && index < sequence.length - 1 && goToEpisode(sequence[index + 1]),
    }, 'Next ›');

    sourceBar.append(
      el('div', { class: 'watch-source__footer' },
        el('label', { class: 'watch-source__failover' }, failover, el('span', { text: 'Auto failover' }), failoverDot),
        subtitleBtn,
        el('div', { class: 'watch-source__nav' }, prevBtn,
          el('span', { class: 'watch-source__ep mono', text: `Ep ${current.number ?? '?'}${media?.episodes ? ` / ${media.episodes}` : ''}` }), nextBtn,
        ),
      ),
    );
    syncFailoverDot();
    showSourceBar();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncAudioThumb);
    else syncAudioThumb();
  }

  const stored = getSettings() || {};
  const playerSettings = {
    ...stored,
    autoFailover: stored.autoFailover !== false,
    allowProxyDecoded: Boolean(stored.allowProxyDecoded),
    subtitleLanguage: stored.subtitleLanguage || 'en',
    nextTitle: '',
  };

  function save(payload) {
    // A handed-off player keeps writing progress through this closure even
    // after the view is gone; it must never touch the destroyed rail or DOM.
    if (!payload || (destroyed && !handedOff)) return;
    const episode = payload.episode || current;
    const key = payload.episodeId != null ? String(payload.episodeId)
      : episode?.id != null ? String(episode.id) : null;
    const seconds = Math.max(0, Math.floor(Number(payload.seconds) || 0));
    const duration = Math.max(0, Math.floor(Number(payload.duration) || 0));
    const completed = Boolean(payload.ended || payload.force || payload.completed)
      || (duration > 0 && seconds >= duration * COMPLETE_RATIO);
    const now = Date.now();
    let heatChanged = false;

    try {
      saveProgress(animeId, {
        episode: payload.number ?? payload.episode?.number ?? current?.number ?? 1,
        seconds,
        duration,
        provider: payload.provider || current?.provider,
        audio: payload.audio || current?.audio,
        episodeTitle: payload.episodeTitle || current?.title || null,
        mediaTitle: payload.mediaTitle || media?.title?.romaji || null,
        coverImage: payload.coverImage || media?.coverImage?.large || null,
        isAdult: media?.isAdult === true,
        updatedAt: now,
      });

      if (key) {
        const previous = episodeWriteCache.get(key);
        const moved = !previous
          || Math.abs(seconds - previous.seconds) >= 5
          || Math.abs(duration - previous.duration) >= 5;
        if (moved || completed !== Boolean(previous?.completed)) {
          const map = getEpisodeProgressMap(animeId);
          const prior = map[key] || null;
          saveEpisodeProgress(animeId, key, {
            seconds,
            duration,
            completedAt: completed ? (prior?.completedAt || now) : null,
            updatedAt: now,
          });
          episodeWriteCache.set(key, { seconds, duration, completed });
          heatChanged = true;
        }
      }
    } catch { /* progress storage is best-effort */ }

    if (destroyed || handedOff) return;
    const newWatched = Boolean(key && !watched.has(key));
    if (newWatched) watched.add(key);
    if (heatChanged || newWatched) mountRail();
  }

  function renderInfo() {
    const titles = media?.title || {};
    infoTitle.textContent = titles.romaji || titles.english || titles.native || `Anime ${animeId}`;

    const art = artUrl(media?.bannerImage || media?.coverImage?.extraLarge || media?.coverImage?.large);
    backdrop.hidden = !art;
    if (art && backdropArt.getAttribute('src') !== art) backdropArt.src = art;
    const cover = artUrl(media?.coverImage?.extraLarge || media?.coverImage?.large || media?.bannerImage);
    infoArt.hidden = !cover;
    infoPoster.hidden = !cover;
    if (cover && infoPoster.getAttribute('src') !== cover) infoPoster.src = cover;

    const badges = [
      media?.format && pretty(media.format),
      media?.startDate?.year && String(media.startDate.year),
      media?.status && pretty(media.status),
      Number(media?.episodes) > 0 && `${media.episodes} eps`,
      current?.audio && `${String(current.audio).toUpperCase()} audio`,
    ].filter(Boolean);
    infoBadges.replaceChildren(...badges.map((text) => el('span', { class: 'watch-info__badge', text })));

    const synopsis = plainText(media?.description);
    infoSynopsis.textContent = synopsis || 'Synopsis unavailable for this title.';
    infoSynopsis.classList.remove('is-expanded');
    infoMore.hidden = synopsis.length < 220;
    infoMore.textContent = 'Read more';
    infoMore.setAttribute('aria-expanded', 'false');

    const index = sequence.findIndex((ep) => String(ep.id) === String(current?.id));
    const next = sequence[index + 1];
    infoNext.replaceChildren(
      el('span', { class: 'watch-info__next-label', text: 'Up next' }),
      next
        ? el('button', {
          type: 'button',
          class: 'watch-info__next-link',
          onclick: () => { if (!destroyed) goToEpisode(next); },
        }, `Ep ${next.number ?? '?'}${next.title ? ` — ${next.title}` : ''}`)
        : el('span', { class: 'muted', text: 'No next episode available' }),
    );
    infoFooter.replaceChildren(media?.siteUrl
      ? el('a', { class: 'watch-info__link', href: media.siteUrl, target: '_blank', rel: 'noopener noreferrer' }, 'View on AniList ↗')
      : el('span', { class: 'muted', text: 'Catalog details unavailable' }));
  }

  function updateHead() {
    const title = media?.title || {};
    headTitle.textContent = title.romaji || title.english || title.native || `Anime ${animeId}`;
    const bits = [];
    if (current?.number != null) bits.push(`Episode ${current.number}`);
    if (current?.title && String(current.number) !== String(current.title)) bits.push(current.title);
    bits.push(label(current?.provider));
    bits.push((current?.audio || 'sub').toUpperCase());
    headMeta.textContent = bits.join(' · ');
    headMeta.title = bits.join(' · ');
    const index = sequence.findIndex((ep) => String(ep.id) === String(current?.id));
    const next = sequence[index + 1];
    playerSettings.nextTitle = next ? `Ep ${next.number}${next.title ? ` — ${next.title}` : ''}` : '';
    renderInfo();
  }

  function playerEndedNode() {
    return playerSlot.querySelector('.watch-player__ended');
  }

  function cancelUpNext({ restore = true } = {}) {
    if (!upNext) return;
    if (upNext.timer) clearInterval(upNext.timer);
    const endedEl = playerEndedNode();
    if (restore && endedEl) {
      endedEl.classList.remove('is-countdown');
      const actions = endedEl.querySelector('.watch-player__ended-actions');
      const nextBtn = actions?.querySelector('[data-action="next"]');
      if (nextBtn) nextBtn.textContent = 'Play next';
      const sub = endedEl.querySelector('.watch-player__ended-sub');
      if (sub) sub.textContent = playerSettings.nextTitle ? `Up next: ${playerSettings.nextTitle}` : 'Up next';
      actions?.querySelector('.watch-upnext__stay')?.remove();
      endedEl.querySelector('.watch-upnext__ring')?.remove();
    }
    upNext = null;
  }

  function handleEnded({ episode, provider, audio } = {}) {
    if (destroyed || handedOff) return;
    const endedId = episode?.id ?? current?.id;
    if (endedId != null) watched.add(String(endedId));
    if (!destroyed && !handedOff) mountRail();
    cancelUpNext();

    const endedEl = playerEndedNode();
    if (!endedEl) return;
    const sub = endedEl.querySelector('.watch-player__ended-sub');
    const actions = endedEl.querySelector('.watch-player__ended-actions');
    const index = sequence.findIndex((ep) => String(ep.id) === String(endedId));
    const next = sequence[index + 1];
    if (!next) {
      if (sub) sub.textContent = 'No more episodes in this sequence';
      return;
    }

    const nextBtn = actions?.querySelector('[data-action="next"]');
    if (nextBtn) {
      nextBtn.replaceChildren(
        document.createTextNode('Play now · Ep '),
        el('span', { class: 'mono', text: String(next.number ?? '?') }),
      );
    }
    let stay = actions?.querySelector('.watch-upnext__stay');
    if (!stay && actions) {
      stay = el('button', {
        type: 'button',
        class: 'btn btn--ghost watch-upnext__stay',
        'data-action': 'stay',
        onclick: () => cancelUpNext(),
      }, 'Stay here');
      actions.append(stay);
    }
    let ring = endedEl.querySelector('.watch-upnext__ring');
    if (!ring) {
      ring = el('span', { class: 'watch-upnext__ring', 'aria-hidden': 'true' });
      if (sub) sub.before(ring);
      else endedEl.prepend(ring);
    }
    endedEl.classList.add('is-countdown');

    const state = { episode: next, timer: null, sub, ring };
    upNext = state;
    let remaining = UP_NEXT_SECONDS;
    const paint = () => {
      if (upNext !== state || destroyed || handedOff) return;
      if (state.sub) {
        state.sub.replaceChildren(
          document.createTextNode('Up next: Ep '),
          el('span', { class: 'mono', text: String(next.number ?? '?') }),
          document.createTextNode(`${next.title ? ` — ${next.title}` : ''} · starting in `),
          el('span', { class: 'mono', text: String(remaining) }),
          document.createTextNode('s'),
        );
      }
      state.ring?.style.setProperty('--upnext-progress', `${Math.round(((UP_NEXT_SECONDS - remaining) / UP_NEXT_SECONDS) * 100)}%`);
    };
    paint();
    state.timer = setInterval(() => {
      if (upNext !== state || destroyed || handedOff) {
        clearInterval(state.timer);
        return;
      }
      remaining -= 1;
      if (remaining <= 0) {
        const target = state.episode;
        cancelUpNext({ restore: false });
        goToEpisode(target);
        return;
      }
      paint();
    }, 1000);
  }

  // Replay is an explicit user action, as are pointer/keyboard interactions
  // with the player; all of them stop the automatic transition.
  listen(root, 'av:player:replay', () => cancelUpNext());
  listen(playerSlot, 'pointerdown', () => { if (upNext) cancelUpNext(); });
  listen(playerSlot, 'keydown', () => { if (upNext) cancelUpNext(); });
  listen(root, 'av:player:next', () => {
    if (upNext) cancelUpNext({ restore: false });
    const index = sequence.findIndex((ep) => String(ep.id) === String(current?.id));
    if (index >= 0 && index < sequence.length - 1) goToEpisode(sequence[index + 1]);
    else toast('This is the last available episode', { type: 'info' });
  });
  listen(root, 'av:player:previous', () => {
    const index = sequence.findIndex((ep) => String(ep.id) === String(current?.id));
    if (index > 0) goToEpisode(sequence[index - 1]);
    else toast('No earlier episode is available', { type: 'info' });
  });

  let zipInFlight = false;

  async function submitSeasonZip(title, files) {
    const res = await fetch('/api/season-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ title, episodes: files }),
    });
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !type.includes('application/zip')) {
      let detail = `Season ZIP failed (${res.status})`;
      try {
        const data = await res.json();
        detail = data?.detail || data?.error || detail;
      } catch {
        try { detail = (await res.text()).slice(0, 160) || detail; } catch {}
      }
      throw new Error(detail);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = el('a', {
      href: url,
      download: `${String(title || 'season').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'season'}.zip`,
      hidden: true,
    });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function seasonFileExtension(url) {
    try {
      const pathname = new URL(url, window.location.href).pathname;
      const match = /\.(mp4|m4v|mkv|webm|mov|avi)$/i.exec(pathname);
      return match ? `.${match[1].toLowerCase()}` : '.mp4';
    } catch {
      return '.mp4';
    }
  }

  async function downloadSeason() {
    if (zipInFlight) {
      toast('A season ZIP is already being prepared.', { type: 'info' });
      return;
    }
    const episodes = (sequence.length ? sequence : allEpisodes).filter((ep) => ep?.id != null);
    if (!episodes.length) {
      toast('No episodes available to download.', { type: 'error' });
      return;
    }
    const title = media?.title?.english || media?.title?.romaji || media?.title?.native || 'anime';
    const safe = (name) => String(name || 'anivexa')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 100) || 'anivexa';

    zipInFlight = true;
    const jobId = startDownload(`${title} — season ZIP`, {
      total: episodes.length,
      detail: 'Checking episodes…',
    });
    telemetry('download.season_start', { animeId, episodes: episodes.length });
    const files = [];
    let cursor = 0;
    let checked = 0;

    const workers = Array.from({ length: Math.min(4, episodes.length) }, async () => {
      while (cursor < episodes.length && !destroyed) {
        const index = cursor;
        cursor += 1;
        const ep = episodes[index];
        const number = ep.number ?? index + 1;
        try {
          const data = await getWatch(ep.id);
          const downloads = Array.isArray(data?.downloads) ? data.downloads : [];
          const streams = Array.isArray(data?.streams) ? data.streams : [];
          const isDirectFile = (value) => typeof value === 'string' && value && !/\.m3u8(\?|$)/i.test(value);
          const isHls = (value) => typeof value === 'string' && /\.m3u8(\?|$)/i.test(value);
          const pick = (candidates, pred) => candidates.map((item) => (typeof item === 'string' ? item : item?.url || item?.download?.url || item?.download || '')).find(pred);
          const streamCandidates = streams.map((item) => item?.download?.url || item?.download || item?.url || '');
          const url = pick(downloads, isDirectFile)
            || pick(streamCandidates, isDirectFile)
            || pick(downloads, isHls)
            || pick(streamCandidates, isHls)
            || '';
          if (url) {
            const hls = isHls(url);
            files.push({
              name: `${safe(title)}-ep-${String(number).padStart(2, '0')}${hls ? '.mp4' : seasonFileExtension(url)}`,
              url,
              number: Number(number) || index + 1,
              hls,
            });
          }
        } catch {
          // A missing episode simply does not go into the archive.
        }
        checked += 1;
        updateDownload(jobId, { value: checked, max: episodes.length });
      }
    });

    try {
      await Promise.all(workers);
    } catch (error) {
      zipInFlight = false;
      failDownload(jobId, error?.message || 'Could not check episodes for this season.');
      telemetry('download.season_fail', { animeId, message: error?.message || String(error) });
      throw error;
    }
    zipInFlight = false;
    if (destroyed) {
      failDownload(jobId, 'Cancelled — left the watch page.');
      return;
    }

    if (!files.length) {
      failDownload(jobId, 'No downloadable episode sources were available.');
      telemetry('download.season_unavailable', { animeId, reason: 'no-sources' });
      toast('No downloadable episode sources were available.', {
        type: 'error', duration: 8000,
      });
      return;
    }

    files.sort((a, b) => a.number - b.number || a.name.localeCompare(b.name));
    const hlsCount = files.filter((f) => f.hls).length;
    updateDownload(jobId, {
      value: files.length,
      max: episodes.length,
      detail: hlsCount ? `Transcoding ${hlsCount} HLS episode${hlsCount === 1 ? '' : 's'} + packaging ${files.length} files…` : `Packaging ${files.length} files…`,
      status: 'packaging',
    });
    const missing = episodes.length - files.length;
    const missingDetail = missing
      ? ` (${missing} episode${missing === 1 ? '' : 's'} had no direct file)`
      : '';
    try {
      await submitSeasonZip(title, files.map(({ name, url }) => ({ name, url })));
      finishDownload(jobId, {
        detail: `${files.length} file${files.length === 1 ? '' : 's'} packaged${missing ? ` · ${missing} skipped` : ''}`,
      });
      telemetry('download.season_success', { animeId, files: files.length, missing });
      toast(`Season ZIP downloaded (${files.length} episode${files.length === 1 ? '' : 's'})${missingDetail}.`, {
        type: missing ? 'warn' : 'success', duration: 8000,
      });
    } catch (error) {
      failDownload(jobId, error?.message || 'Season ZIP failed');
      telemetry('download.season_fail', { animeId, message: error?.message || String(error) });
      toast(`Season ZIP failed: ${error?.message || 'Unknown error'}`, { type: 'error', duration: 8000 });
    }
  }

  listen(root, 'av:player:download-season', () => { downloadSeason().catch(() => toast('Season download failed.', { type: 'error' })); });

  async function init() {
    const token = ++initToken;
    if (!numericId) {
      showError(new Error('Episode ids must belong to a numeric AniList id.'));
      return;
    }

    const preferredProvider = requestedProvider || providerFromId(requestedId);
    showLoading(preferredProvider
      ? `Loading ${label(preferredProvider)} episodes first — full provider list continues in background.`
      : 'AniList metadata and provider episode lists are loading — this can take about 12 seconds.');

    const mediaPromise = getMedia(animeId);
    const fullPromise = getEpisodes(animeId);
    const preferredPromise = preferredProvider
      ? getEpisodes(animeId, { providers: [preferredProvider], map: false })
      : null;

    let booted = false;
    let fullMerged = false;

    const bootWithEpisodes = (episodesPayload, { partial = false } = {}) => {
      if (destroyed || token !== initToken || booted) return false;
      const nextEpisodes = flattenEpisodes(episodesPayload);
      if (!nextEpisodes.length) return false;

      allEpisodes = nextEpisodes;
      current = pickCurrent();
      if (!current) return false;
      if (partial) {
        const exact = allEpisodes.some((ep) => String(ep.id) === requestedId);
        const requestedNum = numberFromId(requestedId);
        const hasNum = Number.isFinite(requestedNum) && allEpisodes.some((ep) => Number(ep.number) === requestedNum);
        if (!exact && !hasNum) return false;
      }

      seedWatched();
      watched.add(String(current.id));
      sequence = buildSequence();
      candidates = buildCandidates();
      updateHead();

      const handlers = {
        onProgress: save,
        onEnded: handleEnded,
        onError: (error) => toast(error?.message || 'No source could be played', { type: 'error' }),
        onSourceChange: ({ episode }) => applyCurrentEpisode(episode),
      };
      const mini = getMiniPlayer();
      const reclaimed = mini?.reclaim?.({
        mediaId: media?.id ?? animeId,
        episodeId: current.id,
        provider: current.provider,
        audio: current.audio,
      }) || null;
      if (!reclaimed && mini?.isActive?.()) mini.release();

      if (reclaimed?.player) {
        player = reclaimed.player;
        handedOff = false;
        player.setCallbacks?.(handlers);
        player.setSettings?.(playerSettings);
        playerSlot.replaceChildren();
        const playerRoot = reclaimed.root
          || reclaimed.video?.closest?.('.watch-player')
          || player.getRoot?.();
        if (playerRoot) playerSlot.append(playerRoot);
        player.setCandidates?.(candidates);
        player.setSubtitleLanguage?.(playerSettings.subtitleLanguage);
      } else {
        player?.destroy();
        player = mountPlayer(playerSlot, {
          media,
          episode: current,
          provider: current.provider,
          audio: current.audio,
          candidates,
          settings: playerSettings,
          ...handlers,
        });
      }
      renderSourceBar();
      mountRail();
      window.AnivexaMotion?.observeReveals?.(root);
      booted = true;
      if (partial && preferredProvider) {
        toast(`Loaded ${label(preferredProvider)} first — searching other providers in background.`, { type: 'info' });
      }
      return true;
    };

    const mergeFullEpisodes = (episodesPayload) => {
      if (destroyed || token !== initToken || fullMerged) return;
      const nextEpisodes = flattenEpisodes(episodesPayload);
      if (!nextEpisodes.length) return;
      fullMerged = true;

      if (!booted) {
        bootWithEpisodes(episodesPayload);
        return;
      }

      const seen = new Set(allEpisodes.map((ep) => String(ep.id)));
      for (const ep of nextEpisodes) {
        const key = String(ep.id);
        if (seen.has(key)) continue;
        seen.add(key);
        allEpisodes.push(ep);
      }
      seedWatched();
      // Keep current selection; refresh derived lists/UI with fuller provider data.
      const fresh = allEpisodes.find((ep) => String(ep.id) === String(current?.id));
      if (fresh) current = fresh;
      if (current?.id != null) watched.add(String(current.id));
      sequence = buildSequence();
      candidates = buildCandidates();
      updateHead();
      renderSourceBar();
      mountRail();
      player?.setCandidates?.(candidates);
      window.AnivexaMotion?.observeReveals?.(root);
    };

    // Resolve media as soon as possible; player can start without it.
    mediaPromise.then((value) => {
      if (destroyed || token !== initToken) return;
      media = value;
      if (booted) updateHead();
    }).catch((error) => {
      if (destroyed || token !== initToken) return;
      toast(`Catalog details unavailable: ${error?.message || 'unknown error'}`, { type: 'warn' });
    });

    const wrap = (kind, promise) => promise.then(
      (value) => ({ kind, value }),
      (error) => ({ kind, error }),
    );
    const fullWrapped = wrap('full', fullPromise);
    const pending = [];
    if (preferredPromise) pending.push(wrap('preferred', preferredPromise));
    pending.push(fullWrapped);

    try {
      while (!booted && pending.length) {
        const raced = await Promise.race(pending.map((promise, index) => promise.then((result) => ({ result, index }))));
        pending.splice(raced.index, 1);
        if (destroyed || token !== initToken) return;
        if (raced.result.error) continue;
        const partial = raced.result.kind === 'preferred' && !!preferredProvider;
        if (bootWithEpisodes(raced.result.value, { partial })) {
          if (raced.result.kind === 'full') fullMerged = true;
        }
      }

      if (!booted) {
        const fullResult = await fullWrapped;
        if (destroyed || token !== initToken) return;
        if (fullResult.error) {
          showError(fullResult.error || new Error('Episode list could not be loaded.'));
        } else {
          showError(new Error('No provider returned episodes for this anime.'));
        }
        return;
      }

      if (!fullMerged) {
        fullWrapped.then((result) => {
          if (destroyed || token !== initToken) return;
          if (!result.error) mergeFullEpisodes(result.value);
        });
      }
    } catch (error) {
      if (destroyed || token !== initToken) return;
      if (!booted) showError(error);
    }
  }

  if (!unsubscribe) {
    unsubscribe = subscribe(() => {
      if (destroyed) return;
      const next = getSettings() || {};
      playerSettings.autoFailover = next.autoFailover !== false;
      playerSettings.allowProxyDecoded = Boolean(next.allowProxyDecoded);
      playerSettings.subtitleLanguage = next.subtitleLanguage || 'en';
      syncFailoverDot();
      player?.setSubtitleLanguage?.(playerSettings.subtitleLanguage);
      if (sourceBar.querySelector('input[type="checkbox"]')) {
        sourceBar.querySelector('input[type="checkbox"]').checked = playerSettings.autoFailover;
      }
      syncAudioThumb();
    });
  }

  init();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelUpNext();
      initToken += 1;
      for (const off of cleanups) off();
      cleanups.length = 0;
      if (typeof unsubscribe === 'function') unsubscribe();
      unsubscribe = null;

      const mini = getMiniPlayer();
      const state = player?.getState?.() || {};
      const leavingForWatch = getRoute?.()?.name === 'watch';
      const shouldHandOff = Boolean(player && !leavingForWatch && !state.ended && state.episodeId
        && typeof mini?.takeOver === 'function');
      if (shouldHandOff || (handedOff && player)) {
        handedOff = true;
        const tookOver = mini?.takeOver?.({
          player,
          media,
          episode: current || (state.episodeId != null
            ? { id: state.episodeId, number: state.number, provider: state.provider, audio: state.audio }
            : null),
          provider: current?.provider || state.provider,
          audio: current?.audio || state.audio,
          mediaId: media?.id ?? animeId,
          watchUrl: current ? urlFor(current, animeId)
            : state.episodeId != null ? urlFor({ id: state.episodeId, provider: state.provider, audio: state.audio }, animeId) : '',
          onProgress: save,
          returnToWatch: () => {
            const liveEpisode = mini?.getState?.()?.episode || current;
            if (liveEpisode) navigate(urlFor(liveEpisode, animeId));
          },
        });
        if (!tookOver) {
          handedOff = false;
          player.destroy();
        }
      } else {
        player?.destroy();
      }
      player = null;
      rail?.destroy();
      rail = null;
      audioSegment = null;
      audioThumb = null;
      root.remove();
      container.replaceChildren();
    },
  };
}

export default renderWatch;
