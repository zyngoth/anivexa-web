// Persistent mini player. The host lives outside <main>, so route changes can
// hand the existing .watch-player tree over without reloading its stream.
// Module singleton API:
//   mountMiniPlayerHost(container) -> {
//     takeOver(payload) -> boolean,
//     reclaim(match) -> handoff | null,
//     release() -> boolean,
//     updateStatus() -> void,
//     isActive() -> boolean,
//     getState() -> snapshot | null,
//     destroy() -> void,
//     host
//   }
//   getMiniPlayer() -> the mounted API or null
//   hasMiniPlayer() -> boolean
//
// `payload` = { player, media, episode, provider, audio, mediaId, watchUrl?,
//   onProgress, returnToWatch }. `match` accepts a predicate or an object with
// any of { mediaId, episodeId, provider, audio }; supplied fields must match.
import { navigate } from '../router.js';

let instance = null;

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

function clamp(value, min, max) {
  return Math.min(Math.max(min, value), Math.max(min, max));
}

function mediaTitle(media) {
  const title = media?.title || {};
  return title.romaji || title.english || title.native || '';
}

function episodeParts(episode) {
  const parts = [];
  if (episode?.number != null) parts.push(el('span', { class: 'mono', text: `Ep ${episode.number}` }));
  if (episode?.title) {
    parts.push(el('span', { class: 'mini-player__episode-title', text: episode.title }));
  }
  if (!parts.length) parts.push(document.createTextNode('Episode unavailable'));
  return parts;
}

function buildWatchUrl(state) {
  const episodeId = state.episode?.id ?? state.episodeId ?? null;
  if (state.mediaId == null || episodeId == null) return '';
  const query = new URLSearchParams();
  query.set('ep', String(episodeId)); // opaque provider id, never a synthesized path
  if (state.provider) query.set('provider', String(state.provider));
  if (state.audio) query.set('audio', String(state.audio));
  return `/watch/${encodeURIComponent(String(state.mediaId))}?${query.toString()}`;
}

export function getMiniPlayer() {
  return instance;
}

export function hasMiniPlayer() {
  return Boolean(instance?.isActive?.());
}

