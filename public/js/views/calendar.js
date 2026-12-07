import { getAiring } from '../api.js';
import * as store from '../store.js';
import { escapeHtml } from '../utils.js';

const WEEK_DAYS = 7;
const PER_PAGE = 50;
const MAX_AUTO_PAGES = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
const esc = (value) => escapeHtml(String(value ?? ''));

const PERSONAL_GROUPS = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This week' },
  { id: 'later', label: 'Later' },
];
const ALL_MODE_VALUES = new Set(['all', 'shows', 'guide']);
const PERSONAL_MODE_VALUES = new Set(['watchlist', 'mine', 'personal']);

function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function dayKey(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function makeDays() {
  const start = startOfToday();
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
  const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  return Array.from({ length: WEEK_DAYS }, (_, index) => {
    const date = new Date(start);
    date.setDate(start.getDate() + index);
    const label = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : weekday.format(date);
    return { key: dayKey(date), date, label, longLabel: `${label} · ${dateFmt.format(date)}`, items: [] };
  });
}

function titleOf(media) {
  const title = media?.title;
  if (typeof title === 'string') return title;
  return title?.english || title?.romaji || title?.native || 'Untitled';
}

function coverOf(media) {
  const cover = media?.coverImage;
  return typeof cover === 'string' ? cover : cover?.extraLarge || cover?.large || '';
}

function timeLabel(timestamp) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp * 1000));
}

function fullTimeLabel(timestamp) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(new Date(timestamp * 1000));
  } catch {
    return '';
  }
}

function timezoneLabel() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const short = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
      .formatToParts(new Date())
      .find((part) => part.type === 'timeZoneName')?.value || '';
    return [short, zone.replace(/_/g, ' ')].filter(Boolean).join(' · ') || 'your local time zone';
  } catch {
    return 'your local time zone';
  }
}

function queryMode(params = {}) {
  const query = params?.query || params?.route?.query || {};
  const raw = query.mode ?? query.view ?? query.calendar;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return '';
  const key = value.trim().toLowerCase();
  if (ALL_MODE_VALUES.has(key)) return 'all';
  if (PERSONAL_MODE_VALUES.has(key)) return 'personal';
  return '';
}

function isAdultEntry(entry) {
  return entry?.isAdult === true || entry?.media?.isAdult === true || entry?._media?.isAdult === true;
}

function mediaOf(entry) {
  return entry?.media && typeof entry.media === 'object' ? entry.media : entry || {};
}

function airingAtOf(node, nowSeconds) {
  if (!node || typeof node !== 'object') return 0;
  const direct = Number(node.airingAt);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const until = Number(node.timeUntilAiring);
  if (Number.isFinite(until) && until > 0) return nowSeconds + until;
  return 0;
}

function futureAiringOf(entry, nowSeconds) {
  const media = mediaOf(entry);
  const id = media.id ?? entry?.id ?? null;
  const next = entry?.nextAiringEpisode || media.nextAiringEpisode;
  let chosen = null;

  const nextAt = airingAtOf(next, nowSeconds);
  if (nextAt > nowSeconds) chosen = { airingAt: nextAt, episode: next?.episode };

  if (!chosen) {
    const nodes = entry?.airingSchedule?.nodes || media.airingSchedule?.nodes;
    let bestAt = 0;
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const at = airingAtOf(node, nowSeconds);
      if (at > nowSeconds && (bestAt === 0 || at < bestAt)) {
        bestAt = at;
        chosen = { airingAt: at, episode: node?.episode };
      }
    }
  }

  if (!chosen) return null;
  return { airingAt: chosen.airingAt, episode: chosen.episode, mediaId: id, media };
}

function skeletonMarkup() {
  const card = () => `
    <div class="calendar__skeleton-card">
      <span class="skeleton av-shimmer calendar__skeleton-poster"></span>
      <span class="calendar__skeleton-lines">
        <span class="skeleton av-shimmer calendar__skeleton-line"></span>
        <span class="skeleton av-shimmer calendar__skeleton-line calendar__skeleton-line--short"></span>
        <span class="skeleton av-shimmer calendar__skeleton-pill"></span>
      </span>
    </div>`;
  const day = (_unused, index = 0) => `
    <div class="calendar__skeleton-day" style="--skel-i:${index}">
      <div class="calendar__skeleton-head">
        <span class="skeleton av-shimmer calendar__skeleton-headline"></span>
        <span class="skeleton av-shimmer calendar__skeleton-count"></span>
      </div>
      <div class="calendar__skeleton-rail">${Array.from({ length: 3 }, card).join('')}</div>
    </div>`;

  return `<div class="calendar__skeleton-days" aria-hidden="true">${Array.from({ length: 2 }, day).join('')}</div>`;
}

