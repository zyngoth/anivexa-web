// Title detail page: hero, resume, watchlist, cross-platform IDs, provider matrix and episode rail.
import * as api from '../api.js';
import * as store from '../store.js';
import { getSettings } from '../store.js';
import { navigate } from '../router.js';
import { isNumericId } from '../utils.js';
import { toast } from '../components/toast.js';
import { mountProviderMatrix } from '../components/providerMatrix.js';
import { mountEpisodeRail } from '../components/episodeRail.js';

const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const ID_FIELDS = [
  ['AniList', 'aniId', 'https://anilist.co/anime/%s'],
  ['MyAnimeList', 'malId', 'https://myanimelist.net/anime/%s'],
  ['AniDB', 'anidbId', 'https://anidb.net/anime/%s'],
  ['Kitsu', 'kitsuId', 'https://kitsu.io/anime/%s'],
  ['Anime Planet', 'animePlanetId', 'https://www.anime-planet.com/anime/%s'],
  ['IMDb', 'imdbId', 'https://www.imdb.com/title/%s/'],
  ['TMDB', 'themoviedbId', 'https://www.themoviedb.org/tv/%s'],
  ['TVDB', 'thetvdbId', 'https://thetvdb.com/series/%s'],
  ['Anime News Network', 'annId', 'https://www.animenewsnetwork.com/encyclopedia/anime.php?id=%s'],
  ['LiveChart', 'livechartId', 'https://www.livechart.me/anime/%s'],
  ['AniSearch', 'anisearchId', 'https://www.anisearch.com/anime/%s'],
  ['Simkl', 'simklId', 'https://simkl.com/anime/%s'],
];

const WATCHLIST_LABELS = {
  watching: 'Watching', planning: 'Planning', completed: 'Completed', dropped: 'Dropped',
};

function titleOf(media) {
  return media?.title?.english || media?.title?.romaji || media?.title?.native || 'Untitled';
}