export function mountMiniPlayerHost(container) {
  if (typeof Element !== 'undefined' && !(container instanceof Element)) {
    throw new Error('mountMiniPlayerHost: expected an element outside <main>');
  }
  if (instance?.host === container) return instance;
  if (instance) instance.destroy();

  const shell = el('aside', {
    class: 'mini-player', role: 'region', 'aria-label': 'Mini player', hidden: true,
  });
  const frameSlot = el('div', { class: 'mini-player__frame' });
  const progress = el('div', { class: 'mini-player__progress', 'aria-hidden': 'true' }, el('span'));
  const drag = el('button', {
    type: 'button',
    class: 'mini-player__drag',
    'aria-label': 'Move mini player with arrow keys',
    title: 'Drag to move · arrow keys to nudge',
  }, '⋮⋮');
  const titleNode = el('strong', { class: 'mini-player__title' });
  const episodeNode = el('span', { class: 'mini-player__episode' });
  const playBtn = el('button', {
    type: 'button', class: 'mini-player__play', 'aria-label': 'Play', 'data-action': 'play',
  }, '▶');
  const backBtn = el('button', {
    type: 'button', class: 'mini-player__back', 'data-action': 'back',
  }, 'Back to watch');
  const closeBtn = el('button', {
    type: 'button', class: 'mini-player__close', 'aria-label': 'Close mini player', 'data-action': 'close',
  }, '✕');
  const live = el('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });

  shell.append(
    frameSlot,
    progress,
    el('div', { class: 'mini-player__bar' },
      drag,
      el('div', { class: 'mini-player__meta' }, titleNode, episodeNode),
      el('div', { class: 'mini-player__actions' }, playBtn, backBtn, closeBtn),
    ),
    live,
  );
  container.append(shell);

  let handoff = null;
  let dragState = null;
  const pos = { x: 0, y: 0 };
  const cleanups = [];
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };

  function publicState(hand) {
    if (!hand) return null;
    return {
      player: hand.player,
      media: hand.media,
      episode: hand.episode,
      episodeId: hand.episode?.id ?? hand.player?.getState?.().episodeId ?? null,
      mediaId: hand.mediaId ?? hand.media?.id ?? null,
      provider: hand.provider ?? null,
      audio: hand.audio ?? null,
      watchUrl: hand.watchUrl || buildWatchUrl(hand),
    };
  }

  function matches(snapshot, match) {
    if (typeof match === 'function') return Boolean(match(snapshot));
    if (match == null) return true;
    if (typeof match !== 'object') return false;
    for (const key of ['mediaId', 'episodeId', 'provider', 'audio']) {
      if (match[key] == null) continue;
      const actual = key === 'episodeId' ? snapshot.episodeId : snapshot[key];
      if (String(actual ?? '') !== String(match[key])) return false;
    }
    return true;
  }

  function clearHandoffListeners(hand) {
    for (const off of hand?.cleanups || []) {
      try { off(); } catch { /* listener cleanup is best-effort */ }
    }
    if (hand) hand.cleanups.length = 0;
  }

  function hideShell() {
    shell.hidden = true;
    shell.classList.remove('is-active');
    dragState = null;
  }

  function place(x, y) {
    if (shell.hidden) return;
    const rect = shell.getBoundingClientRect();
    const pad = 8;
    pos.x = clamp(x, pad, Math.max(pad, window.innerWidth - rect.width - pad));
    pos.y = clamp(y, pad, Math.max(pad, window.innerHeight - rect.height - pad));
    shell.style.left = `${Math.round(pos.x)}px`;
    shell.style.top = `${Math.round(pos.y)}px`;
    shell.style.right = 'auto';
    shell.style.bottom = 'auto';
  }

  function dock() {
    if (shell.hidden) return;
    const rect = shell.getBoundingClientRect();
    const tabs = document.querySelector('.bottom-tabs');
    const tabsHeight = tabs ? tabs.getBoundingClientRect().height : 0;
    const gap = tabsHeight ? 12 : 24;
    place(window.innerWidth - rect.width - 16, window.innerHeight - rect.height - tabsHeight - gap);
  }

  function goBack() {
    if (!handoff) return;
    const url = handoff.watchUrl || buildWatchUrl(handoff);
    if (url) navigate(url);
    else if (typeof handoff.returnToWatch === 'function') handoff.returnToWatch();
  }

  function updateStatus() {
    if (!handoff || shell.hidden) return;
    const state = handoff.player?.getState?.() || {};
    titleNode.textContent = mediaTitle(handoff.media) || 'Now playing';
    episodeNode.replaceChildren(...episodeParts(handoff.episode));
    const playing = state.paused === false;
    playBtn.textContent = playing ? '❚❚' : '▶';
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    const percent = state.duration > 0
      ? clamp((state.currentTime / state.duration) * 100, 0, 100)
      : 0;
    progress.style.setProperty('--mini-progress', `${percent.toFixed(1)}%`);
  }

  function callbacksFor(hand) {
    return {
      onProgress: (data) => {
        if (handoff !== hand) return;
        try { hand.onProgress?.(data); } catch { /* host progress must not break playback */ }
        updateStatus();
      },
      onEnded: () => {
        if (handoff !== hand) return;
        live.textContent = 'Episode complete. Return to watch for the next episode.';
        updateStatus();
      },
      onSourceChange: ({ episode, provider, audio } = {}) => {
        if (handoff !== hand) return;
        if (episode) hand.episode = episode;
        if (provider) hand.provider = provider;
        if (audio) hand.audio = audio;
        hand.watchUrl = '';
        updateStatus();
      },
      onError: (error) => {
        if (handoff !== hand) return;
        live.textContent = error?.message ? `Playback error: ${error.message}` : 'Playback error';
      },
    };
  }

  function takeOver(payload = {}) {
    const incoming = payload?.player;
    if (!incoming || typeof incoming !== 'object') return false;
    const video = typeof incoming.getVideo === 'function' ? incoming.getVideo() : null;
    const root = video?.closest?.('.watch-player')
      || (typeof incoming.getRoot === 'function' ? incoming.getRoot() : null);
    if (!root || !(root instanceof Element)) return false;
    if (handoff && handoff.player === incoming && handoff.root === root && frameSlot.contains(root)) {
      updateStatus();
      return true;
    }
    if (handoff) release();

    const before = typeof incoming.getState === 'function' ? incoming.getState() : {};
    const wasPaused = before.paused !== false;
    const hand = {
      player: incoming,
      root,
      video,
      media: payload.media || null,
      episode: payload.episode
        || (before.episodeId != null ? { id: before.episodeId, number: before.number } : null),
      provider: payload.provider || before.provider || null,
      audio: payload.audio || before.audio || null,
      mediaId: payload.mediaId ?? payload.media?.id ?? null,
      watchUrl: payload.watchUrl || '',
      onProgress: typeof payload.onProgress === 'function' ? payload.onProgress : null,
      returnToWatch: typeof payload.returnToWatch === 'function' ? payload.returnToWatch : null,
      cleanups: [],
    };

    // append() reparents the same nodes: HLS, subtitle canvases and all video
    // listeners stay attached and the playback position is unchanged.
    frameSlot.append(root);
    handoff = hand;
    shell.hidden = false;
    shell.classList.add('is-active');
    dock();

    if (!wasPaused) {
      const after = typeof incoming.getState === 'function' ? incoming.getState() : {};
      if (after.paused === true) incoming.play?.();
    }
    if (typeof incoming.setCallbacks === 'function') incoming.setCallbacks(callbacksFor(hand));
    if (video) {
      const onVideoEvent = () => updateStatus();
      for (const type of ['play', 'pause', 'timeupdate', 'loadedmetadata', 'ended']) {
        video.addEventListener(type, onVideoEvent);
        hand.cleanups.push(() => video.removeEventListener(type, onVideoEvent));
      }
    }
    updateStatus();
    return true;
  }

  function reclaim(match) {
    if (!handoff) return null;
    const snapshot = publicState(handoff);
    if (!matches(snapshot, match)) return null;
    const hand = handoff;
    clearHandoffListeners(hand);
    handoff = null;
    hideShell();
    frameSlot.replaceChildren();
    return {
      ...snapshot,
      root: hand.root,
      video: hand.video,
      onProgress: hand.onProgress,
      returnToWatch: hand.returnToWatch,
    };
  }

  function release() {
    if (!handoff) return false;
    const hand = handoff;
    clearHandoffListeners(hand);
    handoff = null;
    try { hand.player?.destroy?.(); } catch { /* a broken player must not strand the shell */ }
    hideShell();
    frameSlot.replaceChildren();
    return true;
  }

  listen(playBtn, 'click', () => {
    if (!handoff) return;
    const state = handoff.player?.getState?.() || {};
    if (state.paused === false) handoff.player?.pause?.();
    else handoff.player?.play?.();
    updateStatus();
  });
  listen(backBtn, 'click', goBack);
  listen(closeBtn, 'click', release);
  listen(frameSlot, 'click', (event) => {
    if (!handoff || event.defaultPrevented) return;
    if (event.target instanceof Element
      && event.target.closest('button, a, input, select, .watch-player__controls')) return;
    goBack();
  });
  listen(frameSlot, 'av:player:next', goBack);
  listen(frameSlot, 'av:player:replay', updateStatus);
  listen(window, 'resize', () => {
    if (handoff) place(pos.x, pos.y);
  });

  // Only the dedicated handle drags the shell; the video frame stays a link
  // back to the watch page.
  listen(drag, 'pointerdown', (event) => {
    if (!handoff || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const rect = shell.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left,
      originY: rect.top,
      moved: false,
    };
    try { drag.setPointerCapture(event.pointerId); } catch { /* pointer capture is optional */ }
    event.preventDefault();
  });
  listen(drag, 'pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) < 4) return;
    dragState.moved = true;
    place(dragState.originX + dx, dragState.originY + dy);
    event.preventDefault();
  });
  const endDrag = (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    try {
      if (drag.hasPointerCapture(event.pointerId)) drag.releasePointerCapture(event.pointerId);
    } catch { /* noop */ }
    if (dragState.moved) live.textContent = 'Mini player moved';
    dragState = null;
  };
  listen(drag, 'pointerup', endDrag);
  listen(drag, 'pointercancel', endDrag);
  listen(drag, 'keydown', (event) => {
    if (!handoff) return;
    const step = event.shiftKey ? 48 : 16;
    const moves = {
      ArrowLeft: [-step, 0, 'left'],
      ArrowRight: [step, 0, 'right'],
      ArrowUp: [0, -step, 'up'],
      ArrowDown: [0, step, 'down'],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    place(pos.x + move[0], pos.y + move[1]);
    live.textContent = `Mini player moved ${move[2]}`;
  });

  const api = {
    host: container,
    takeOver,
    reclaim,
    release,
    updateStatus,
    isActive: () => Boolean(handoff),
    getState: () => publicState(handoff),
    destroy() {
      release();
      for (const off of cleanups) {
        try { off(); } catch { /* noop */ }
      }
      cleanups.length = 0;
      shell.remove();
      if (instance === api) instance = null;
    },
  };
  instance = api;
  return api;
}

export default mountMiniPlayerHost;