export function renderCalendar(container, params = {}) {
  let destroyed = false;
  let generation = 0;
  let status = 'loading';
  let errorMessage = '';
  let loadingPage = 0;
  let showPartial = false;
  let pageInfo = { hasNextPage: false, currentPage: 0 };
  let mode = queryMode(params) || (store.getSettings()?.calendarPersonal !== false ? 'personal' : 'all');
  let allRequested = false;
  let unsubscribe = () => {};
  const schedules = [];
  const seen = new Set();

  function addSchedules(items, bucket) {
    const target = bucket || { schedules, seen };
    let added = 0;
    for (const item of Array.isArray(items) ? items : []) {
      const airingAt = Number(item?.airingAt);
      if (!Number.isFinite(airingAt) || airingAt <= 0 || !Number.isFinite(new Date(airingAt * 1000).getTime())) continue;
      const id = item?.media?.id ?? item?.mediaId ?? 'unknown';
      const key = `${id}:${item?.episode ?? '?'}:${airingAt}`;
      if (target.seen.has(key)) continue;
      target.seen.add(key);
      target.schedules.push(item);
      added += 1;
    }
    target.schedules.sort((a, b) => Number(a.airingAt) - Number(b.airingAt));
    return added;
  }

  async function loadPage(page) {
    const token = generation;
    loadingPage = page;
    status = 'loading';
    render();
    try {
      const result = await getAiring({ page, perPage: PER_PAGE });
      if (destroyed || token !== generation) return null;
      pageInfo = result?.pageInfo || { hasNextPage: false, currentPage: page };
      const added = addSchedules(result?.airingSchedules);
      status = 'ready';
      loadingPage = 0;
      render();
      return { added, hasNextPage: Boolean(pageInfo.hasNextPage) };
    } catch (error) {
      if (destroyed || token !== generation) return null;
      errorMessage = error?.message || 'Could not load the airing schedule.';
      status = page > 1 && schedules.length ? 'ready' : 'error';
      loadingPage = 0;
      render();
      return null;
    }
  }

  async function loadInitial() {
    const token = ++generation;
    status = 'loading';
    render();
    const first = await loadPage(1);
    if (!first || destroyed || token !== generation) return;
    if (!first.added) return;
    const weekEnd = startOfToday().getTime() + WEEK_DAYS * DAY_MS;
    let page = pageInfo?.currentPage || 1;
    while (
      pageInfo?.hasNextPage &&
      schedules.length &&
      Number(schedules[schedules.length - 1]?.airingAt) * 1000 < weekEnd &&
      page < MAX_AUTO_PAGES
    ) {
      page += 1;
      const next = await loadPage(page);
      if (!next || destroyed || token !== generation) return;
      if (!next.added) break;
    }
  }

  function startAllShows() {
    if (destroyed || allRequested) return;
    allRequested = true;
    loadInitial();
  }

  function setMode(next) {
    if (destroyed || (next !== 'personal' && next !== 'all')) return;
    mode = next;
    const persisted = store.getSettings()?.calendarPersonal !== false;
    if (persisted !== (next === 'personal')) {
      store.setSetting('calendarPersonal', next === 'personal');
    }
    render();
    if (mode === 'all') startAllShows();
  }

  function handleStore(event) {
    if (destroyed) return;
    if (event?.detail?.key === 'calendarPersonal') {
      mode = store.getSettings()?.calendarPersonal !== false ? 'personal' : 'all';
    }
    render();
    if (mode === 'all') startAllShows();
  }

  function itemMarkup(item, index = 0) {
    const media = item.media || {};
    const id = media.id ?? item.mediaId;
    const title = titleOf(media);
    const cover = coverOf(media);
    const href = id == null ? '' : `/anime/${encodeURIComponent(String(id))}`;
    const episodeNumber = Number(item.episode);
    const episodeLabel = Number.isFinite(episodeNumber) ? `EP ${esc(item.episode)}` : 'EP —';
    const timestamp = Number(item.airingAt) * 1000;
    const clock = timeLabel(item.airingAt);
    const iso = new Date(timestamp).toISOString();
    const full = fullTimeLabel(Number(item.airingAt));

    const body = `
      <span class="calendar__poster">
        ${cover
          ? `<img src="${esc(cover)}" alt="" loading="lazy" width="58" height="87">`
          : `<span class="calendar__poster-fallback" aria-hidden="true">${esc(title.slice(0, 1))}</span>`}
      </span>
      <span class="calendar__item-body">
        <span class="calendar__item-title">${esc(title)}</span>
        <span class="calendar__item-meta">
          <span class="calendar__time"${full ? ` title="${esc(full)}"` : ''} style="--badge-i:${Math.min(index, 8)}"><time datetime="${esc(iso)}">${esc(clock)}</time></span>
          <span class="calendar__episode mono">${episodeLabel}</span>
        </span>
      </span>`;

    return `
      <article class="calendar__item">
        ${href
          ? `<a class="calendar__item-link" href="${esc(href)}" data-link aria-label="Open ${esc(title)}, episode ${esc(item.episode ?? 'unknown')} at ${esc(clock)}">${body}</a>`
          : `<span class="calendar__item-link" aria-disabled="true">${body}</span>`}
      </article>`;
  }

  function dayMarkup(day, index = 0) {
    const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(day.date);
    const countLabel = `${day.items.length} ${day.items.length === 1 ? 'episode' : 'episodes'}`;
    return `
      <section class="calendar__day" aria-labelledby="calendar-day-${esc(day.key)}"
        data-reveal data-reveal-delay="${Math.min(index, 6)}">
        <div class="calendar__day-head">
          <div class="calendar__day-title">
            <span class="calendar__day-marker" aria-hidden="true"></span>
            <h3 id="calendar-day-${esc(day.key)}">${esc(day.label)}</h3>
            <span class="calendar__day-date">${esc(dateLabel)}</span>
          </div>
          <span class="calendar__day-count mono">${countLabel}</span>
        </div>
        <div class="calendar__rail">
          ${day.items.length
            ? day.items.map((item, itemIndex) => itemMarkup(item, itemIndex)).join('')
            : '<p class="calendar__day-empty">Nothing airing — a quiet day.</p>'}
        </div>
      </section>`;
  }

  function modeMarkup() {
    return `
      <div class="calendar-personal-switch" role="group" aria-label="Calendar view">
        <button type="button" class="calendar-personal-switch__button" data-action="mode" data-mode="personal"
          aria-pressed="${mode === 'personal'}">My watchlist</button>
        <button type="button" class="calendar-personal-switch__button" data-action="mode" data-mode="all"
          aria-pressed="${mode === 'all'}">All shows</button>
      </div>`;
  }

  function personalAirings() {
    let entries = store.getWatchlist();
    const prefs = store.getSettings() || {};
    if (prefs.adultMode === true) entries = entries.filter(isAdultEntry);
    else if (prefs.hideMature === true) entries = entries.filter((entry) => !isAdultEntry(entry));

    const nowSeconds = Math.floor(Date.now() / 1000);
    const candidates = [];
    for (const entry of entries) {
      const airing = futureAiringOf(entry, nowSeconds);
      if (airing) candidates.push(airing);
    }
    const bucket = { schedules: [], seen: new Set() };
    addSchedules(candidates, bucket);
    return bucket.schedules;
  }

  function personalGroups(items) {
    const today = startOfToday();
    const nextMidnight = new Date(today);
    nextMidnight.setDate(today.getDate() + 1);
    const weekEnd = today.getTime() + WEEK_DAYS * DAY_MS;
    const groups = PERSONAL_GROUPS.map((group) => ({ ...group, items: [] }));

    for (const item of items) {
      const at = Number(item.airingAt) * 1000;
      const index = at < nextMidnight.getTime() ? 0 : at < weekEnd ? 1 : 2;
      groups[index].items.push(item);
    }
    return groups;
  }

  function personalGroupMarkup(group, index) {
    const countLabel = `${group.items.length} ${group.items.length === 1 ? 'episode' : 'episodes'}`;
    const headingId = `calendar-personal-${esc(group.id)}`;
    return `
      <section class="calendar-personal__group" aria-labelledby="${headingId}"
        data-reveal data-reveal-delay="${Math.min(index, 5)}">
        <div class="calendar-personal__group-head">
          <h2 class="calendar-personal__group-title" id="${headingId}">${esc(group.label)}</h2>
          <span class="calendar-personal__group-count mono">${esc(countLabel)}</span>
        </div>
        <div class="calendar__rail calendar-personal__rail">
          ${group.items.length
            ? group.items.map((item, itemIndex) => itemMarkup(item, itemIndex)).join('')
            : '<p class="calendar__day-empty">Nothing scheduled in this window.</p>'}
        </div>
      </section>`;
  }

  function renderPersonal() {
    const items = personalAirings();
    const groups = personalGroups(items);
    const zone = timezoneLabel();

    container.innerHTML = `
      <div class="page calendar calendar-personal">
        <header class="manage-hero calendar__hero">
          <div class="manage-hero__copy">
            <p class="manage-eyebrow">My schedule</p>
            <h1 class="section__title">Check My schedule</h1>
            <p class="section__meta">Upcoming episodes from your watchlist · ${esc(zone)}. Add a title from Search to keep this list current.</p>
          </div>
          <span class="calendar__week-badge mono" data-reveal>${items.length} upcoming</span>
        </header>

        <div class="calendar-personal__controls">${modeMarkup()}</div>

        ${items.length ? '' : `
          <div class="empty-state calendar__empty calendar-personal__empty" data-reveal>
            <p class="empty-state__title">No upcoming episodes yet</p>
            <p class="empty-state__text">Nothing on your watchlist has an airing date ahead. Find a new series and add it to your list to build your schedule.</p>
            <div class="empty-state__actions"><a class="btn btn--primary btn--small" href="/search" data-link>Search anime</a></div>
          </div>`}

        <div class="calendar-personal__groups">${groups.map(personalGroupMarkup).join('')}</div>
      </div>`;

    window.AnivexaMotion?.observeReveals?.(container);
  }

  function render() {
    if (destroyed) return;
    if (mode === 'personal') {
      renderPersonal();
      return;
    }

    const days = makeDays();
    const byKey = new Map(days.map((day) => [day.key, day]));
    for (const item of schedules) {
      const day = byKey.get(dayKey(new Date(Number(item.airingAt) * 1000)));
      if (day) day.items.push(item);
    }
    const weekTotal = days.reduce((sum, day) => sum + day.items.length, 0);
    const canShow = status === 'ready' || showPartial;
    const warning = status === 'error' && schedules.length ? errorMessage : '';
    const zone = timezoneLabel();

    container.innerHTML = `
      <div class="page calendar">
        <header class="manage-hero calendar__hero">
          <div class="manage-hero__copy">
            <p class="manage-eyebrow">Airing guide</p>
            <h1 class="section__title">New episodes this week</h1>
            <p class="section__meta">Airing times from AniList · ${esc(zone)}. Episode numbers come from the schedule.</p>
          </div>
          ${status === 'ready' ? `<span class="calendar__week-badge mono" data-reveal>${weekTotal} this week</span>` : ''}
        </header>

        <div class="calendar-personal__controls">${modeMarkup()}</div>

        ${status === 'loading' ? `
          <div class="calendar__status" role="status" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <span>Loading airing schedules${loadingPage ? ` (page ${loadingPage})` : ''}…</span>
            ${schedules.length ? '<button type="button" class="btn btn--ghost btn--small" data-action="show-partial">Show what loaded</button>' : ''}
          </div>` : ''}

        ${status === 'loading' && !canShow ? skeletonMarkup() : ''}

        ${warning ? `<div class="calendar__notice" role="status">${esc(warning)} Showing the episodes that loaded.</div>` : ''}

        ${status === 'error' ? `
          <div class="empty-state calendar__empty" data-reveal>
            <p class="empty-state__title">Schedule unavailable</p>
            <p class="empty-state__text">${esc(errorMessage)}</p>
            <div class="empty-state__actions"><button type="button" class="btn btn--primary btn--small" data-action="retry">Retry</button></div>
          </div>` : ''}

        ${status === 'ready' && !weekTotal ? `
          <div class="empty-state calendar__empty" data-reveal>
            <p class="empty-state__title">Quiet week ahead</p>
            <p class="empty-state__text">No episodes scheduled in the next seven days. Check back soon.</p>
            <div class="empty-state__actions"><button type="button" class="btn btn--primary btn--small" data-action="retry">Refresh</button></div>
          </div>` : ''}

        ${canShow && weekTotal ? `<div class="calendar__days">${days.map(dayMarkup).join('')}</div>` : ''}

        ${status === 'ready' && pageInfo?.hasNextPage ? `
          <div class="calendar__more">
            <button type="button" class="btn btn--ghost btn--small" data-action="more">Load more episodes</button>
          </div>` : ''}
      </div>`;

    window.AnivexaMotion?.observeReveals?.(container);
  }

  function handleClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target || !container.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'mode') {
      setMode(target.dataset.mode);
      return;
    }
    if (action === 'retry') loadInitial();
    if (action === 'show-partial') {
      showPartial = true;
      render();
    }
    if (action === 'more') {
      const nextPage = Number(pageInfo?.currentPage || 1) + 1;
      loadPage(nextPage);
    }
  }

  container.addEventListener('click', handleClick);
  unsubscribe = store.subscribe(handleStore);
  render();
  if (mode === 'all') startAllShows();

  return {
    destroy() {
      destroyed = true;
      generation += 1;
      container.removeEventListener('click', handleClick);
      unsubscribe();
    },
  };
}
