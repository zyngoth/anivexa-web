import * as store from '../store.js';
import { navigate } from '../router.js';
import { toast } from '../components/toast.js';
import { escapeHtml, providerLabel } from '../utils.js';

const TABS = [
  {
    id: 'watching',
    label: 'Watching',
    empty: 'Nothing in Watching yet. Open a title and add it to your list to pick up where you left off.',
  },
  {
    id: 'planning',
    label: 'Plan to Watch',
    empty: 'Your Plan to Watch list is empty. Save a title for later and it will show up here.',
  },
  {
    id: 'completed',
    label: 'Completed',
    empty: 'No completed series yet. Finished a show? Mark it complete from its status menu.',
  },
  {
    id: 'dropped',
    label: 'Dropped',
    empty: 'Nothing dropped. This tab collects series you decide to set aside.',
  },
];

const esc = (value) => escapeHtml(String(value ?? ''));
const labelFor = (name) => providerLabel(name);

function normalizeList(raw) {
  const list = Array.isArray(raw) ? raw : Object.values(raw || {});
  return list.filter(Boolean).map((entry) => ({
    ...entry,
    _id: entry?.media?.id ?? entry?.id ?? entry?.anilistId ?? null,
    _media: entry?.media || entry,
  }));
}

function titleOf(entry) {
  const title = entry?._media?.title ?? entry?.title;
  if (typeof title === 'string') return title;
  return title?.english || title?.romaji || title?.native || 'Untitled';
}

function coverOf(entry) {
  const cover = entry?._media?.coverImage ?? entry?.coverImage;
  return typeof cover === 'string' ? cover : cover?.extraLarge || cover?.large || '';
}

function totalOf(entry) {
  return entry?._media?.episodes ?? entry?.episodes ?? null;
}

function formatOf(entry) {
  return entry?._media?.format ?? entry?.format ?? null;
}

