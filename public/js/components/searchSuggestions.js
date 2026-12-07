// Live related searches / title preview for the header search input.
// Enhances the native <input type="search"> in place: no focus trap, no global keys.
import * as appConfig from '../config.js';
import { searchAnime } from '../api.js';
import { navigate } from '../router.js';
import { h, isNumericId } from '../utils.js';

const DEBOUNCE_MS = 180;
const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 40;
const MAX_SHORTCUTS = 3;
const MAX_TITLES = 5;
const MAX_RELATED = 4;
const NO_TITLES = 'No titles yet — try a broader word.';

// Namespace import keeps this module loadable if config exports change.
const GENRES = Array.isArray(appConfig.GENRES) ? appConfig.GENRES : [];
const FORMATS = Array.isArray(appConfig.FORMATS) ? appConfig.FORMATS : [];

const responseCache = new Map();
let instanceCount = 0;

function asText(value) {
  return value == null ? '' : String(value);
}

function cacheKey(query) {
  return asText(query).toLowerCase();
}

function getCached(query) {
  const key = cacheKey(query);
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    responseCache.delete(key);
    return null;
  }
  return entry.media;
}

function setCached(query, media) {
  const key = cacheKey(query);
  responseCache.delete(key);
  responseCache.set(key, { at: Date.now(), media });
  while (responseCache.size > CACHE_LIMIT) {
    responseCache.delete(responseCache.keys().next().value);
  }
}

function titleOf(media) {
  return media?.title?.english || media?.title?.romaji || media?.title?.native || 'Untitled';
}

function coverUrl(media) {
  const source = media?.coverImage?.extraLarge || media?.coverImage?.large || '';
  return typeof source === 'string' && /^https?:\/\//i.test(source) ? source : '';
}