function clock(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(value / 60);
  const rest = String(value % 60).padStart(2, '0');
  return `${minutes}:${rest}`;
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

function coverImage(url, { alt = '', width, height, sizes = '', loading = 'eager', fetchpriority = '' } = {}) {
  if (!url) return '';
  const srcset = anilistCoverSrcset(url);
  const srcsetAttr = srcset ? ` srcset="${srcset}" sizes="${esc(sizes || '186px')}"` : '';
  const priority = fetchpriority ? ` fetchpriority="${esc(fetchpriority)}"` : '';
  return `<img src="${esc(url)}" alt="${esc(alt)}"${srcsetAttr} width="${Number(width) || ''}" height="${Number(height) || ''}" loading="${esc(loading)}" decoding="async"${priority} onload="this.classList.add('is-loaded');this.closest('.image-shell')?.classList.remove('is-image-loading')" onerror="this.closest('.image-shell')?.classList.remove('is-image-loading');this.closest('.image-shell')?.classList.add('is-image-error')">`;
}

function plainText(html) {
  // A template's content is an inert fragment: upstream markup is parsed but no
  // scripts, image loads or inline event handlers can run. Only text is kept.
  const template = document.createElement('template');
  template.innerHTML = String(html ?? '');
  const fragment = template.content;
  fragment.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return (fragment.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

function stateBlock(title, message, action = '', eyebrow = 'Notice') {
  return `
    <div class="view-state" data-reveal style="--reveal-delay:0ms">
      <span class="view-state__eyebrow">${esc(eyebrow)}</span>
      <div class="view-state__title">${esc(title)}</div>
      <p class="view-state__text">${esc(message)}</p>
      ${action}
    </div>`;
}

function heroSkeleton(note) {
  return `
    <div class="title-hero title-hero--loading" aria-busy="true">
      <div class="skeleton title-hero__banner" aria-hidden="true"></div>
      <div class="title-hero__content">
        <div class="skeleton title-hero__poster" aria-hidden="true"></div>
        <div class="title-hero__info">
          <div class="skeleton skeleton--title" aria-hidden="true"></div>
          <div class="skeleton skeleton--line" aria-hidden="true"></div>
          <div class="skeleton skeleton--line" aria-hidden="true"></div>
        </div>
      </div>
    </div>
    <p class="loading-note">${esc(note)}</p>`;
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(String(value));
    return true;
  } catch {
    // Fall back for non-secure contexts.
  }
  try {
    const area = document.createElement('textarea');
    area.value = String(value);
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function renderTitle(container, { id: rawId } = {}) {
  const id = String(rawId ?? '');
  const valid = /^\d+$/.test(id) && isNumericId(id);

  container.innerHTML = '<div class="page title-page" data-slot="root"></div>';
  const root = container.firstElementChild;
  const observe = (scope = root) => window.AnivexaMotion?.observeReveals?.(scope);

  let destroyed = false;
  let generation = 0;
  let media = null;
  let matrix = null;
  let rail = null;
  let latestSelection = null;

  if (!valid) {
    root.innerHTML = stateBlock(
      'That title link is not valid',
      'Title links need a numeric AniList ID. Try searching instead.',
      '<a class="btn btn--ghost" data-link href="/search">Search anime</a>',
      'Invalid link'
    );
    observe(root);
    return { destroy() {} };
  }

  root.innerHTML = heroSkeleton('Loading title details from AniList…');
  observe(root);

  function renderShell() {
    const poster = media?.coverImage?.extraLarge || media?.coverImage?.large || '';
    const banner = media?.bannerImage || '';
    // Fall back to the real cover art (blurred) when AniList has no banner.
    const heroArt = banner || poster;
    const english = media?.title?.english;
    const romaji = media?.title?.romaji;
    const native = media?.title?.native;
    const description = plainText(media?.description);
    const score = Number(media?.averageScore);
    const status = String(media?.status || '').toLowerCase().replace(/_/g, ' ');
    const metaParts = [
      media?.format ? String(media.format).replace(/_/g, ' ') : null,
      media?.episodes ? `${media.episodes} eps` : null,
      status || null,
      Number.isFinite(score) && score > 0 ? `${score}%` : null,
      media?.startDate?.year ? String(media.startDate.year) : null,
    ].filter(Boolean);
    const currentStatus = store.getWatchlistStatus?.(id) || '';
    let hideMature = false;
    let adultMode = false;
    try {
      const prefs = getSettings() || {};
      hideMature = prefs.hideMature === true;
      adultMode = prefs.adultMode === true;
    } catch {
      hideMature = false;
    }
    const adultWarning = media?.isAdult === true && hideMature && !adultMode
      ? '<p class="badge badge--warn" role="note"><span aria-hidden="true">⚠</span> Adult content · hidden from catalog results by your settings</p>'
      : '';

    root.innerHTML = `
      <section class="title-hero">
        ${heroArt
          ? `<div class="title-banner${banner ? '' : ' title-banner--poster'}" style="background-image:url(&quot;${esc(heroArt)}&quot;);--reveal-delay:0ms" data-reveal aria-hidden="true"></div>`
          : '<div class="title-banner title-banner--none" style="--reveal-delay:0ms" data-reveal aria-hidden="true"></div>'}
        <div class="title-hero__scrim" aria-hidden="true"></div>
        <div class="title-hero__content">
          <div class="title-hero__poster image-shell${poster ? ' is-image-loading' : ''}" data-morph-target>
            ${poster ? coverImage(poster, { alt: `Cover art for ${titleOf(media)}`, width: 460, height: 690, sizes: '(max-width: 520px) 112px, (max-width: 760px) 138px, 186px', loading: 'eager', fetchpriority: 'high' }) : '<div class="media-card__noart" aria-hidden="true">No art</div>'}
          </div>
          <div class="title-hero__info">
            <span class="page-eyebrow" data-reveal style="--reveal-delay:80ms">Anime detail</span>
            <h1 class="title-name" data-reveal style="--reveal-delay:140ms">${esc(titleOf(media))}</h1>
            <div class="title-alt muted" data-reveal style="--reveal-delay:200ms">${esc([english && english !== titleOf(media) ? english : null, romaji && romaji !== titleOf(media) ? romaji : null, native].filter(Boolean).join(' · '))}</div>
            <div class="title-meta" data-reveal style="--reveal-delay:260ms">${metaParts.map((part) => `<span class="badge">${esc(part)}</span>`).join('')}</div>
            ${adultWarning ? `<div data-reveal style="--reveal-delay:320ms">${adultWarning}</div>` : ''}
            ${Array.isArray(media?.genres) && media.genres.length ? `<div class="title-genres" data-reveal style="--reveal-delay:360ms">${media.genres.map((genre) => `<span class="chip">${esc(genre)}</span>`).join('')}</div>` : ''}
            <div class="title-watch-cta" data-reveal style="--reveal-delay:390ms">
              <button type="button" class="btn btn--primary title-watch-btn" data-action="resume" data-slot="watch-cta">Watch Episode 1</button>
              <p class="title-resume-detail muted" data-slot="resume-detail" aria-live="polite"></p>
            </div>
            ${description ? `
              <div class="title-synopsis" data-slot="synopsis" data-reveal style="--reveal-delay:420ms">
                <span class="title-synopsis__label">Synopsis</span>
                <p id="title-synopsis-text">${esc(description)}</p>
                <button type="button" class="btn btn--ghost btn--small" data-action="toggle-synopsis" aria-controls="title-synopsis-text" aria-expanded="false">Read more</button>
              </div>` : '<p class="muted title-synopsis--empty" data-reveal style="--reveal-delay:420ms">No synopsis available.</p>'}
            <div class="title-actions" data-reveal style="--reveal-delay:480ms">
              <label class="title-watchlist">
                <span>List status</span>
                <select class="select" data-slot="watchlist" aria-label="Watchlist status">
                  <option value="">Not in list</option>
                  ${Object.entries(WATCHLIST_LABELS).map(([value, label]) => `<option value="${value}"${currentStatus === value ? ' selected' : ''}>${label}</option>`).join('')}
                </select>
              </label>
              ${media?.siteUrl ? `<a class="btn btn--ghost" data-link href="${esc(media.siteUrl)}" target="_blank" rel="noopener noreferrer">Open on AniList</a>` : ''}
            </div>
          </div>
        </div>
      </section>

      <section class="section ids-section" data-slot="ids-section" hidden>
        <div class="section__head">
          <div class="section__heading">
            <span class="section__eyebrow">Metadata</span>
            <h2 class="section__title">Cross-platform IDs</h2>
          </div>
          <span class="section__meta">Click to copy</span>
        </div>
        <div class="section__body"><div class="id-row" data-slot="ids"></div></div>
      </section>

      <section class="section provider-section">
        <div class="section__head">
          <div class="section__heading">
            <span class="section__eyebrow">Availability</span>
            <h2 class="section__title">Providers</h2>
          </div>
          <span class="section__meta">Compare availability before you play</span>
        </div>
        <div class="section__body" data-slot="matrix"></div>
      </section>

      <section class="section episode-section">
        <div class="section__head">
          <div class="section__heading">
            <span class="section__eyebrow">Playback</span>
            <h2 class="section__title">Episodes</h2>
          </div>
          <span class="section__meta" data-slot="episode-meta"></span>
        </div>
        <div class="section__body" data-slot="rail">
          <p class="muted">Waiting for provider results…</p>
        </div>
      </section>`;
    observe(root);
  }

  function renderIds(map) {
    const holder = root.querySelector('[data-slot="ids"]');
    const section = root.querySelector('[data-slot="ids-section"]');
    if (!holder || !section) return;
    const entries = ID_FIELDS
      .map(([label, key, template]) => {
        const value = map?.[key];
        if (value === null || value === undefined || value === '') return null;
        return { label, value: String(value), template };
      })
      .filter(Boolean);
    if (!entries.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    holder.innerHTML = entries.map(({ label, value, template }, index) => {
      const url = template.replace('%s', encodeURIComponent(value));
      const step = Math.min(index, 12);
      return `
        <div class="id-item" data-reveal style="--reveal-delay:${step * 55}ms">
          <button type="button" class="id-chip" data-action="copy-id" data-copy="${esc(value)}" data-label="${esc(label)}" title="Copy ${esc(label)} ID">
            <span class="id-chip__label">${esc(label)}</span>
            <span class="id-chip__value mono">${esc(value)}</span>
            <span class="id-chip__copy" aria-hidden="true">⧉</span>
          </button>
          <a class="id-chip__link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(label)} in a new tab">↗</a>
        </div>`;
    }).join('');
    observe(holder);
  }

  async function loadMap() {
    try {
      const result = await api.getMap(id);
      if (destroyed) return;
      const map = result?.mappings || result || {};
      renderIds(map);
    } catch {
      const section = root.querySelector('[data-slot="ids-section"]');
      if (section) section.hidden = true;
    }
  }

  function watchUrl(episode, provider, audio) {
    if (!episode?.id) return null;
    return `/watch/${id}?ep=${encodeURIComponent(episode.id)}&provider=${encodeURIComponent(provider || '')}&audio=${encodeURIComponent(audio || 'sub')}`;
  }

  function selectEpisode(episode) {
    if (destroyed || !episode?.id) return;
    const selection = latestSelection || matrix?.getSelection?.() || {};
    const url = watchUrl(episode, selection.provider, episode.audio || selection.audio || 'sub');
    if (url) navigate(url);
  }

  function renderRail(episodes) {
    const holder = root.querySelector('[data-slot="rail"]');
    const meta = root.querySelector('[data-slot="episode-meta"]');
    if (!holder) return;
    if (rail) {
      rail.destroy();
      rail = null;
    }
    const list = Array.isArray(episodes) ? episodes : [];
    if (!list.length) {
      const stillChecking = root.querySelector('.pm-checking');
      holder.innerHTML = stillChecking
        ? '<p class="muted">Checking providers for episodes…</p>'
        : stateBlock('No episodes from this provider', 'Choose another provider above, or retry the provider check.', '', 'Episodes');
      if (meta) meta.textContent = '';
      observe(holder);
      return;
    }
    if (meta) meta.textContent = `${list.length} available${media?.episodes ? ` of ${media.episodes} expected` : ''}`;
    let watchedIds = [];
    try {
      const progress = store.getProgress(id);
      if (progress?.episode) watchedIds = [progress.episode];
    } catch {
      watchedIds = [];
    }
    rail = mountEpisodeRail(holder, {
      episodes: list,
      currentId: null,
      watchedIds,
      onSelect: selectEpisode,
      referenceCount: media?.episodes ?? null,
      provider: latestSelection?.provider || null,
      audio: latestSelection?.audio || null,
    });
    observe(holder);
  }

  function updateResume() {
    const button = root.querySelector('[data-slot="watch-cta"]');
    const detail = root.querySelector('[data-slot="resume-detail"]');
    if (!button) return;
    let progress = null;
    try {
      progress = store.getProgress(id);
    } catch {
      progress = null;
    }
    const episode = Number.parseInt(String(progress?.episode ?? ''), 10);
    const seconds = Math.max(0, Number(progress?.seconds) || 0);
    const duration = Math.max(0, Number(progress?.duration) || 0);
    const remainingSeconds = duration > seconds ? duration - seconds : 0;
    if (Number.isFinite(episode) && episode > 0) {
      const at = seconds > 0 ? clockLong(seconds) : '';
      const remaining = remainingSeconds > 0 ? `${clockLong(remainingSeconds)} left` : '';
      button.textContent = `Resume Ep ${episode}${at ? ` · ${at}` : ''}${remaining ? ` · ${remaining}` : ''}`;
      if (detail) {
        const parts = [];
        if (seconds > 0) parts.push(`${clockLong(seconds)} watched`);
        if (remainingSeconds > 0) parts.push(`${clockLong(remainingSeconds)} left`);
        detail.textContent = parts.join(' · ');
        detail.hidden = parts.length === 0;
      }
      return;
    }
    button.textContent = 'Watch Episode 1';
    if (detail) {
      detail.textContent = '';
      detail.hidden = true;
    }
  }

  function applySelection(selection) {
    latestSelection = selection || null;
    renderRail(selection?.episodes || []);
    updateResume();
  }

  function mountMatrix() {
    let progress = {};
    try {
      progress = store.getProgress(id) || {};
    } catch {
      progress = {};
    }
    let settings = {};
    try {
      settings = store.getSettings?.() || {};
    } catch {
      settings = {};
    }
    matrix = mountProviderMatrix(root.querySelector('[data-slot="matrix"]'), {
      media,
      initialProvider: progress.provider || undefined,
      initialAudio: progress.audio || settings.defaultAudio || undefined,
      onProviderChange: applySelection,
    });
  }

  function renderLoadError(err) {
    const message = String(err?.message || err || '');
    root.innerHTML = stateBlock(
      "Couldn't load this title",
      message || 'AniList did not return this title. It may have been removed.',
      '<button type="button" class="btn btn--ghost" data-action="retry-title">Retry</button><a class="btn btn--ghost" data-link href="/search">Search anime</a>',
      'Title unavailable'
    );
    observe(root);
  }

  async function loadTitle() {
    const ticket = ++generation;
    try {
      const result = await api.getMedia(id);
      if (destroyed || ticket !== generation) return;
      media = result || null;
      if (!media?.id) throw new Error('This title is not available on AniList.');
      renderShell();
      updateResume();
      mountMatrix();
      loadMap();
      observe(root);
    } catch (err) {
      if (!destroyed && ticket === generation) renderLoadError(err);
    }
  }

  async function onClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button || !root.contains(button)) return;
    const action = button.dataset.action;
    if (action === 'retry-title') {
      root.innerHTML = heroSkeleton('Retrying title details…');
      loadTitle();
      return;
    }
    if (action === 'toggle-synopsis') {
      const synopsis = root.querySelector('[data-slot="synopsis"]');
      if (!synopsis) return;
      const expanded = synopsis.classList.toggle('is-expanded');
      button.textContent = expanded ? 'Show less' : 'Read more';
      button.setAttribute('aria-expanded', String(expanded));
      return;
    }
    if (action === 'copy-id') {
      const ok = await copyText(button.dataset.copy);
      toast(ok ? `Copied ${button.dataset.label} ID` : 'Copy failed. Select the ID manually.', { type: ok ? 'info' : 'error' });
      return;
    }
    if (action === 'resume') {
      const selection = matrix?.getSelection?.() || latestSelection || {};
      const episodes = selection.episodes || [];
      let progress = null;
      try {
        progress = store.getProgress(id);
      } catch {
        progress = null;
      }
      const target = progress?.episode
        ? episodes.find((episode) => Number(episode.number) === Number(progress.episode))
          || episodes.find((episode) => Number(episode.sourceNumber) === Number(progress.episode))
        : episodes.find((episode) => Number(episode.number) === 1 || Number(episode.sourceNumber) === 1)
          || episodes[0];
      if (!target) {
        toast(progress?.episode
          ? 'That episode is not available from the selected provider yet.'
          : 'No episodes are available from the selected provider yet.', { type: 'info' });
        return;
      }
      selectEpisode(target);
    }
  }

  function onChange(event) {
    const select = event.target.closest('[data-slot="watchlist"]');
    if (!select || !root.contains(select) || !media) return;
    const status = select.value;
    try {
      if (!status) {
        store.removeFromWatchlist(id);
        toast('Removed from your list.');
      } else {
        store.setWatchlistStatus(media, status);
        toast(`Marked as ${WATCHLIST_LABELS[status] || status}.`);
      }
    } catch {
      toast('Could not update your list. Try again.', { type: 'error' });
      select.value = store.getWatchlistStatus?.(id) || '';
    }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  loadTitle();

  return {
    destroy() {
      destroyed = true;
      generation++;
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      if (matrix) {
        matrix.destroy();
        matrix = null;
      }
      if (rail) {
        rail.destroy();
        rail = null;
      }
      latestSelection = null;
      media = null;
    },
  };
}
