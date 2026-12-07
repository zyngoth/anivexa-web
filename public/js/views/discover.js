// Discover page: continue watching, airing today, trending and a surprise picker.
import * as api from '../api.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { escapeHtml } from '../utils.js';
import { toast } from '../components/toast.js';

const esc = (value) => escapeHtml(String(value ?? ''));

function titleOf(media) {
  return media?.title?.english || media?.title?.romaji || media?.title?.native || 'Untitled';
}

function posterOf(media) {
  return media?.coverImage?.extraLarge || media?.coverImage?.large || '';
}

// Only http(s) artwork URLs become CSS images; escaping keeps style injection out.
function cssImage(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return '';
  try {
    const safe = new URL(value).href.replace(/["'\\()\s]/g, (ch) => encodeURIComponent(ch));
    return `url("${safe}")`;
  } catch {
    return '';
  }
}

function formatLabel(format) {
  const labels = {
    TV: 'TV', TV_SHORT: 'TV Short', MOVIE: 'Movie', SPECIAL: 'Special',
    OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music',
  };
  return labels[format] || format || '';
}

function metaOf(media, { omitFormat = false } = {}) {
  const parts = [];
  const format = formatLabel(media?.format);
  if (format && !omitFormat) parts.push(format);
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

function imageShellAttrs(loading = 'lazy', fetchpriority = '') {
  const priority = fetchpriority ? ` fetchpriority="${esc(fetchpriority)}"` : '';
  return `loading="${esc(loading)}" decoding="async"${priority} onload="this.classList.add('is-loaded');this.closest('.image-shell')?.classList.remove('is-image-loading')" onerror="this.closest('.image-shell')?.classList.remove('is-image-loading');this.closest('.image-shell')?.classList.add('is-image-error')"`;
}

function coverImage(url, { alt = '', width, height, sizes = '', loading = 'lazy', fetchpriority = '', className = '' } = {}) {
  if (!url) return '';
  const srcset = anilistCoverSrcset(url);
  const srcsetAttr = srcset ? ` srcset="${srcset}" sizes="${esc(sizes || '230px')}"` : '';
  const cls = className ? ` class="${esc(className)}"` : '';
  return `<img${cls} src="${esc(url)}" alt="${esc(alt)}"${srcsetAttr} width="${Number(width) || ''}" height="${Number(height) || ''}" ${imageShellAttrs(loading, fetchpriority)}>`;
}

function progressResume(progress, { totalEpisodes } = {}) {
  const seconds = Math.max(0, Number(progress?.seconds) || 0);
  const duration = Math.max(0, Number(progress?.duration) || 0);
  const episode = Number.parseInt(String(progress?.episode ?? ''), 10);
  const hasEpisode = Number.isFinite(episode) && episode > 0;
  const total = Number(totalEpisodes);
  const episodeLabel = hasEpisode
    ? `Ep ${episode}${Number.isFinite(total) && total > 0 ? `/${total}` : ''}`
    : 'Resume';
  const at = seconds > 0 ? clockLong(seconds) : '';
  const pct = duration > 0 ? Math.min(100, Math.max(0, Math.round((seconds / duration) * 100))) : 0;
  const remainingSeconds = duration > seconds ? duration - seconds : 0;
  const remaining = remainingSeconds > 0 ? `${clockLong(remainingSeconds)} left` : '';
  const pctLeft = duration > 0 ? `${Math.max(0, 100 - pct)}% left` : '';
  return { seconds, duration, episode, hasEpisode, episodeLabel, at, pct, remaining, pctLeft };
}

function mediaCard(media, note = '', index = 0) {
  const id = media?.id;
  if (!id) return '';
  const poster = posterOf(media);
  const score = Number(media?.averageScore);
  const format = formatLabel(media?.format);
  const progress = store.getProgress(id);
  const resume = progressResume(progress, { totalEpisodes: media?.episodes });
  const episodeLabel = resume.hasEpisode
    ? `EP ${resume.episode}${Number(media?.episodes) > 0 ? `/${Number(media.episodes)}` : ''}`
    : '';
  const progressDetail = resume.hasEpisode
    ? [resume.at, resume.remaining || resume.pctLeft].filter(Boolean).join(' · ')
    : '';
  const step = Math.min(index, 12);
  return `
    <article class="shelf-card" data-reveal style="--reveal-delay:${step * 55}ms">
      <a class="media-card" data-link href="/anime/${encodeURIComponent(id)}" aria-label="${esc(titleOf(media))}${episodeLabel ? `, ${esc(episodeLabel)}${progressDetail ? `, ${esc(progressDetail)}` : ''}` : ''}">
        <div class="media-card__poster image-shell${poster ? ' is-image-loading' : ''}" data-morph-source>
          ${poster ? coverImage(poster, { alt: '', width: 230, height: 345, sizes: '(max-width: 760px) 138px, 158px' }) : '<div class="media-card__noart" aria-hidden="true">No art</div>'}
          ${format ? `<span class="media-card__flag">${esc(format)}</span>` : ''}
          ${episodeLabel ? `<span class="media-card__progress${note ? ' media-card__progress--stacked' : ''}" aria-label="Progress ${esc(episodeLabel)}${progressDetail ? `, ${esc(progressDetail)}` : ''}" title="${esc(progressDetail || episodeLabel)}">${esc(episodeLabel)}</span>` : ''}
          ${note ? `<span class="media-card__note">${esc(note)}</span>` : ''}
        </div>
        <div class="media-card__body">
          <div class="media-card__title">${esc(titleOf(media))}</div>
          <div class="media-card__meta">${esc(metaOf(media, { omitFormat: Boolean(format) }))}</div>
          ${progressDetail ? `<div class="media-card__progress-detail" title="${esc(progressDetail)}">${esc(progressDetail)}</div>` : ''}
        </div>
        ${Number.isFinite(score) && score > 0 ? `<div class="media-card__score">${Math.round(score)}%</div>` : ''}
      </a>
    </article>`;
}

function skeletonCards(count, className = '') {
  return Array.from({ length: count }, () => `
    <div class="skeleton-card ${className}" aria-hidden="true">
      <div class="skeleton skeleton-card__art"></div>
      <div class="skeleton skeleton-card__line"></div>
      <div class="skeleton skeleton-card__line skeleton-card__line--short"></div>
    </div>`).join('');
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

function relativeAiring(airingAt) {
  const seconds = Number(airingAt);
  if (!Number.isFinite(seconds)) return '';
  const diff = seconds - Math.floor(Date.now() / 1000);
  const abs = Math.abs(diff);
  const unit = abs >= 86400 ? 'd' : abs >= 3600 ? 'h' : abs >= 60 ? 'm' : 's';
  const value = Math.max(1, Math.round(abs / (unit === 'd' ? 86400 : unit === 'h' ? 3600 : unit === 'm' ? 60 : 1)));
  return diff >= 0 ? `in ${value}${unit}` : `${value}${unit} ago`;
}

export function renderDiscover(container) {
  let destroyed = false;
  const timers = new Set();
  const heroListeners = [];
  const unsubscribes = [];
  let trending = [];
  let airingMedia = [];
  let featured = [];
  let heroIndex = 0;
  let heroPaused = false;
  let rotationInterval = null;
  let airingGeneration = 0;
  let trendingGeneration = 0;

  container.innerHTML = `
    <div class="page discover-page">
      <section class="discover-hero" data-motion-loop aria-roledescription="carousel" aria-labelledby="discover-title">
        <div class="discover-hero__stage" data-slot="hero-stage" aria-hidden="true"></div>
        <div class="discover-hero__scrim" aria-hidden="true"></div>
        <header class="discover-head discover-hero__body">
          <div>
            <span class="page-eyebrow" style="--hero-step:0" data-slot="hero-eyebrow">Anivexa · Featured</span>
            <h1 class="discover-head__title" id="discover-title" style="--hero-step:1" data-slot="hero-title">Discover</h1>
            <p class="discover-head__sub muted" style="--hero-step:2" data-slot="hero-meta">Fresh episodes and the titles people are watching.</p>
            <div class="discover-hero__actions" style="--hero-step:3">
              <button type="button" class="btn btn--primary hero-watch" data-action="watch-first" disabled>Watch Ep 1</button>
              <button type="button" class="btn btn--ghost surprise-btn" data-action="surprise" disabled>
                <span aria-hidden="true">✦</span> Surprise Me
              </button>
            </div>
          </div>
        </header>
        <div class="discover-hero__controls">
          <button type="button" class="shelf__nav hero-nav hero-nav--prev" data-action="hero-prev" aria-label="Previous featured title" disabled>‹</button>
          <div class="hero-dots" data-slot="hero-dots" role="group" aria-label="Choose featured title"></div>
          <button type="button" class="shelf__nav hero-nav hero-nav--next" data-action="hero-next" aria-label="Next featured title" disabled>›</button>
          <span class="sr-only" data-slot="hero-status" aria-live="polite" aria-atomic="true"></span>
        </div>
      </section>

      <section class="section" aria-labelledby="discover-continue-title">
        <div class="section__head">
          <div class="section__heading">
            <span class="section__eyebrow">Pick up where you left off</span>
            <h2 class="section__title" id="discover-continue-title">Continue Watching</h2>
          </div>
          <span class="section__meta" data-slot="continue-meta"></span>
        </div>
        <div class="section__body" data-slot="continue">${skeletonCards(3, 'skeleton-card--wide')}</div>
      </section>

      <section class="section" aria-labelledby="discover-airing-title">
        <div class="section__head">
          <div class="section__heading">
            <span class="section__eyebrow">On air</span>
            <h2 class="section__title" id="discover-airing-title">Airing Today</h2>
          </div>
          <span class="section__meta" data-slot="airing-meta"></span>
        </div>
        <div class="section__body">
          <div class="shelf">
            <button type="button" class="shelf__nav" data-action="shelf-prev" data-shelf="airing" aria-label="Scroll Airing Today left">‹</button>
            <div class="shelf__track av-stagger" data-slot="airing" role="group" aria-label="Airing today">${skeletonCards(6)}</div>
            <button type="button" class="shelf__nav" data-action="shelf-next" data-shelf="airing" aria-label="Scroll Airing Today right">›</button>
          </div>
        </div>
      </section>

      <section class="section" aria-labelledby="discover-trending-title">
        <div class="section__head">
          <div class="section__heading">
            <span class="section__eyebrow">Popular this week</span>
            <h2 class="section__title" id="discover-trending-title">Trending Now</h2>
          </div>
          <span class="section__meta" data-slot="trending-meta"></span>
        </div>
        <div class="section__body">
          <div class="shelf">
            <button type="button" class="shelf__nav" data-action="shelf-prev" data-shelf="trending" aria-label="Scroll Trending Now left">‹</button>
            <div class="shelf__track av-stagger" data-slot="trending" role="group" aria-label="Trending anime">${skeletonCards(12)}</div>
            <button type="button" class="shelf__nav" data-action="shelf-next" data-shelf="trending" aria-label="Scroll Trending Now right">›</button>
          </div>
        </div>
      </section>
    </div>`;

  const root = container.firstElementChild;
  const slot = (name) => root.querySelector(`[data-slot="${name}"]`);
  const observe = (scope = root) => window.AnivexaMotion?.observeReveals?.(scope);
  const hero = root.querySelector('.discover-hero');

  function heroMeta(media) {
    const parts = [];
    const format = formatLabel(media?.format);
    if (format) parts.push(format);
    if (media?.startDate?.year) parts.push(String(media.startDate.year));
    if (media?.episodes) parts.push(`${media.episodes} eps`);
    const score = Number(media?.averageScore);
    if (Number.isFinite(score) && score > 0) parts.push(`${Math.round(score)}% score`);
    return parts.join(' · ');
  }

  function collectFeatured() {
    const seen = new Set();
    const picked = [];
    for (const media of [...airingMedia, ...trending]) {
      if (!media?.id || seen.has(media.id)) continue;
      if (!media.bannerImage && !posterOf(media)) continue;
      seen.add(media.id);
      picked.push(media);
      if (picked.length >= 5) break;
    }
    return picked;
  }

  function showSlide(index, animate = true) {
    if (!featured.length) return;
    heroIndex = ((index % featured.length) + featured.length) % featured.length;
    const media = featured[heroIndex];
    const stage = slot('hero-stage');
    stage?.querySelectorAll('.discover-hero__art').forEach((art, i) => {
      art.classList.toggle('is-active', i === heroIndex);
    });
    const eyebrow = slot('hero-eyebrow');
    if (eyebrow) eyebrow.textContent = `Anivexa · Featured ${heroIndex + 1} of ${featured.length}`;
    const title = slot('hero-title');
    if (title) title.textContent = titleOf(media);
    const meta = slot('hero-meta');
    if (meta) meta.textContent = heroMeta(media);
    const watch = root.querySelector('.hero-watch');
    if (watch) {
      watch.disabled = false;
      watch.dataset.target = String(media.id);
    }
    slot('hero-dots')?.querySelectorAll('.hero-dot').forEach((dot, i) => {
      dot.setAttribute('aria-current', String(i === heroIndex));
    });
    const status = slot('hero-status');
    if (status) status.textContent = `Featured ${heroIndex + 1} of ${featured.length}: ${titleOf(media)}`;
    const body = hero?.querySelector('.discover-hero__body');
    if (body && animate) {
      body.classList.remove('is-entering');
      // Force a style flush so every slide change replays the copy stagger.
      void body.offsetWidth;
      body.classList.add('is-entering');
    }
  }

  function renderFeatured() {
    if (destroyed || !hero) return;
    const next = collectFeatured();
    const changed = next.length !== featured.length || next.some((media, i) => media.id !== featured[i]?.id);
    featured = next;
    if (!changed) return;
    heroIndex = 0;
    const stage = slot('hero-stage');
    const dots = slot('hero-dots');
    if (stage) {
      stage.innerHTML = featured.map((media, i) => {
        const art = media.bannerImage || posterOf(media);
        const priority = i === 0 ? 'high' : 'low';
        return `
          <div class="discover-hero__art image-shell${art ? ' is-image-loading' : ''}${i === 0 ? ' is-active' : ''}" data-motion-loop aria-hidden="true">
            ${art ? coverImage(art, { alt: '', width: 1600, height: 900, sizes: '100vw', loading: i === 0 ? 'eager' : 'lazy', fetchpriority: priority }) : ''}
          </div>`;
      }).join('');
    }
    if (dots) {
      dots.innerHTML = featured.map((media, i) => `
        <button type="button" class="hero-dot" data-action="hero-slide" data-index="${i}"
                aria-label="Show featured title ${i + 1}: ${esc(titleOf(media))}"
                aria-current="${i === 0}"></button>`).join('');
    }
    root.querySelectorAll('.hero-nav').forEach((button) => { button.disabled = featured.length < 2; });
    const watch = root.querySelector('.hero-watch');
    if (watch) watch.disabled = !featured.length;
    if (!featured.length) {
      const title = slot('hero-title');
      if (title) title.textContent = 'Discover';
      const meta = slot('hero-meta');
      if (meta) meta.textContent = 'Fresh episodes and the titles people are watching.';
      const eyebrow = slot('hero-eyebrow');
      if (eyebrow) eyebrow.textContent = 'Anivexa · Home';
      const status = slot('hero-status');
      if (status) status.textContent = '';
      return;
    }
    showSlide(0, false);
    if (rotationInterval == null) {
      rotationInterval = window.setInterval(() => {
        if (destroyed || heroPaused || !window.AnivexaMotion?.motionEnabled?.()) return;
        showSlide(heroIndex + 1);
      }, 6000);
      timers.add(rotationInterval);
    }
  }

  function bindHeroEvents() {
    if (!hero) return;
    const handlers = [
      ['mouseenter', () => { heroPaused = true; }],
      ['mouseleave', () => { if (!hero.contains(document.activeElement)) heroPaused = false; }],
      ['focusin', () => { heroPaused = true; }],
      ['focusout', (event) => { if (!hero.contains(event.relatedTarget)) heroPaused = false; }],
    ];
    for (const [type, handler] of handlers) {
      hero.addEventListener(type, handler);
      heroListeners.push([type, handler]);
    }
  }

  function renderContinue() {
    if (destroyed) return;
    let items = [];
    try {
      items = store.getContinueWatching() || [];
      const prefs = store.getSettings() || {};
      const isAdultEntry = (item) => item?.isAdult === true || item?.media?.isAdult === true;
      if (prefs.adultMode === true) items = items.filter(isAdultEntry);
      else if (prefs.hideMature === true) items = items.filter((item) => !isAdultEntry(item));
    } catch {
      items = [];
    }
    if (Array.isArray(items)) {
      const hasTimestamps = items.some((item) => Number(item?.updatedAt) > 0);
      if (hasTimestamps) {
        items = [...items].sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0));
      }
    }
    const target = slot('continue');
    const meta = root.querySelector('[data-slot="continue-meta"]');
    if (!Array.isArray(items) || items.length === 0) {
      if (meta) meta.textContent = '';
      target.innerHTML = `
        <div class="view-state view-state--inline empty-state--inline discover-empty" data-reveal style="--reveal-delay:60ms">
          <div class="discover-empty__copy">
            <span class="view-state__eyebrow">Resume</span>
            <div class="view-state__title">Nothing in progress yet</div>
            <p class="view-state__text discover-empty__text">Find something to watch in the shelves below.</p>
            <a class="btn btn--ghost" data-link href="/search">Browse anime</a>
          </div>
          <div class="discover-empty__art" aria-hidden="true"><span></span><span></span><span></span></div>
        </div>`;
      observe(target);
      return;
    }
    if (meta) meta.textContent = `${items.length} in progress`;
    target.innerHTML = `
      <div class="continue-row av-stagger">
        ${items.slice(0, 12).map((item, index) => {
          const id = item?.id ?? item?.mediaId ?? item?.anilistId;
          if (!id) return '';
          const title = item?.mediaTitle || titleOf(item?.media) || 'Untitled';
          const cover = item?.bannerImage || item?.media?.bannerImage || item?.coverImage || posterOf(item?.media);
          const resume = progressResume(item, { totalEpisodes: item?.episodes ?? item?.media?.episodes });
          const resumeLine = `Resume ${resume.episodeLabel}${resume.at ? ` · ${resume.at}` : ''}`;
          const remainingDetail = resume.remaining ? `${resume.remaining}${resume.duration > 0 ? ` · ${resume.pctLeft}` : ''}` : (resume.duration > 0 ? resume.pctLeft : (resume.pct > 0 ? `${resume.pct}% watched` : 'In progress'));
          const progressLabel = resume.remaining || resume.pctLeft || (resume.pct > 0 ? `${resume.pct}%` : '');
          const aria = `${title}, ${resumeLine}${remainingDetail ? `, ${remainingDetail}` : ''}`;
          return `
            <a class="continue-card" data-link href="/anime/${encodeURIComponent(id)}" aria-label="${esc(aria)}" data-reveal style="--reveal-delay:${Math.min(index, 12) * 55}ms">
              <div class="continue-card__art image-shell${cover ? ' is-image-loading' : ''}">
                ${cover ? coverImage(cover, { alt: '', width: 320, height: 180, sizes: '(max-width: 520px) 232px, 260px' }) : '<div class="media-card__noart" aria-hidden="true">No art</div>'}
                <span class="continue-card__play" aria-hidden="true">▶</span>
                ${progressLabel ? `<span class="continue-card__progress-label" aria-hidden="true">${esc(progressLabel)}</span>` : ''}
              </div>
              <div class="continue-card__info">
                <span class="continue-card__title">${esc(title)}</span>
                <span class="continue-card__resume">${esc(resumeLine)}</span>
                <span class="continue-card__detail">${esc(remainingDetail)}</span>
              </div>
              <progress class="continue-progress" max="100" value="${resume.pct}" aria-label="Watch progress for ${esc(title)}: ${resume.pct}%${resume.remaining ? `, ${esc(resume.remaining)}` : ''}">${resume.pct}%</progress>
            </a>`;
        }).join('')}
      </div>`;
    observe(target);
  }

  function renderAiringError(err, retry) {
    const msg = String(err?.message || err || '');
    const target = slot('airing');
    target.innerHTML = stateBlock(
      "Couldn't load today's schedule",
      msg || 'The anime schedule is temporarily unavailable.',
      `<button type="button" class="btn btn--ghost" data-action="${retry}">Retry</button>`,
      'Schedule unavailable'
    );
    observe(target);
  }

  async function loadAiring() {
    const ticket = ++airingGeneration;
    const target = slot('airing');
    target.innerHTML = `<p class="loading-note">Checking today's airing schedule…</p>${skeletonCards(6)}`;
    try {
      const result = await api.getAiring({ page: 1, perPage: 20 });
      if (destroyed || ticket !== airingGeneration) return;
      const seen = new Set();
      const schedules = (result?.airingSchedules || []).filter((entry) => {
        const id = entry?.media?.id;
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      }).slice(0, 12);
      airingMedia = schedules.map((entry) => entry.media).filter(Boolean);
      if (!schedules.length) {
        slot('airing-meta').textContent = '';
        target.innerHTML = stateBlock('Nothing scheduled today', 'No episodes are listed as airing in the next 24 hours.', '', 'Schedule');
        observe(target);
        renderFeatured();
        return;
      }
      slot('airing-meta').textContent = `${schedules.length} airing`;
      target.innerHTML = schedules
        .map((entry, index) => mediaCard(entry.media, `EP ${entry.episode || '?'} · ${relativeAiring(entry.airingAt)}`, index))
        .join('');
      observe(target);
      renderFeatured();
    } catch (err) {
      if (!destroyed && ticket === airingGeneration) renderAiringError(err, 'retry-airing');
    }
  }

  function renderTrendingError(err) {
    const msg = String(err?.message || err || '');
    const target = slot('trending');
    target.innerHTML = stateBlock(
      "Couldn't load trending titles",
      msg || 'AniList is temporarily unavailable.',
      '<button type="button" class="btn btn--ghost" data-action="retry-trending">Retry</button>',
      'Catalog unavailable'
    );
    observe(target);
  }

  async function loadTrending() {
    const ticket = ++trendingGeneration;
    const target = slot('trending');
    target.innerHTML = `<p class="loading-note">Fetching trending titles from AniList…</p>${skeletonCards(12)}`;
    try {
      const result = await api.searchAnime({ sort: 'TRENDING_DESC', perPage: 24, page: 1 });
      if (destroyed || ticket !== trendingGeneration) return;
      trending = (result?.media || []).filter((media) => media?.id);
      if (!trending.length) {
        slot('trending-meta').textContent = '';
        target.innerHTML = stateBlock('No trending titles', 'AniList returned an empty list. Try again in a moment.', '', 'Catalog');
        observe(target);
        return;
      }
      slot('trending-meta').textContent = `${trending.length} titles`;
      target.innerHTML = trending.map((media, index) => mediaCard(media, '', index)).join('');
      observe(target);
      renderFeatured();
      const surprise = root.querySelector('.surprise-btn');
      if (surprise) surprise.disabled = false;
    } catch (err) {
      if (!destroyed && ticket === trendingGeneration) renderTrendingError(err);
    }
  }

  function onClick(event) {
    const button = event.target.closest('[data-action]');
    const action = button?.dataset.action;
    if (!action) return;
    if (action === 'surprise') {
      if (!trending.length) {
        toast('Trending titles are not loaded yet. Try again in a moment.');
        return;
      }
      const pick = trending[Math.floor(Math.random() * trending.length)];
      if (pick?.id) navigate(`/anime/${encodeURIComponent(pick.id)}`);
      return;
    }
    if (action === 'watch-first') {
      const target = button.dataset.target;
      if (target) navigate(`/anime/${encodeURIComponent(target)}`);
      return;
    }
    if (action === 'hero-prev') { showSlide(heroIndex - 1); return; }
    if (action === 'hero-next') { showSlide(heroIndex + 1); return; }
    if (action === 'hero-slide') {
      const index = Number(button.dataset.index);
      if (Number.isFinite(index)) showSlide(index);
      return;
    }
    if (action === 'shelf-prev' || action === 'shelf-next') {
      const track = slot(button.dataset.shelf);
      if (!track) return;
      const card = track.querySelector('.shelf-card, .skeleton-card');
      const amount = Math.max(120, card?.getBoundingClientRect().width || 158) * 1.1;
      track.scrollBy({
        left: action === 'shelf-next' ? amount : -amount,
        behavior: window.AnivexaMotion?.motionEnabled?.() ? 'smooth' : 'auto',
      });
      return;
    }
    if (action === 'retry-airing') loadAiring();
    if (action === 'retry-trending') loadTrending();
  }

  root.addEventListener('click', onClick);
  bindHeroEvents();
  if (typeof store.subscribe === 'function') {
    try {
      unsubscribes.push(store.subscribe(() => renderContinue()));
    } catch {
      // Store subscription is optional; continue watching still renders on mount.
    }
  }

  renderContinue();
  loadAiring();
  loadTrending();
  observe(root);

  return {
    destroy() {
      destroyed = true;
      airingGeneration++;
      trendingGeneration++;
      root.removeEventListener('click', onClick);
      heroListeners.forEach(([type, handler]) => {
        hero?.removeEventListener(type, handler);
      });
      heroListeners.length = 0;
      if (rotationInterval != null) {
        clearInterval(rotationInterval);
        timers.delete(rotationInterval);
        rotationInterval = null;
      }
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
      unsubscribes.forEach((unsubscribe) => {
        try { unsubscribe?.(); } catch { /* ignore */ }
      });
      unsubscribes.length = 0;
      trending = [];
      airingMedia = [];
      featured = [];
    },
  };
}