function formatLabel(value) {
  const raw = asText(value).trim();
  const key = raw.toUpperCase();
  const pair = FORMATS.find((entry) => Array.isArray(entry) && asText(entry[0]) === key);
  if (pair) return asText(pair[1]);
  return raw.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Genre/format shortcuts whose label contains the typed query. */
function localShortcuts(query) {
  const needle = cacheKey(query);
  const found = [];

  for (const entry of GENRES) {
    const genre = asText(entry).trim();
    if (genre && genre.toLowerCase().includes(needle)) {
      found.push({
        label: `${genre} anime`,
        hint: 'Genre',
        path: `/search?genre=${encodeURIComponent(genre)}`,
      });
    }
  }

  for (const entry of FORMATS) {
    if (!Array.isArray(entry)) continue;
    const value = asText(entry[0]).trim();
    const label = asText(entry[1]).trim();
    if (!value || !label || !label.toLowerCase().includes(needle)) continue;
    found.push({
      label: `${label} anime`,
      hint: 'Format',
      path: `/search?format=${encodeURIComponent(value)}`,
    });
  }

  return found.slice(0, MAX_SHORTCUTS);
}

function titleEntries(mediaList) {
  return mediaList
    .filter((media) => media && isNumericId(media.id))
    .slice(0, MAX_TITLES)
    .map((media) => {
      const meta = [];
      const format = formatLabel(media.format);
      const year = Number(media?.startDate?.year);
      const episodes = Number(media.episodes);
      if (format) meta.push(format);
      if (Number.isInteger(year) && year > 0) meta.push(String(year));
      if (Number.isInteger(episodes) && episodes > 0) meta.push(`${episodes} eps`);
      return {
        kind: 'title',
        label: titleOf(media),
        meta,
        cover: coverUrl(media),
        path: `/anime/${encodeURIComponent(String(media.id))}`,
      };
    });
}

/** Frequency-ranked, unique genres from the returned media. */
function relatedEntries(mediaList) {
  const counts = new Map();
  for (const media of mediaList) {
    const seen = new Set();
    const genres = Array.isArray(media?.genres) ? media.genres : [];
    for (const entry of genres) {
      const genre = asText(entry).trim();
      if (!genre) continue;
      const key = genre.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      counts.set(genre, (counts.get(genre) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_RELATED)
    .map(([genre]) => ({
      label: genre,
      hint: 'Genre',
      path: `/search?genre=${encodeURIComponent(genre)}`,
    }));
}

/**
 * Add a live preview listbox under an existing search input.
 * `options.form` hosts the panel; `options.onNavigate(path)` overrides the router.
 * Returns { setQuery(value), close(), destroy() }.
 */
export function mountSearchSuggestions(input, options = {}) {
  const noop = { setQuery() {}, close() {}, destroy() {} };
  if (!input || typeof document === 'undefined' || typeof input.setAttribute !== 'function') return noop;

  const settings = options && typeof options === 'object' ? options : {};
  const form = settings.form && typeof settings.form.addEventListener === 'function' ? settings.form : null;
  const navigateTo = typeof settings.onNavigate === 'function' ? settings.onNavigate : navigate;

  instanceCount += 1;
  const uid = `av-search-suggestions-${instanceCount}`;
  const panelId = `${uid}-panel`;
  const listId = `${uid}-list`;

  const priorRole = input.getAttribute('role');
  const priorAutocomplete = input.getAttribute('aria-autocomplete');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');

  const panel = h('div', { id: panelId, class: 'search-suggestions', hidden: true });
  if (form) form.appendChild(panel);
  else if (input.parentNode) input.parentNode.insertBefore(panel, input.nextSibling);
  else document.body.appendChild(panel);

  const clickZone = form && typeof form.contains === 'function' ? form : (input.parentElement || panel);

  let destroyed = false;
  let generation = 0;
  let debounceTimer = null;
  let currentQuery = '';
  let optionRecords = [];
  let activeIndex = -1;

  function clearActive() {
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
  }

  function setActive(index, { scroll = true } = {}) {
    if (!optionRecords.length) return;
    const next = ((index % optionRecords.length) + optionRecords.length) % optionRecords.length;
    if (next === activeIndex) return;

    const previous = optionRecords[activeIndex]?.el;
    if (previous) {
      previous.classList.remove('is-active');
      previous.setAttribute('aria-selected', 'false');
    }

    activeIndex = next;
    const current = optionRecords[activeIndex];
    current.el.classList.add('is-active');
    current.el.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', current.id);
    if (scroll && typeof current.el.scrollIntoView === 'function') {
      current.el.scrollIntoView({ block: 'nearest' });
    }
  }

  function optionNode(record) {
    const thumb = record.kind !== 'title' ? null : (record.cover
      ? h('img', {
        class: 'search-suggestions__thumb',
        src: record.cover,
        alt: '',
        loading: 'lazy',
        decoding: 'async',
        referrerpolicy: 'no-referrer',
      })
      : h('span', { class: 'search-suggestions__thumb search-suggestions__thumb--empty', 'aria-hidden': 'true' }, '—'));

    let meta = null;
    if (record.meta && record.meta.length) {
      const metaParts = [];
      record.meta.forEach((part, index) => {
        if (index) metaParts.push(h('span', { class: 'search-suggestions__dot', 'aria-hidden': 'true' }, '·'));
        metaParts.push(h('span', {}, part));
      });
      meta = h('span', { class: 'search-suggestions__meta' }, metaParts);
    }

    const node = h('li', {
      id: record.id,
      class: 'search-suggestions__option',
      role: 'option',
      'aria-selected': 'false',
      onMouseenter: () => setActive(record.index, { scroll: false }),
      onMousedown: (event) => event.preventDefault(),
      onClick: (event) => {
        event.preventDefault();
        activate(record);
      },
    },
      thumb,
      h('span', { class: 'search-suggestions__body' },
        h('span', { class: 'search-suggestions__label', text: record.label }),
        meta,
      ),
      record.hint ? h('span', { class: 'search-suggestions__hint', text: record.hint }) : null,
    );
    record.el = node;
    return node;
  }

  function groupNode(label, records, status = '') {
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const headingId = `${uid}-group-${slug}`;
    const options = records.map(optionNode);
    if (status && !records.length) {
      options.push(h('li', {
        class: 'search-suggestions__status',
        role: 'presentation',
        text: status,
      }));
    }
    return h('li', {
      class: 'search-suggestions__group',
      role: 'group',
      'aria-labelledby': headingId,
    },
      h('p', { id: headingId, class: 'search-suggestions__group-title', text: label }),
      h('ul', { class: 'search-suggestions__options', role: 'presentation' }, options),
    );
  }

  function renderPanel(model) {
    if (destroyed) return;

    optionRecords = [];
    const add = (descriptor) => {
      const record = {
        ...descriptor,
        id: `${uid}-option-${optionRecords.length + 1}`,
        index: optionRecords.length,
        el: null,
      };
      optionRecords.push(record);
      return record;
    };

    const query = asText(model.query).trim();
    const searchRecords = [
      { label: `Search for “${query}”`, hint: 'Query', path: `/search?q=${encodeURIComponent(query)}` },
      ...localShortcuts(query),
    ].map(add);
    const titleRecords = titleEntries(model.titles || []).map(add);
    const relatedRecords = relatedEntries(model.related || []).map(add);

    const groups = [groupNode('Search', searchRecords)];
    if (titleRecords.length || model.status) groups.push(groupNode('Titles', titleRecords, model.status || ''));
    if (relatedRecords.length) groups.push(groupNode('Related searches', relatedRecords));

    const listbox = h('ul', {
      id: listId,
      class: 'search-suggestions__list',
      role: 'listbox',
      'aria-label': 'Search suggestions',
    }, groups);

    panel.replaceChildren(listbox);
    clearActive();
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', listId);
  }

  function close() {
    if (destroyed) return;
    generation += 1;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    clearActive();
    optionRecords = [];
    panel.hidden = true;
    input.removeAttribute('aria-expanded');
    input.removeAttribute('aria-controls');
  }

  function focusInput() {
    try {
      input.focus({ preventScroll: true });
    } catch {
      input.focus();
    }
  }

  function activate(record) {
    if (!record || destroyed) return;
    close();
    navigateTo(record.path);
  }

  async function load(query, token) {
    if (destroyed || token !== generation || query !== currentQuery) return;
    let media = [];
    try {
      const result = await searchAnime({
        search: query,
        page: 1,
        perPage: 6,
        sort: ['SEARCH_MATCH', 'POPULARITY_DESC'],
      });
      media = Array.isArray(result?.media) ? result.media : [];
    } catch {
      // Offline/proxy errors: keep the local shortcuts, try again on next input.
      return;
    }
    if (destroyed || token !== generation || query !== currentQuery) return;

    setCached(query, media);
    const titles = media.filter((entry) => entry && isNumericId(entry.id));
    renderPanel({
      query,
      titles,
      related: media,
      status: titles.length ? '' : NO_TITLES,
    });
  }

  function update(value) {
    if (destroyed) return;
    const query = asText(value).trim();
    currentQuery = query;
    const token = ++generation;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    if (!query) {
      close();
      return;
    }

    const cached = getCached(query);
    if (cached) {
      renderPanel({
        query,
        titles: cached,
        related: cached,
        status: cached.length ? '' : NO_TITLES,
      });
      return;
    }

    // Immediate local preview; the AniList preview follows after the debounce.
    renderPanel({ query, titles: [], related: [], status: '' });
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void load(query, token);
    }, DEBOUNCE_MS);
  }

  function onInput() {
    update(input.value);
  }

  function onKeydown(event) {
    if (destroyed || event.defaultPrevented || event.isComposing || panel.hidden) return;
    const key = event.key || '';

    if (key === 'ArrowDown') {
      event.preventDefault();
      setActive(activeIndex + 1);
    } else if (key === 'ArrowUp') {
      event.preventDefault();
      setActive(activeIndex - 1);
    } else if (key === 'Enter') {
      const record = optionRecords[activeIndex];
      if (!record) return;
      event.preventDefault();
      activate(record);
    } else if (key === 'Escape') {
      event.preventDefault();
      close();
      focusInput();
    }
    // Tab is left to the browser; Ctrl/Cmd+K remains owned by nav.js.
  }

  function onOutsidePointer(event) {
    if (panel.hidden) return;
    const target = event.target;
    if (target instanceof Node && clickZone.contains(target)) return;
    close();
  }

  function setQuery(value) {
    if (destroyed) return;
    const next = asText(value);
    if (input.value !== next) input.value = next;
    update(input.value);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    generation += 1;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    input.removeEventListener('input', onInput);
    input.removeEventListener('keydown', onKeydown);
    if (form) form.removeEventListener('submit', close);
    document.removeEventListener('pointerdown', onOutsidePointer);

    panel.remove();
    if (priorRole === null) input.removeAttribute('role');
    else input.setAttribute('role', priorRole);
    if (priorAutocomplete === null) input.removeAttribute('aria-autocomplete');
    else input.setAttribute('aria-autocomplete', priorAutocomplete);
    input.removeAttribute('aria-expanded');
    input.removeAttribute('aria-controls');
    input.removeAttribute('aria-activedescendant');
    optionRecords = [];
  }

  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeydown);
  if (form) form.addEventListener('submit', close);
  document.addEventListener('pointerdown', onOutsidePointer);

  return { setQuery, close, destroy };
}
