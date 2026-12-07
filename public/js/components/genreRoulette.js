// Genre Roulette 2.0 — filtered surprise picker for the topbar.
// The panel uses the native popover API where available and a small manual
// fallback (hidden attribute + class) elsewhere. No external polyfill.
import * as appConfig from '../config.js';
import { searchAnime } from '../api.js';
import { navigate } from '../router.js';
import { h } from '../utils.js';
import { toast } from './toast.js';

// GENRES / FORMATS are owned by config.js. A namespace import keeps this module
// loadable even if the parent has not added those exports yet.
const GENRES = Array.isArray(appConfig.GENRES) ? appConfig.GENRES : [];
const FORMATS = Array.isArray(appConfig.FORMATS) ? appConfig.FORMATS : [];

const POPOVER_SUPPORTED = typeof HTMLElement !== 'undefined' &&
  'popover' in HTMLElement.prototype &&
  typeof HTMLElement.prototype.showPopover === 'function' &&
  typeof HTMLElement.prototype.hidePopover === 'function';

let instanceCount = 0;

function rouletteIcon() {
  return h('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    focusable: 'false',
    'aria-hidden': 'true',
  },
    h('rect', { x: 3, y: 5, width: 15, height: 15, rx: 3 }),
    h('circle', { cx: 7.5, cy: 9.5, r: 1, fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: 13.5, cy: 9.5, r: 1, fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: 10.5, cy: 12.5, r: 1, fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: 7.5, cy: 15.5, r: 1, fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: 13.5, cy: 15.5, r: 1, fill: 'currentColor', stroke: 'none' }),
    h('path', {
      d: 'M19.5 2 20.2 4.4 22.6 5.1 20.2 5.8 19.5 8.2 18.8 5.8 16.4 5.1 18.8 4.4 19.5 2Z',
      fill: 'currentColor',
      stroke: 'none',
    }),
  );
}

function titleOf(media) {
  return media?.title?.english || media?.title?.romaji || media?.title?.native || 'Untitled';
}

function formatLabel(value) {
  const key = String(value || '');
  const pair = FORMATS.find((entry) => Array.isArray(entry) && entry[0] === key);
  if (pair) return String(pair[1]);
  return key.replace(/_/g, ' ').trim().replace(/\b\w/g, (char) => char.toUpperCase());
}

function coverUrl(media) {
  const source = media?.coverImage?.extraLarge || media?.coverImage?.large || '';
  return typeof source === 'string' && /^https?:\/\//i.test(source) ? source : '';
}

/**
 * Append a genre-roulette trigger and its popover to an existing container.
 * `options.onNavigate(path)` overrides the default router navigation.
 * Returns { button, destroy() }.
 */
