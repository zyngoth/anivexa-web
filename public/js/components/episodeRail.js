// Episode rail — grid on the title page, list on the watch page.
// Episode identity is always the opaque `episode.id`, never an incremented integer.
import { toast } from './toast.js';

const MAX_MISSING_TILES = 240;
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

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

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function railIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', kind === 'grid'
    ? 'M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z'
    : 'M2 3h12v2H2zM2 7h12v2H2zM2 11h12v2H2z');
  svg.append(path);
  return svg;
}

/**
 * mountEpisodeRail(container, {episodes, currentId, watchedIds, onSelect, referenceCount,
 *   mode, progressByEpisode, completion, onResume})
 *   -> { destroy() }
 *
 * `mode` defaults to 'grid'; watch.js passes 'list'. Extra optional keys
 * `audio`, `provider` and `currentEpisode` only influence which duplicate
 * (sub/dub or cross-provider) episode wins a given episode number.
 *
 * `progressByEpisode` is the nested store map keyed by opaque episode id (or
 * string episode number). `completion` is a derived summary:
 *   { streak, completed, partial, total, next } — `next` is the first gap.
 */
export function mountEpisodeRail(container, options = {}) {
  const {
    episodes = [],
    currentId = null,
    watchedIds = [],
    onSelect = () => {},
    referenceCount = 0,
    audio = null,
    provider = null,
    progressByEpisode = null,
    completion = null,
    onResume = null,
  } = options;

  let mode = options.mode === 'list' ? 'list' : 'grid';
  let destroyed = false;
  let searchInput = null;
  let countNode = null;
  const cleanups = [];
  const listen = (target, type, handler, opts) => {
    target.addEventListener(type, handler, opts);
    cleanups.push(() => target.removeEventListener(type, handler, opts));
  };
  const root = el('div', { class: `watch-rail watch-rail--${mode}` });
  container.replaceChildren(root);

  const watched = new Set(
    (Array.isArray(watchedIds) ? watchedIds : watchedIds instanceof Set ? [...watchedIds] : [])
      .map((value) => String(value))
  );
  const have = Array.isArray(episodes) ? episodes.filter((ep) => ep && ep.id != null) : [];
  const current = have.find((ep) => String(ep.id) === String(currentId)) || null;

  // One tile per episode number. Prefer the exact current opaque id, then the
  // selected provider/audio, then sub over dub, then whatever came first.
  const byNumber = new Map();
  const score = (ep) => (
    (String(ep.id) === String(currentId) ? 100 : 0) +
    (provider && ep.provider === provider ? 20 : 0) +
    (audio && (ep.audio || current?.audio) === audio ? 10 : 0) +
    (ep.audio === 'sub' ? 1 : 0)
  );
  for (const ep of have) {
    const key = num(ep.number, num(ep.sourceNumber));
    if (!key) continue;
    const prior = byNumber.get(key);
    if (!prior || score(ep) > score(prior)) byNumber.set(key, ep);
  }

  const maxKnown = Math.max(0, ...[...byNumber.keys()]);
  const currentNumber = num(current?.number);
  const reference = Math.max(num(referenceCount), maxKnown, currentNumber);
  const missingLimit = Math.min(reference, Math.max(maxKnown, currentNumber) + 12, MAX_MISSING_TILES);
  const missing = [];
  for (let n = 1; n <= missingLimit; n += 1) {
    if (!byNumber.has(n)) missing.push(n);
  }

  const bench = el('div', { class: 'watch-rail__bench' });
  const list = el('div', {
    class: 'watch-rail__list',
    'aria-label': `Episodes, ${mode} view`,
  });

  function isWatched(ep) {
    return watched.has(String(ep.id)) || watched.has(String(ep.number)) || (ep.number && watched.has(`ep:${ep.number}`));
  }

  function progressFor(ep) {
    if (!progressByEpisode || typeof progressByEpisode !== 'object') return null;
    const keys = [String(ep.id), String(ep.number), ep.number != null ? `ep:${ep.number}` : ''];
    for (const key of keys) {
      if (key && hasOwn(progressByEpisode, key)) return progressByEpisode[key];
    }
    return null;
  }

  function progressFraction(record) {
    const duration = Number(record?.duration) || 0;
    const seconds = Number(record?.seconds) || 0;
    if (duration <= 0 || seconds <= 0) return 0;
    return Math.min(1, seconds / duration);
  }

  function progressComplete(record) {
    if (!record) return false;
    if (record.completedAt) return true;
    return progressFraction(record) >= 0.9;
  }

  function episodeNode(ep, index = 0) {
    const number = num(ep.number, num(ep.sourceNumber));
    // Fractional numbers are real special episodes; keep their exact value in
    // the accessible name, title and data attributes, but show "SP" in the grid.
    const isSpecial = !Number.isInteger(number);
    const isCurrent = String(ep.id) === String(currentId);
    const record = progressFor(ep);
    const fraction = progressFraction(record);
    const complete = progressComplete(record);
    const classes = ['watch-ep', `watch-ep--${mode}`];
    if (isCurrent) classes.push('watch-ep--current');
    if (isWatched(ep)) classes.push('watch-ep--watched');
    if (record && fraction > 0 && !complete) classes.push('watch-ep--partial');
    if (complete) classes.push('watch-ep--complete');
    if (ep.filler) classes.push('watch-ep--filler');
    if (isSpecial) classes.push('watch-ep--special');
    const tags = [];
    if (ep.filler) tags.push(el('span', { class: 'watch-ep__tag', text: 'Filler' }));
    if (ep.uncensored) tags.push(el('span', { class: 'watch-ep__tag', text: 'Uncensored' }));
    if (ep.audio && mode === 'grid') tags.push(el('span', { class: 'watch-ep__tag watch-ep__tag--audio', text: ep.audio.toUpperCase() }));

    let heat = null;
    if (record && (fraction > 0 || complete)) {
      const fill = el('span');
      fill.style.setProperty('--watch-ep-heat', `${complete ? 100 : Math.round(fraction * 100)}%`);
      heat = el('span', { class: 'watch-ep__heat', 'aria-hidden': 'true' }, fill);
    }
    const progressNote = complete ? ', complete'
      : record && fraction > 0 ? `, ${Math.round(fraction * 100)}% watched` : '';

    const node = el('button', {
      type: 'button',
      class: classes.join(' '),
      'aria-label': `Episode ${number}${ep.title ? `: ${ep.title}` : ''}${isCurrent ? ', now playing' : ''}${isWatched(ep) ? ', watched' : ''}${progressNote}`,
      'aria-current': isCurrent ? 'true' : null,
      'title': isSpecial ? `Episode ${number}${ep.title ? `: ${ep.title}` : ''}` : null,
      'data-episode-id': String(ep.id),
      'data-number': number,
      onclick: () => {
        if (destroyed) return;
        watched.add(String(ep.id));
        onSelect(ep);
      },
    },
      el('span', { class: 'watch-ep__num mono', text: isSpecial ? 'SP' : String(number) }),
      el('span', { class: 'watch-ep__body' },
        el('span', { class: 'watch-ep__title', text: ep.title || `Episode ${number}`, title: ep.title || `Episode ${number}` }),
        tags.length ? el('span', { class: 'watch-ep__tags' }, ...tags) : null,
      ),
      mode === 'list' && ep.duration ? el('span', { class: 'watch-ep__duration mono', text: formatDuration(ep.duration) }) : null,
      heat,
    );
    // Bounded stagger index keeps very long rails from trailing off-screen.
    node.style.setProperty('--watch-ep-index', String(Math.min(Math.max(index, 0), 24)));
    return node;
  }

  function missingNode(number, index = 0) {
    const node = el('div', {
      class: `watch-ep watch-ep--${mode} watch-ep--missing`,
      role: 'note',
      'aria-label': `Episode ${number}: Not on this provider`,
      title: 'Not on this provider',
      'data-number': number,
    },
      el('span', { class: 'watch-ep__num mono', text: String(number) }),
      el('span', { class: 'watch-ep__body' },
        el('span', { class: 'watch-ep__title muted', text: 'Not on this provider' }),
      ),
    );
    node.style.setProperty('--watch-ep-index', String(Math.min(Math.max(index, 0), 24)));
    return node;
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const mins = Math.floor(total / 60);
    return `${mins}:${String(total % 60).padStart(2, '0')}`;
  }

  function visibleNumbers() {
    const raw = String(searchInput?.value || '').trim().toLowerCase();
    if (!raw) return null;
    const all = [...new Set([...byNumber.keys(), ...missing])].sort((a, b) => a - b);
    if (/^\d+$/.test(raw)) {
      const wanted = Math.floor(Number(raw));
      return all.filter((number) => Math.floor(number) === wanted);
    }
    return all.filter((number) => (
      String(number).includes(raw) || String(byNumber.get(number)?.title || '').toLowerCase().includes(raw)
    ));
  }

  function updateCount(shown, filtering) {
    if (!countNode) return;
    countNode.textContent = filtering
      ? `${shown}\u00A0shown · ${byNumber.size}\u00A0playable`
      : `${byNumber.size}\u00A0playable${reference ? ` ·\u00A0${reference}\u00A0total` : ''}`;
  }

  function renderList() {
    list.replaceChildren();
    const filtered = visibleNumbers();
    const numbers = filtered || [...new Set([...byNumber.keys(), ...missing])].sort((a, b) => a - b);
    numbers.forEach((number, index) => {
      const ep = byNumber.get(number);
      list.append(ep ? episodeNode(ep, index) : missingNode(number, index));
    });
    if (!numbers.length) {
      list.append(el('div', {
        class: 'empty-state watch-rail__empty',
        text: filtered ? 'No episodes match that search.' : 'No episode list available from this provider.',
      }));
    }
    updateCount(numbers.length, Boolean(filtered));
    root.className = `watch-rail watch-rail--${mode}`;
    for (const button of bench.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
      button.classList.toggle('chip--active', button.dataset.mode === mode);
    }
  }

  countNode = el('span', {
    class: 'watch-rail__count muted',
    text: `${byNumber.size}\u00A0playable${reference ? ` ·\u00A0${reference}\u00A0total` : ''}`,
  });
  const title = el('div', { class: 'watch-rail__title' },
    el('strong', { text: 'Episodes' }), countNode,
  );

  const summary = el('div', { class: 'watch-rail__summary' });
  if (completion && Number(completion.total) > 0) {
    const streak = Math.max(0, Number(completion.streak) || 0);
    const completed = Math.max(0, Number(completion.completed) || 0);
    const total = Math.max(0, Number(completion.total) || 0);
    const percent = total ? Math.round((completed / total) * 100) : 0;
    const fill = el('span');
    fill.style.setProperty('--watch-rail-completion', `${percent}%`);
    const bar = el('span', {
      class: 'watch-rail__completion',
      role: 'progressbar',
      'aria-label': 'Complete episodes',
      'aria-valuemin': '0',
      'aria-valuemax': String(total),
      'aria-valuenow': String(completed),
    }, fill);
    summary.append(
      el('span', {
        class: 'watch-rail__streak chip',
        title: `${streak} consecutive episode${streak === 1 ? '' : 's'} complete`,
      }, el('span', { class: 'mono', text: String(streak) }), ' streak'),
      bar,
      el('span', { class: 'watch-rail__completion-count muted' },
        el('span', { class: 'mono', text: String(completed) }), ' / ',
        el('span', { class: 'mono', text: String(total) }), ' done'),
    );
    if (typeof onResume === 'function' && completion?.next) {
      summary.append(el('button', {
        type: 'button',
        class: 'watch-rail__resume',
        'aria-label': `Resume from last gap: episode ${completion.next.number ?? completion.next.id}`,
        onclick: () => { if (!destroyed) onResume(completion.next); },
      }, 'Resume from last gap'));
    }
  }

  // Search and layout live in one fixed-height row: text filters inline, a
  // numeric query can still jump straight to an opaque episode id on Enter.
  if (byNumber.size > 1 || reference > 1) {
    searchInput = el('input', {
      class: 'input watch-rail__search-input',
      type: 'search',
      placeholder: 'Search episodes…',
      'aria-label': `Search episodes by number or title${reference ? `, 1 to ${reference}` : ''}`,
      title: 'Search by episode number or title; enter a number to jump',
      oninput: () => renderList(),
      onkeydown: (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const raw = String(searchInput.value || '').trim();
        if (!/^\d+$/.test(raw)) return;
        const number = Math.floor(Number(raw));
        const target = byNumber.get(number);
        if (!target) {
          toast(`Episode ${number} is not on this provider`, { type: 'info' });
          return;
        }
        watched.add(String(target.id));
        onSelect(target);
        searchInput.value = '';
        renderList();
      },
    });
    bench.append(el('div', { class: 'watch-rail__search' }, searchInput));
  }

  // Icon-only layout toggle stays compact; accessible names carry the meaning.
  if (byNumber.size + missing.length > 4) {
    const modes = el('div', { class: 'watch-rail__modes', role: 'group', 'aria-label': 'Episode layout' });
    for (const value of ['grid', 'list']) {
      const name = `${value[0].toUpperCase()}${value.slice(1)} view`;
      const button = el('button', {
        type: 'button',
        class: `chip watch-rail__mode${mode === value ? ' chip--active' : ''}`,
        'data-mode': value,
        'aria-pressed': String(mode === value),
        'aria-label': name,
        title: name,
        onclick: () => {
          if (destroyed || mode === value) return;
          mode = value;
          renderList();
        },
      }, railIcon(value));
      modes.append(button);
    }
    bench.append(modes);
  }

  root.append(el('div', { class: 'watch-rail__head' }, title, summary, bench), list);
  renderList();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const off of cleanups) off();
      cleanups.length = 0;
      root.remove();
      container.replaceChildren();
    },
  };
}

export default mountEpisodeRail;
