// Search page: query + facets, active filters, result count, pagination and explicit error states.
import * as api from '../api.js';
import * as store from '../store.js';
import { FORMATS, GENRES } from '../config.js';
import { debounce } from '../utils.js';

const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Shortcuts into the same AniList genre facet; never presented as catalog data.
const QUICK_GENRES = ['Action', 'Fantasy', 'Romance', 'Sci-Fi', 'Drama', 'Comedy'];

const STATUSES = [
  ['RELEASING', 'Releasing'], ['FINISHED', 'Finished'], ['NOT_YET_RELEASED', 'Not yet released'],
  ['CANCELLED', 'Cancelled'], ['HIATUS', 'Hiatus'],
];

const SORTS = [
  ['TRENDING_DESC', 'Trending'], ['POPULARITY_DESC', 'Popularity'], ['SCORE_DESC', 'Score'],
  ['START_DATE_DESC', 'Newest'], ['TITLE_ROMAJI', 'Title (A–Z)'],
];

const PER_PAGE = 20;

function titleOf(media) {
  return media?.title?.english || media?.title?.romaji || media?.title?.native || 'Untitled';
}

function posterOf(media) {
  return media?.coverImage?.extraLarge || media?.coverImage?.large || '';
}

function metaOf(media) {
  const parts = [];
  if (media?.format) parts.push(String(media.format).replace(/_/g, ' '));
  if (media?.startDate?.year) parts.push(String(media.startDate.year));
  return parts.join(' · ');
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

function coverImage(url, { alt = '', width, height, sizes = '', loading = 'lazy', fetchpriority = '', className = '' } = {}) {
  if (!url) return '';
  const srcset = anilistCoverSrcset(url);
  const srcsetAttr = srcset ? ` srcset="${srcset}" sizes="${esc(sizes || '230px')}"` : '';
  const cls = className ? ` class="${esc(className)}"` : '';
  const priority = fetchpriority ? ` fetchpriority="${esc(fetchpriority)}"` : '';
  return `<img${cls} src="${esc(url)}" alt="${esc(alt)}"${srcsetAttr} width="${Number(width) || ''}" height="${Number(height) || ''}" loading="${esc(loading)}" decoding="async"${priority} onload="this.classList.add('is-loaded');this.closest('.image-shell')?.classList.remove('is-image-loading')" onerror="this.closest('.image-shell')?.classList.remove('is-image-loading');this.closest('.image-shell')?.classList.add('is-image-error')">`;
}

function progressResume(progress, { totalEpisodes } = {}) {
  const seconds = Math.max(0, Number(progress?.seconds) || 0);
  const duration = Math.max(0, Number(progress?.duration) || 0);
  const episode = Number.parseInt(String(progress?.episode ?? ''), 10);
  const hasEpisode = Number.isFinite(episode) && episode > 0;
  const total = Number(totalEpisodes);
  const pct = duration > 0 ? Math.min(100, Math.max(0, Math.round((seconds / duration) * 100))) : 0;
  const remainingSeconds = duration > seconds ? duration - seconds : 0;
  const remaining = remainingSeconds > 0 ? `${clockLong(remainingSeconds)} left` : '';
  const pctLeft = duration > 0 ? `${Math.max(0, 100 - pct)}% left` : '';
  return { seconds, duration, episode, hasEpisode, pct, remaining, pctLeft };
}

function option(value, label, selected) {
  return `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
}

function skeletonCards(count) {
  return Array.from({ length: count }, () => `
    <div class="skeleton-card" aria-hidden="true">
      <div class="skeleton skeleton-card__art"></div>
      <div class="skeleton skeleton-card__line"></div>
      <div class="skeleton skeleton-card__line skeleton-card__line--short"></div>
    </div>`).join('');
}

export function renderSearch(container, { route } = {}) {
  let destroyed = false;
  let requestId = 0;
  let retryTimer = null;
  let cooldownTimer = null;
  let cooldownEnds = 0;

  const query = route?.query || {};
  const state = {
    q: query.q || '',
    genre: query.genre || '',
    year: query.year || '',
    format: query.format || '',
    status: query.status || '',
    sort: query.sort || 'TRENDING_DESC',
    page: Math.max(1, Number(query.page) || 1),
  };

  container.innerHTML = `
    <div class="page search-page">
      <header class="search-head">
        <div>
          <span class="page-eyebrow">AniList catalog</span>
          <h1 class="search-head__title">Search anime</h1>
          <p class="search-head__sub muted">Filter by genre, year, format and status.</p>
        </div>
      </header>

      <div class="search-toolbar">
        <div class="search-toolbar__row">
          <div class="search-input-wrap">
            <label class="sr-only" for="search-query">Search anime</label>
            <input id="search-query" class="input search-input" type="search" autocomplete="off"
                   placeholder="Search by title…" value="${esc(state.q)}">
            ${state.q ? '<button type="button" class="btn btn--icon search-clear" data-action="clear-q" aria-label="Clear search">×</button>' : ''}
          </div>
          <div class="search-filters" role="group" aria-label="Search filters">
            <label class="search-field">
              <span class="search-field__label">Genre</span>
              <select class="select" data-filter="genre">${option('', 'All genres', !state.genre)}${GENRES.map((g) => option(g, g, state.genre === g)).join('')}</select>
            </label>
            <label class="search-field">
              <span class="search-field__label">Year</span>
              <select class="select" data-filter="year">${option('', 'Any year', !state.year)}${Array.from({ length: new Date().getFullYear() - 1959 }, (_, i) => String(new Date().getFullYear() - i)).map((y) => option(y, y, state.year === y)).join('')}</select>
            </label>
            <label class="search-field">
              <span class="search-field__label">Format</span>
              <select class="select" data-filter="format">${option('', 'Any format', !state.format)}${FORMATS.map(([v, l]) => option(v, l, state.format === v)).join('')}</select>
            </label>
            <label class="search-field">
              <span class="search-field__label">Status</span>
              <select class="select" data-filter="status">${option('', 'Any status', !state.status)}${STATUSES.map(([v, l]) => option(v, l, state.status === v)).join('')}</select>
            </label>
            <label class="search-field">
              <span class="search-field__label">Sort</span>
              <select class="select" data-filter="sort">${SORTS.map(([v, l]) => option(v, l, state.sort === v)).join('')}</select>
            </label>
          </div>
        </div>
        <div class="search-quick" role="group" aria-label="Quick genre filters">
          <span class="search-quick__label">Popular genres</span>
          ${QUICK_GENRES.map((g) => `<button type="button" class="chip quick-genre${state.genre === g ? ' chip--active' : ''}" data-action="quick-genre" data-genre="${esc(g)}" aria-pressed="${state.genre === g}">${esc(g)}</button>`).join('')}
        </div>
      </div>

      <div class="search-active-filters" data-slot="active-filters" aria-label="Active filters"></div>

      <div class="search-result-head">
        <div class="search-result-heading">
          <span class="page-eyebrow">Results</span>
          <span class="search-count" data-slot="count" aria-live="polite">Searching…</span>
        </div>
        <span class="search-page-info muted" data-slot="page-info"></span>
      </div>

      <div class="search-results" data-slot="results"><div class="search-grid av-stagger">${skeletonCards(12)}</div></div>
      <nav class="pagination" data-slot="pagination" aria-label="Result pages"></nav>
    </div>`;

  const root = container.firstElementChild;
  const slot = (name) => root.querySelector(`[data-slot="${name}"]`);
  const input = root.querySelector('#search-query');
  const observe = (scope = root) => window.AnivexaMotion?.observeReveals?.(scope);

  const labels = {
    q: 'Search', genre: 'Genre', year: 'Year', format: 'Format', status: 'Status',
  };

  function labelFor(key, value) {
    if (key === 'format') return FORMATS.find(([v]) => v === value)?.[1] || value;
    if (key === 'status') return STATUSES.find(([v]) => v === value)?.[1] || value;
    if (key === 'sort') return SORTS.find(([v]) => v === value)?.[1] || value;
    return value;
  }

  function syncQuickGenres() {
    root.querySelectorAll('.quick-genre').forEach((chip) => {
      const active = chip.dataset.genre === state.genre;
      chip.classList.toggle('chip--active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
  }

  function renderActiveFilters() {
    syncQuickGenres();
    const chips = [];
    if (state.q) chips.push(['q', `Search: ${state.q}`]);
    for (const key of ['genre', 'year', 'format', 'status']) {
      if (state[key]) chips.push([key, `${labels[key]}: ${labelFor(key, state[key])}`]);
    }
    const holder = slot('active-filters');
    if (!chips.length) {
      holder.innerHTML = '';
      return;
    }
    holder.innerHTML = `
      <span class="muted search-active-filters__label" data-reveal style="--reveal-delay:0ms">Active filters</span>
      ${chips.map(([key, label], index) => `<button type="button" class="chip chip--active filter-chip" data-action="clear-filter" data-filter="${esc(key)}" aria-label="Remove ${esc(label)} filter" data-reveal style="--reveal-delay:${(index + 1) * 55}ms">${esc(label)} <span aria-hidden="true">×</span></button>`).join('')}
      <span class="muted search-active-filters__count" data-reveal style="--reveal-delay:${(chips.length + 1) * 55}ms">${chips.length} applied</span>
      <button type="button" class="btn btn--ghost btn--small" data-action="clear-all" data-reveal style="--reveal-delay:${(chips.length + 2) * 55}ms">Clear all</button>`;
    observe(holder);
  }

  function syncUrl() {
    try {
      const params = new URLSearchParams();
      if (state.q) params.set('q', state.q);
      if (state.genre) params.set('genre', state.genre);
      if (state.year) params.set('year', state.year);
      if (state.format) params.set('format', state.format);
      if (state.status) params.set('status', state.status);
      if (state.sort && state.sort !== 'TRENDING_DESC') params.set('sort', state.sort);
      if (state.page > 1) params.set('page', String(state.page));
      const suffix = params.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${suffix ? `?${suffix}` : ''}`);
    } catch {
      // URL sync is best-effort; results still work without it.
    }
  }

  function buildParams() {
    const params = { page: state.page, perPage: PER_PAGE, sort: state.sort };
    if (state.q) params.search = state.q;
    if (state.genre) params.genre = state.genre;
    if (state.year) params.year = Number(state.year);
    if (state.format) params.format = state.format;
    if (state.status) params.status = state.status;
    return params;
  }

  function mediaCard(media, index = 0) {
    const poster = posterOf(media);
    const score = Number(media?.averageScore);
    const format = media?.format ? String(media.format).replace(/_/g, ' ') : '';
    const progress = store.getProgress(media?.id);
    const resume = progressResume(progress, { totalEpisodes: media?.episodes });
    const episodeLabel = resume.hasEpisode
      ? `EP ${resume.episode}${Number(media?.episodes) > 0 ? `/${Number(media.episodes)}` : ''}`
      : '';
    const progressDetail = resume.hasEpisode ? [resume.remaining || resume.pctLeft, resume.pct > 0 ? `${resume.pct}%` : ''].filter(Boolean).join(' · ') : '';
    const step = Math.min(index, 12);
    return `
      <article class="search-result" data-reveal style="--reveal-delay:${step * 55}ms">
        <a class="media-card search-card" data-link href="/anime/${encodeURIComponent(media.id)}" aria-label="${esc(titleOf(media))}${episodeLabel ? `, ${esc(episodeLabel)}${progressDetail ? `, ${esc(progressDetail)}` : ''}` : ''}">
          <div class="media-card__poster image-shell${poster ? ' is-image-loading' : ''}" data-morph-source>
            ${poster ? coverImage(poster, { alt: '', width: 230, height: 345, sizes: '(max-width: 760px) 82px, 158px' }) : '<div class="media-card__noart" aria-hidden="true">No art</div>'}
            ${format ? `<span class="media-card__flag">${esc(format)}</span>` : ''}
            ${episodeLabel ? `<span class="media-card__progress" aria-label="Progress ${esc(episodeLabel)}${progressDetail ? `, ${esc(progressDetail)}` : ''}" title="${esc(progressDetail || episodeLabel)}">${esc(episodeLabel)}</span>` : ''}
          </div>
          <div class="media-card__body">
            <div class="media-card__title">${esc(titleOf(media))}</div>
            <div class="media-card__meta">${esc(metaOf(media))}</div>
            ${progressDetail ? `<div class="media-card__progress-detail" title="${esc(progressDetail)}">${esc(progressDetail)}</div>` : ''}
            ${media?.description ? `<p class="search-card__desc">${esc(String(media.description).replace(/<[^>]*>/g, '').slice(0, 140))}</p>` : ''}
          </div>
          ${Number.isFinite(score) && score > 0 ? `<div class="media-card__score">${Math.round(score)}%</div>` : ''}
        </a>
      </article>`;
  }

  function stateBlock(title, message, body = '', eyebrow = 'Search') {
    return `
      <div class="view-state search-state" data-reveal style="--reveal-delay:0ms">
        <span class="view-state__eyebrow">${esc(eyebrow)}</span>
        <div class="view-state__title">${esc(title)}</div>
        <p class="view-state__text">${esc(message)}</p>
        ${body}
      </div>`;
  }

  function renderPagination(pageInfo) {
    const last = Number(pageInfo?.lastPage) || 1;
    const current = Math.max(1, Number(pageInfo?.currentPage) || state.page);
    if (last <= 1) {
      slot('pagination').innerHTML = '';
      return;
    }
    const pages = new Set([1, last, current, current - 1, current + 1]);
    const list = [...pages].filter((p) => p >= 1 && p <= last).sort((a, b) => a - b);
    let html = '';
    let previous = 0;
    for (const page of list) {
      if (page - previous > 1) html += '<span class="pagination__gap" aria-hidden="true">…</span>';
      html += `<button type="button" class="pagination__page${page === current ? ' is-current' : ''}" data-action="page" data-page="${page}" aria-label="Page ${page}"${page === current ? ' aria-current="page"' : ''} data-reveal style="--reveal-delay:${Math.min(page, 8) * 55}ms">${page}</button>`;
      previous = page;
    }
    const holder = slot('pagination');
    holder.innerHTML = `
      <button type="button" class="btn btn--ghost btn--small" data-action="page" data-page="${current - 1}"${current <= 1 ? ' disabled' : ''}>Previous</button>
      <div class="pagination__pages">${html}</div>
      <button type="button" class="btn btn--ghost btn--small" data-action="page" data-page="${current + 1}"${current >= last ? ' disabled' : ''}>Next</button>`;
    observe(holder);
  }

  function renderResults(media, pageInfo) {
    const count = Number(pageInfo?.total) || media.length;
    const perPage = Number(pageInfo?.perPage) || PER_PAGE;
    const current = Math.max(1, Number(pageInfo?.currentPage) || state.page);
    const from = (current - 1) * perPage + 1;
    const to = Math.min(count, from + media.length - 1);
    slot('count').textContent = count ? `${count.toLocaleString()} result${count === 1 ? '' : 's'}` : 'No results';
    slot('page-info').textContent = count && media.length ? `Showing ${from}–${to}` : '';
    const holder = slot('results');
    if (!media.length) {
      holder.innerHTML = stateBlock(
        'No matching anime',
        'Try a broader query, a different year, or remove a filter.',
        '<button type="button" class="btn btn--ghost" data-action="clear-all">Clear all filters</button>',
        'No results'
      );
      slot('pagination').innerHTML = '';
      observe(holder);
      return;
    }
    holder.innerHTML = `<div class="search-grid av-stagger">${media.map((item, index) => mediaCard(item, index)).join('')}</div>`;
    renderPagination(pageInfo);
    observe(holder);
  }

  function renderError(err) {
    if (destroyed) return;
    const message = String(err?.message || err || '');
    const rateLimited = /429|rate.?limit|too many requests/i.test(message);
    slot('count').textContent = '';
    slot('page-info').textContent = '';
    slot('pagination').innerHTML = '';
    if (rateLimited) {
      cooldownEnds = Date.now() + 10000;
      let remaining = 10;
      slot('results').innerHTML = stateBlock(
        'AniList is rate-limiting requests',
        'Too many searches in a short time. Wait a few seconds and retry.',
        '<button type="button" class="btn btn--primary retry-btn" data-action="retry" disabled>Retry in 10s</button>',
        'Please slow down'
      );
      observe(slot('results'));
      clearInterval(cooldownTimer);
      cooldownTimer = setInterval(() => {
        remaining = Math.max(0, Math.ceil((cooldownEnds - Date.now()) / 1000));
        const button = slot('results').querySelector('.retry-btn');
        if (!button) {
          clearInterval(cooldownTimer);
          cooldownTimer = null;
          return;
        }
        if (remaining === 0) {
          button.disabled = false;
          button.textContent = 'Retry';
          clearInterval(cooldownTimer);
          cooldownTimer = null;
        } else {
          button.textContent = `Retry in ${remaining}s`;
        }
      }, 250);
      return;
    }
    slot('results').innerHTML = stateBlock(
      "Couldn't reach AniList",
      message || 'Check your connection and try again.',
      '<button type="button" class="btn btn--primary" data-action="retry">Retry search</button>',
      'Connection issue'
    );
    observe(slot('results'));
  }

  async function load() {
    const ticket = ++requestId;
    slot('count').textContent = 'Searching…';
    slot('page-info').textContent = '';
    slot('pagination').innerHTML = '';
    slot('results').innerHTML = `<p class="loading-note">Looking up titles…</p>${skeletonCards(12)}`;
    try {
      const result = await api.searchAnime(buildParams());
      if (destroyed || ticket !== requestId) return;
      renderResults(result?.media || [], result?.pageInfo || {});
    } catch (err) {
      if (destroyed || ticket !== requestId) return;
      renderError(err);
    }
  }

  function update() {
    renderActiveFilters();
    syncUrl();
    load();
  }

  const onQueryInput = debounce(() => {
    if (destroyed) return;
    const value = input.value.trim();
    if (value === state.q) return;
    state.q = value;
    state.page = 1;
    const clear = root.querySelector('.search-clear');
    if (value && !clear) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn--icon search-clear';
      button.dataset.action = 'clear-q';
      button.setAttribute('aria-label', 'Clear search');
      button.textContent = '×';
      input.insertAdjacentElement('afterend', button);
    } else if (!value && clear) {
      clear.remove();
    }
    update();
  }, 350);

  function onClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'clear-q') {
      input.value = '';
      state.q = '';
      state.page = 1;
      target.remove();
      update();
      input.focus();
      return;
    }
    if (action === 'quick-genre') {
      const genre = target.dataset.genre || '';
      state.genre = state.genre === genre ? '' : genre;
      state.page = 1;
      const control = root.querySelector('[data-filter="genre"]');
      if (control) control.value = state.genre;
      update();
      return;
    }
    if (action === 'clear-filter') {
      const key = target.dataset.filter;
      state[key] = '';
      state.page = 1;
      if (key === 'q') input.value = '';
      const control = root.querySelector(`[data-filter="${key}"]`);
      if (control) control.value = '';
      root.querySelector('.search-clear')?.remove();
      update();
      return;
    }
    if (action === 'clear-all') {
      state.q = '';
      state.genre = '';
      state.year = '';
      state.format = '';
      state.status = '';
      state.sort = 'TRENDING_DESC';
      state.page = 1;
      input.value = '';
      root.querySelector('.search-clear')?.remove();
      root.querySelectorAll('[data-filter]').forEach((control) => {
        control.value = control.dataset.filter === 'sort' ? 'TRENDING_DESC' : '';
      });
      update();
      return;
    }
    if (action === 'page') {
      const page = Number(target.dataset.page);
      if (!Number.isFinite(page) || page < 1 || page === state.page || target.disabled) return;
      state.page = page;
      update();
      root.scrollIntoView({
        behavior: window.AnivexaMotion?.motionEnabled?.() ? 'smooth' : 'auto',
        block: 'start',
      });
      return;
    }
    if (action === 'retry') load();
  }

  function onChange(event) {
    const key = event.target?.dataset?.filter;
    if (!key || !(key in state)) return;
    state[key] = event.target.value;
    state.page = 1;
    update();
  }

  root.addEventListener('click', onClick);
  root.addEventListener('input', onQueryInput);
  root.addEventListener('change', onChange);

  renderActiveFilters();
  load();
  observe(root);

  return {
    destroy() {
      destroyed = true;
      requestId++;
      root.removeEventListener('click', onClick);
      root.removeEventListener('input', onQueryInput);
      root.removeEventListener('change', onChange);
      onQueryInput.cancel?.();
      clearTimeout(retryTimer);
      retryTimer = null;
      clearInterval(cooldownTimer);
      cooldownTimer = null;
    },
  };
}