export function mountGenreRoulette(container, options = {}) {
  if (!container || typeof container.appendChild !== 'function') {
    return { button: null, destroy() {} };
  }

  instanceCount += 1;
  const uid = `av-roulette-${instanceCount}`;
  const panelId = `${uid}-panel`;
  const controller = new AbortController();
  const { signal } = controller;

  let destroyed = false;
  let spinning = false;
  let spinToken = 0;

  const button = h('button', {
    class: 'btn btn--icon has-tooltip roulette-trigger',
    id: `${uid}-trigger`,
    type: 'button',
    'aria-label': 'Genre roulette',
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    'aria-controls': panelId,
    title: 'Genre roulette',
    dataset: { tooltip: 'Genre roulette', rouletteTrigger: '' },
    ...(POPOVER_SUPPORTED ? { popovertarget: panelId } : {}),
  }, rouletteIcon());

  const genreId = `${uid}-genre`;
  const formatId = `${uid}-format`;
  const yearId = `${uid}-year`;

  const genreSelect = h('select', { class: 'select roulette-select', id: genreId, name: 'genre' },
    h('option', { value: '' }, 'Any genre'),
    GENRES.filter((entry) => typeof entry === 'string' && entry.trim())
      .map((entry) => h('option', { value: entry }, entry)),
  );

  const formatSelect = h('select', { class: 'select roulette-select', id: formatId, name: 'format' },
    h('option', { value: '' }, 'Any format'),
    FORMATS.filter((entry) => Array.isArray(entry) && entry[0] && entry[1])
      .map(([value, label]) => h('option', { value: String(value) }, String(label))),
  );

  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: Math.max(1, currentYear - 1960 + 1) }, (_, index) => currentYear - index);
  const yearSelect = h('select', { class: 'select roulette-select', id: yearId, name: 'year' },
    h('option', { value: '' }, 'Any year'),
    years.map((year) => h('option', { value: String(year) }, String(year))),
  );

  const spinButton = h('button', {
    class: 'btn btn--primary roulette-spin',
    type: 'submit',
  }, 'Spin');

  const closeButton = h('button', {
    class: 'btn btn--icon roulette-close',
    type: 'button',
    'aria-label': 'Close genre roulette',
    title: 'Close',
  }, '×');

  const status = h('p', {
    class: 'roulette-status',
    role: 'status',
    'aria-live': 'polite',
    hidden: true,
  });
  const result = h('div', { class: 'roulette-result', dataset: { slot: 'result' } },
    h('p', { class: 'roulette-hint' }, 'Set your filters, then spin for a surprise.'),
  );

  const form = h('form', { class: 'roulette-form', novalidate: true },
    h('div', { class: 'roulette-form__grid' },
      h('div', { class: 'roulette-field' },
        h('label', { class: 'roulette-label', for: genreId }, 'Genre'),
        genreSelect,
      ),
      h('div', { class: 'roulette-field' },
        h('label', { class: 'roulette-label', for: formatId }, 'Format'),
        formatSelect,
      ),
      h('div', { class: 'roulette-field roulette-field--year' },
        h('label', { class: 'roulette-label', for: yearId }, 'Year'),
        yearSelect,
      ),
      spinButton,
    ),
    status,
    result,
  );

  const panel = h('div', {
    class: 'roulette-popover',
    id: panelId,
    role: 'dialog',
    'aria-label': 'Genre roulette',
    ...(POPOVER_SUPPORTED ? { popover: 'auto' } : { hidden: true }),
  },
    h('div', { class: 'roulette-head' },
      h('div', {},
        h('p', { class: 'eyebrow' }, 'Discovery'),
        h('h2', { class: 'roulette-title' }, 'Genre roulette'),
      ),
      closeButton,
    ),
    form,
  );

  container.appendChild(button);
  container.appendChild(panel);

  function setStatus(message) {
    status.textContent = message || '';
    status.hidden = !message;
  }

  function isOpen() {
    return POPOVER_SUPPORTED ? panel.matches(':popover-open') : !panel.hidden;
  }

  function syncExpanded() {
    button.setAttribute('aria-expanded', String(isOpen()));
  }

  function openPanel() {
    if (POPOVER_SUPPORTED) {
      if (!isOpen()) panel.showPopover();
    } else {
      panel.hidden = false;
      panel.classList.add(':popover-open');
    }
    syncExpanded();
    genreSelect.focus({ preventScroll: true });
  }

  function closePanel() {
    if (POPOVER_SUPPORTED) {
      if (isOpen()) panel.hidePopover();
    } else {
      panel.hidden = true;
      panel.classList.remove(':popover-open');
    }
    syncExpanded();
  }

  function renderNotice(title = 'No matches', message = 'Try wider filters') {
    const again = h('button', { class: 'btn btn--ghost roulette-again', type: 'button' }, 'Spin again');
    again.addEventListener('click', () => { void spin(); }, { signal });
    result.replaceChildren(
      h('div', { class: 'roulette-notice', role: 'status' },
        h('p', { class: 'roulette-notice__title', text: title }),
        h('p', { class: 'roulette-notice__text', text: message }),
        again,
      ),
    );
  }

  function renderReveal(media) {
    const id = media.id;
    const title = titleOf(media);
    const cover = coverUrl(media);
    const coverNode = cover
      ? h('img', {
        class: 'roulette-reveal__cover',
        src: cover,
        alt: '',
        loading: 'lazy',
        decoding: 'async',
        referrerpolicy: 'no-referrer',
      })
      : h('span', { class: 'roulette-reveal__cover roulette-reveal__cover--empty', 'aria-hidden': 'true' }, 'No art');

    const meta = [h('span', {}, formatLabel(media.format) || 'Format unavailable')];
    const year = Number(media?.startDate?.year);
    if (Number.isInteger(year) && year > 0) {
      meta.push(h('span', { class: 'roulette-reveal__dot', 'aria-hidden': 'true' }, '·'));
      meta.push(h('span', { class: 'mono' }, String(year)));
    }

    const open = h('button', { class: 'btn btn--primary roulette-open', type: 'button' }, 'Open title');
    const again = h('button', { class: 'btn btn--ghost roulette-again', type: 'button' }, 'Spin again');
    open.addEventListener('click', () => {
      const path = `/anime/${encodeURIComponent(id)}`;
      try {
        if (typeof options.onNavigate === 'function') options.onNavigate(path);
        else navigate(path);
      } finally {
        closePanel();
        toast(`Roulette picked ${title}`, { type: 'success' });
      }
    }, { signal });
    again.addEventListener('click', () => { void spin(); }, { signal });

    const reveal = h('article', { class: 'roulette-reveal', dataset: { role: 'reveal' } },
      h('div', { class: 'roulette-reveal__inner' },
        h('div', { class: 'roulette-reveal__top' },
          coverNode,
          h('div', { class: 'roulette-reveal__body' },
            h('p', { class: 'eyebrow' }, 'Your pick'),
            h('h3', { class: 'roulette-reveal__title', text: title }),
            h('p', { class: 'roulette-reveal__meta' }, meta),
          ),
        ),
        h('div', { class: 'roulette-reveal__actions' }, open, again),
      ),
    );

    result.replaceChildren(reveal);
    window.AnivexaMotion?.pulseElement?.(reveal, 'roulette-reveal-pulse');
    open.focus({ preventScroll: true });
  }

  async function spin() {
    if (spinning || destroyed) return;
    spinning = true;
    const token = ++spinToken;
    spinButton.disabled = true;
    spinButton.setAttribute('aria-busy', 'true');
    result.replaceChildren();
    setStatus('Finding a title…');

    try {
      const year = Number(yearSelect.value) || undefined;
      const { media } = await searchAnime({
        genre: genreSelect.value,
        format: formatSelect.value,
        year,
        sort: 'POPULARITY_DESC',
        page: 1 + Math.floor(Math.random() * 5),
        perPage: 24,
      });
      if (destroyed || token !== spinToken) return;

      const pool = (Array.isArray(media) ? media : []).filter((item) => item && item.id);
      setStatus('');
      if (!pool.length) {
        renderNotice();
        return;
      }
      renderReveal(pool[Math.floor(Math.random() * pool.length)]);
    } catch (error) {
      if (destroyed || token !== spinToken) return;
      setStatus('');
      renderNotice('Could not load titles', 'Try again in a moment.');
      toast(`Roulette could not load titles: ${error?.message || 'unknown error'}`, { type: 'error' });
    } finally {
      if (!destroyed && token === spinToken) {
        spinning = false;
        spinButton.disabled = false;
        spinButton.removeAttribute('aria-busy');
      }
    }
  }

  function onTriggerClick() {
    if (!POPOVER_SUPPORTED) {
      if (isOpen()) closePanel();
      else openPanel();
    }
  }

  function onToggle() {
    if (!POPOVER_SUPPORTED) return;
    const open = panel.matches(':popover-open');
    button.setAttribute('aria-expanded', String(open));
    if (open) genreSelect.focus({ preventScroll: true });
    else if (panel.contains(document.activeElement)) button.focus({ preventScroll: true });
  }

  function onOutsidePointer(event) {
    if (panel.hidden) return;
    if (event.target instanceof Node && (button.contains(event.target) || panel.contains(event.target))) return;
    closePanel();
  }

  function onEscape(event) {
    if (event.key !== 'Escape' || panel.hidden) return;
    closePanel();
    button.focus({ preventScroll: true });
  }

  button.addEventListener('click', onTriggerClick, { signal });
  closeButton.addEventListener('click', closePanel, { signal });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void spin();
  }, { signal });
  panel.addEventListener('toggle', onToggle, { signal });

  if (!POPOVER_SUPPORTED) {
    document.addEventListener('pointerdown', onOutsidePointer, { signal });
    document.addEventListener('keydown', onEscape, { signal });
    syncExpanded();
  }

  return {
    button,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      spinToken += 1;
      controller.abort();
      if (POPOVER_SUPPORTED && panel.isConnected) {
        try {
          if (panel.matches(':popover-open')) panel.hidePopover();
        } catch { /* Already closed by the browser. */ }
      }
      button.remove();
      panel.remove();
    },
  };
}