function yearOf(entry) {
  const year = entry?._media?.startDate?.year ?? entry?.startDate?.year;
  const parsed = Number(year);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function statusLabel(status) {
  return TABS.find((tab) => tab.id === status)?.label || 'Unsorted';
}

function getProgress(id) {
  try {
    return store.getProgress(id) || {};
  } catch {
    return {};
  }
}

function episodeNumber(progress) {
  const ep = progress?.episode;
  if (typeof ep === 'number' && Number.isFinite(ep)) return ep;
  if (ep && typeof ep === 'object') return ep.number ?? ep.episode ?? null;
  const parsed = Number.parseInt(String(ep ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function episodeId(progress) {
  const ep = progress?.episode;
  if (typeof ep === 'string' && ep.trim()) return ep.trim();
  if (ep && typeof ep === 'object') return ep.id || ep.episodeId || null;
  return null;
}

function progressPercent(number, total) {
  if (number === null || number === undefined || total === null || total === undefined) return null;
  const current = Number(number);
  const overall = Number(total);
  if (!Number.isFinite(current) || !Number.isFinite(overall) || overall <= 0) return null;
  return Math.round(Math.max(0, Math.min(100, (current / overall) * 100)));
}

function clockLong(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const rest = String(value % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}`
    : `${minutes}:${rest}`;
}

function anilistCoverSrcset(url) {
  if (typeof url !== 'string' || !/^https:\/\/s4\.anilist\.co\//i.test(url)) return '';
  const variants = [];
  const add = (size, candidate) => {
    if (candidate && candidate !== url && !variants.some((v) => v.url === candidate)) variants.push({ size, url: candidate });
  };
  if (url.includes('/large/')) add('230w', url.replace('/large/', '/medium/'));
  if (url.includes('/medium/')) add('460w', url.replace('/medium/', '/large/'));
  if (url.includes('/small/')) add('230w', url.replace('/small/', '/medium/'));
  if (!variants.length) return '';
  const entries = [...variants.map((v) => `${esc(v.url)} ${v.size}`), `${esc(url)} ${url.includes('/medium/') ? '230w' : '460w'}`];
  return entries.join(', ');
}

function coverImage(url, { alt = '', width, height, sizes = '', loading = 'lazy' } = {}) {
  if (!url) return '';
  const srcset = anilistCoverSrcset(url);
  const srcsetAttr = srcset ? ` srcset="${srcset}" sizes="${esc(sizes || '72px')}"` : '';
  return `<img src="${esc(url)}" alt="${esc(alt)}"${srcsetAttr} width="${Number(width) || ''}" height="${Number(height) || ''}" loading="${esc(loading)}" decoding="async" onload="this.classList.add('is-loaded');this.closest('.image-shell')?.classList.remove('is-image-loading')" onerror="this.closest('.image-shell')?.classList.remove('is-image-loading');this.closest('.image-shell')?.classList.add('is-image-error')">`;
}

function progressDetail(progress, totalEpisodes) {
  const seconds = Math.max(0, Number(progress?.seconds) || 0);
  const duration = Math.max(0, Number(progress?.duration) || 0);
  const pctFromTime = duration > 0 ? Math.min(100, Math.max(0, Math.round((seconds / duration) * 100))) : null;
  const pctFromEp = progressPercent(progress?.episode, totalEpisodes);
  const pct = pctFromTime ?? pctFromEp;
  const remainingSeconds = duration > seconds ? duration - seconds : 0;
  const remaining = remainingSeconds > 0 ? `${clockLong(remainingSeconds)} left` : '';
  const pctLeft = pct !== null ? `${Math.max(0, 100 - pct)}% left` : '';
  return { pct, remaining, pctLeft, label: [remaining || pctLeft, pct !== null ? `${pct}%` : ''].filter(Boolean).join(' · ') };
}

function statusOptions(current) {
  return TABS.map((tab) => `<option value="${esc(tab.id)}"${tab.id === current ? ' selected' : ''}>${esc(tab.label)}</option>`).join('');
}

function rowMarkup(entry, index = 0) {
  const id = entry._id;
  const title = titleOf(entry);
  const cover = coverOf(entry);
  const total = totalOf(entry);
  const format = formatOf(entry);
  const year = yearOf(entry);
  const progress = getProgress(id);
  const number = episodeNumber(progress);
  const hasEpisodeId = Boolean(episodeId(progress));
  const percent = progressPercent(number, total);
  const detail = progressDetail(progress, total);
  const provider = progress.provider ? labelFor(progress.provider) : '';
  const audio = progress.audio ? String(progress.audio).toUpperCase() : '';
  const history = [provider, audio].filter(Boolean).join(' · ') || 'No watch history yet';
  const safeId = esc(String(id ?? ''));
  const revealDelay = Math.min(index, 10);
  const meterPct = detail.pct ?? percent;
  const meterStyle = `--meter-fill:${meterPct}%;--meter-delay:${revealDelay * 55}ms`;
  const episodeBadge = number !== null ? `EP ${number}${total ? `/${total}` : ''}` : '';

  return `
    <article class="library__row" data-entry="${safeId}" data-reveal data-reveal-delay="${revealDelay}">
      <a class="library__poster image-shell${cover ? ' is-image-loading' : ''}" href="/anime/${encodeURIComponent(String(id ?? ''))}" data-link aria-label="Open ${esc(title)}${episodeBadge ? `, ${esc(episodeBadge)}` : ''}">
        ${cover
          ? coverImage(cover, { alt: '', width: 72, height: 108, sizes: '72px' })
          : `<span class="library__poster-fallback" aria-hidden="true">${esc(title.slice(0, 1))}</span>`}
        ${episodeBadge ? `<span class="library__poster-badge mono" aria-label="Progress ${esc(episodeBadge)}${detail.label ? `, ${esc(detail.label)}` : ''}" title="${esc(detail.label || episodeBadge)}">${esc(episodeBadge)}</span>` : ''}
      </a>
      <div class="library__info">
        <div class="library__info-top">
          <a class="library__title" href="/anime/${encodeURIComponent(String(id ?? ''))}" data-link>${esc(title)}</a>
          <span class="library__status-pill">${esc(statusLabel(entry.status))}</span>
        </div>
        <div class="library__meta">
          ${format ? `<span class="library__tag">${esc(format)}</span>` : ''}
          ${year ? `<span class="muted mono">${esc(year)}</span>` : ''}
          <span class="library__progress mono">ep ${number ?? '—'}/${total ?? '?'}</span>
          ${detail.label ? `<span class="library__progress-detail muted" title="${esc(detail.label)}">${esc(detail.label)}</span>` : ''}
          <span class="muted">${esc(history)}</span>
        </div>
        ${meterPct !== null ? `<div class="library__meter" role="progressbar" aria-label="Watch progress for ${esc(title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${meterPct}" style="${meterStyle}"><span></span></div>` : ''}
      </div>
      <div class="library__actions">
        <button type="button" class="btn btn--primary btn--small" data-action="resume" data-id="${safeId}">${hasEpisodeId ? 'Resume' : 'Open title'}</button>
        <label class="sr-only" for="library-status-${safeId}">Status for ${esc(title)}</label>
        <select class="select select--small" id="library-status-${safeId}" data-action="status" data-id="${safeId}">
          ${statusOptions(entry.status)}
        </select>
        <button type="button" class="btn btn--ghost btn--small library__remove" data-action="remove" data-id="${safeId}" aria-label="Remove ${esc(title)} from library">Remove</button>
      </div>
    </article>`;
}

export function renderLibrary(container, params = {}) {
  let activeTab = 'watching';
  let destroyed = false;
  let unsubscribe = () => {};
  const timers = new Set();
  let indicator = { x: null, w: null };
  let indicatorFrame = 0;
  let resizeFrame = 0;

  function positionTabIndicator(animate = false) {
    if (destroyed) return;
    const tabs = container.querySelector('.library__tabs');
    const activeEl = tabs?.querySelector(`[data-tab="${activeTab}"]`);
    const bar = tabs?.querySelector('.library__tab-indicator');
    if (!tabs || !activeEl || !bar) return;
    const x = activeEl.offsetLeft;
    const w = activeEl.offsetWidth;
    if (!w) return;

    const previous = indicator;
    if (animate && previous.x !== null && previous.w !== null && (previous.x !== x || previous.w !== w)) {
      bar.style.setProperty('--tab-x', `${previous.x}px`);
      bar.style.setProperty('--tab-w', `${previous.w}px`);
      bar.classList.remove('is-sliding');
      // Flush the start position so the transition has a real origin.
      void bar.offsetWidth;
    } else {
      bar.classList.remove('is-sliding');
    }

    const apply = () => {
      if (destroyed || !bar.isConnected) return;
      bar.classList.add('is-sliding');
      bar.style.setProperty('--tab-x', `${x}px`);
      bar.style.setProperty('--tab-w', `${w}px`);
    };
    if (animate) {
      if (indicatorFrame) cancelAnimationFrame(indicatorFrame);
      indicatorFrame = requestAnimationFrame(apply);
    } else {
      apply();
    }
    indicator = { x, w };
  }

  function handleResize() {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => positionTabIndicator(false));
  }

  function render(animateIndicator = false) {
    if (destroyed) return;
    let entries = normalizeList(store.getWatchlist());
    const prefs = store.getSettings() || {};
    const isAdultEntry = (entry) => entry?._media?.isAdult === true || entry?.isAdult === true;
    if (prefs.adultMode === true) entries = entries.filter(isAdultEntry);
    else if (prefs.hideMature === true) entries = entries.filter((entry) => !isAdultEntry(entry));
    const counts = TABS.reduce((acc, tab) => {
      acc[tab.id] = entries.filter((entry) => entry.status === tab.id).length;
      return acc;
    }, {});
    const inProgress = entries.filter((entry) => {
      const number = episodeNumber(getProgress(entry._id));
      return Number.isFinite(number) && number > 0;
    }).length;
    const visible = entries
      .filter((entry) => entry.status === activeTab)
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    const active = TABS.find((tab) => tab.id === activeTab);

    container.innerHTML = `
      <div class="page library">
        <header class="manage-hero library__hero">
          <div class="manage-hero__copy">
            <p class="manage-eyebrow">Collection</p>
            <h1 class="section__title">My library</h1>
            <p class="section__meta">Continue watching, plan ahead, and keep your history in one place.</p>
          </div>
          <div class="library__tools" role="group" aria-label="Library backup">
            <button type="button" class="btn btn--ghost btn--small" data-action="export">Export JSON</button>
            <button type="button" class="btn btn--ghost btn--small" data-action="import">Import JSON</button>
            <input type="file" class="sr-only library__file" accept="application/json,.json" data-action="import-file" aria-label="Import library JSON file" tabindex="-1">
          </div>
        </header>

        <section class="library__stats" aria-label="Library summary">
          <div class="library__stat">
            <span class="library__stat-label">Saved titles</span>
            <strong class="library__stat-value mono">${entries.length}</strong>
          </div>
          <div class="library__stat">
            <span class="library__stat-label">Watching now</span>
            <strong class="library__stat-value mono">${counts.watching}</strong>
          </div>
          <div class="library__stat">
            <span class="library__stat-label">In progress</span>
            <strong class="library__stat-value mono">${inProgress}</strong>
          </div>
        </section>

        <div class="library__tabs" role="tablist" aria-label="Library status">
          <span class="library__tab-indicator" aria-hidden="true"></span>
          ${TABS.map((tab) => `
            <button type="button" class="chip library__tab${tab.id === activeTab ? ' chip--active' : ''}" role="tab" id="library-tab-${tab.id}"
              aria-controls="library-panel" aria-selected="${tab.id === activeTab}"
              tabindex="${tab.id === activeTab ? '0' : '-1'}" data-action="tab" data-tab="${tab.id}">
              <span>${esc(tab.label)}</span><span class="library__count">${counts[tab.id]}</span>
            </button>`).join('')}
        </div>

        <div class="library__panel" id="library-panel" role="tabpanel" aria-labelledby="library-tab-${activeTab}">
          ${visible.length
            ? `<div class="library__rows">${visible.map(rowMarkup).join('')}</div>`
            : `<div class="empty-state library__empty" data-reveal>
                 <p class="empty-state__title">${esc(active.label)} is clear</p>
                 <p class="empty-state__text">${esc(active.empty)}</p>
                 <div class="empty-state__actions"><a class="btn btn--primary btn--small" href="/" data-link>Browse anime</a></div>
               </div>`}
        </div>
      </div>`;

    positionTabIndicator(animateIndicator);
    window.AnivexaMotion?.observeReveals?.(container);
  }

  function resume(id) {
    const entry = normalizeList(store.getWatchlist()).find((item) => String(item._id) === String(id));
    if (!entry) return;
    const progress = getProgress(entry._id);
    const epId = episodeId(progress);
    if (!epId) {
      navigate(`/anime/${encodeURIComponent(String(entry._id))}`);
      return;
    }
    const query = new URLSearchParams();
    query.set('ep', epId);
    if (progress.provider) query.set('provider', String(progress.provider));
    if (progress.audio) query.set('audio', String(progress.audio));
    navigate(`/watch/${encodeURIComponent(String(entry._id))}?${query.toString()}`);
  }

  function exportJson() {
    try {
      const json = store.exportData();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `anivexa-library-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      const timer = setTimeout(() => {
        URL.revokeObjectURL(url);
        timers.delete(timer);
      }, 1000);
      timers.add(timer);
      toast('Library exported as JSON.', { type: 'success' });
    } catch (error) {
      toast(`Export failed: ${error?.message || 'unknown error'}`, { type: 'error' });
    }
  }

  function readImport(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        store.importData(String(reader.result ?? ''));
        toast('Library imported.', { type: 'success' });
      } catch (error) {
        toast(`Import failed: ${error?.message || 'invalid JSON'}`, { type: 'error' });
      }
    };
    reader.onerror = () => toast('Could not read that file.', { type: 'error' });
    reader.readAsText(file);
  }

  function handleClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target || !container.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'tab') {
      activeTab = target.dataset.tab || 'watching';
      render(true);
      const next = container.querySelector(`[data-tab="${activeTab}"]`);
      next?.focus();
    } else if (action === 'resume') {
      resume(target.dataset.id);
    } else if (action === 'remove') {
      store.removeFromWatchlist(target.dataset.id);
      toast('Removed from your library.', { type: 'info' });
    } else if (action === 'export') {
      exportJson();
    } else if (action === 'import') {
      const input = container.querySelector('[data-action="import-file"]');
      if (input) {
        input.value = '';
        input.click();
      }
    }
  }

  function handleChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    if (target.dataset.action === 'import-file') {
      const file = target.files?.[0];
      if (file) readImport(file);
      return;
    }
    if (target.dataset.action === 'status') {
      const entry = normalizeList(store.getWatchlist()).find((item) => String(item._id) === String(target.dataset.id));
      if (entry) store.setWatchlistStatus(entry._media, target.value);
    }
  }

  function handleKeydown(event) {
    const target = event.target instanceof Element ? event.target.closest('[role="tab"][data-action="tab"]') : null;
    if (!target) return;
    const index = TABS.findIndex((tab) => tab.id === target.dataset.tab);
    let nextIndex = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    activeTab = TABS[nextIndex].id;
    render(true);
    container.querySelector(`[data-tab="${activeTab}"]`)?.focus();
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('change', handleChange);
  container.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', handleResize, { passive: true });
  unsubscribe = store.subscribe(() => render());
  render();

  return {
    destroy() {
      destroyed = true;
      container.removeEventListener('click', handleClick);
      container.removeEventListener('change', handleChange);
      container.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('resize', handleResize);
      if (indicatorFrame) cancelAnimationFrame(indicatorFrame);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      unsubscribe();
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    },
  };
}
