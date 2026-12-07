import { h, classNames } from '../utils.js';
import { navigate, getRoute } from '../router.js';
import { mountGenreRoulette } from './genreRoulette.js';
import { mountSearchSuggestions } from './searchSuggestions.js';
import { toast } from './toast.js';
import { currentUser, isAdmin, subscribe as subscribeAuth } from '../auth.js';
import { getSettings, setSetting, subscribe as subscribeStore } from '../store.js';
import { isPaused, motionEnabled, reducedMotion, setPaused } from '../motion.js';

const ICONS = {
  discover: [
    ['path', { d: 'M3 10.5 12 3.5l9 7' }],
    ['path', { d: 'M5.5 9.5V20h13V9.5' }],
    ['path', { d: 'M9.5 20v-6h5v6' }],
  ],
  search: [
    ['circle', { cx: 11, cy: 11, r: 6.5 }],
    ['path', { d: 'm16 16 5 5' }],
  ],
  library: [
    ['rect', { x: 3, y: 4, width: 7, height: 16, rx: 1.5 }],
    ['rect', { x: 14, y: 4, width: 7, height: 16, rx: 1.5 }],
  ],
  calendar: [
    ['rect', { x: 3, y: 5, width: 18, height: 16, rx: 2 }],
    ['path', { d: 'M8 3v4M16 3v4M3 10h18' }],
  ],
  settings: [
    ['path', { d: 'M4 7h16M4 12h16M4 17h16' }],
    ['circle', { cx: 9, cy: 7, r: 2.2 }],
    ['circle', { cx: 15, cy: 12, r: 2.2 }],
    ['circle', { cx: 8, cy: 17, r: 2.2 }],
  ],
  dice: [
    ['rect', { x: 4, y: 4, width: 16, height: 16, rx: 3 }],
    ['circle', { cx: 8.5, cy: 8.5, r: 1.1, fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: 15.5, cy: 8.5, r: 1.1, fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: 12, cy: 12, r: 1.1, fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: 8.5, cy: 15.5, r: 1.1, fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: 15.5, cy: 15.5, r: 1.1, fill: 'currentColor', stroke: 'none' }],
  ],
  sparkle: [
    ['path', { d: 'M12 2.5 13.9 9l6.6 1.9-6.6 1.9L12 19.5 10.1 12.8 3.5 11l6.6-1.9L12 2.5Z' }],
  ],
  user: [
    ['circle', { cx: 12, cy: 8, r: 3.5 }],
    ['path', { d: 'M5 20c0-3.4 3.1-5.5 7-5.5s7 2.1 7 5.5' }],
  ],
  pause: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M9.5 8.5v7M14.5 8.5v7' }],
  ],
  play: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'm10 8 7 4-7 4Z', fill: 'currentColor', stroke: 'none' }],
  ],
};

function icon(name) {
  const svg = h('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    focusable: 'false',
    'aria-hidden': 'true',
  });
  for (const [tag, attrs] of ICONS[name] || []) svg.appendChild(h(tag, attrs));
  return svg;
}

const PRIMARY_ITEMS = [
  { name: 'discover', href: '/', label: 'Discover', icon: 'discover' },
  { name: 'library', href: '/library', label: 'Library', icon: 'library' },
  { name: 'calendar', href: '/calendar', label: 'Calendar', icon: 'calendar' },
  { name: 'account', href: '/account', label: 'Account', icon: 'user' },
];

const MOBILE_ITEMS = [
  ...PRIMARY_ITEMS,
  { name: 'settings', href: '/settings', label: 'Settings', icon: 'settings' },
];

/** Final label + accessible description for the account link. */
function accountLinkState() {
  const user = currentUser();
  const admin = isAdmin();
  const label = user ? (admin ? 'Admin' : 'Account') : 'Sign in';
  return {
    label,
    description: user ? `${label} account` : 'Sign in to your account',
  };
}

let instanceCount = 0;

function isTyping(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' ||
    target.isContentEditable === true || target.getAttribute?.('role') === 'textbox';
}

function activeRouteName(route) {
  if (!route) return 'discover';
  if (route.name === 'status' || route.name === 'tools') return 'settings';
  return route.name;
}

/** Mount the desktop topbar and mobile bottom tabs into `container`. */
export function mountNav(container) {
  if (!container) return { update() {}, destroy() {} };

  instanceCount += 1;
  const searchId = `av-global-search-${instanceCount}`;
  const linkRegistry = [];

  const makeLink = (item, baseClass) => {
    // The account link renders its resolved auth label immediately so the DOM
    // never flashes a placeholder before refreshAuthUi runs.
    const account = item.name === 'account' ? accountLinkState() : null;
    const el = h('a', {
      class: classNames(baseClass, 'nav-link'),
      href: item.href,
      'data-link': '',
      dataset: { route: item.name },
      ...(account ? { 'aria-label': account.description, title: account.description } : {}),
    },
      h('span', { class: 'nav-link__icon', 'aria-hidden': 'true' }, icon(item.icon || item.name)),
      h('span', { class: 'nav-link__label' }, account ? account.label : item.label),
    );
    linkRegistry.push({ name: item.name, el });
    return el;
  };

  const searchInput = h('input', {
    id: searchId,
    class: 'input nav-search__input',
    type: 'search',
    name: 'q',
    placeholder: 'Search anime…',
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
    enterkeyhint: 'search',
    'aria-keyshortcuts': 'Control+K Meta+K /',
  });

  const searchForm = h('form', {
    class: 'nav-search__form',
    action: '/search',
    method: 'GET',
    onSubmit: (event) => {
      if (event.isComposing) return;
      event.preventDefault();
      const query = searchInput.value.trim();
      suggestions.close();
      navigate(`/search${query ? `?q=${encodeURIComponent(query)}` : ''}`);
    },
  },
    h('label', { class: 'sr-only', for: searchId }, 'Search anime'),
    searchInput,
    h('kbd', { class: 'nav-search__kbd', 'aria-hidden': 'true' }, '⌘K'),
    h('button', {
      class: 'btn btn--icon has-tooltip',
      type: 'submit',
      'aria-label': 'Submit search',
      title: 'Submit search',
      'data-tooltip': 'Submit search',
    }, icon('search')),
  );

  const suggestions = mountSearchSuggestions(searchInput, {
    form: searchForm,
    onNavigate: navigate,
  });

  function motionButtonState() {
    if (reducedMotion()) {
      return { label: 'Motion follows system setting', glyph: 'play', disabled: true };
    }
    if (!motionEnabled()) return { label: 'Play motion', glyph: 'play', disabled: false };
    return { label: 'Pause motion', glyph: 'pause', disabled: false };
  }

  const initialMotionState = motionButtonState();
  const motionButton = h('button', {
    class: 'btn btn--icon has-tooltip',
    id: 'motion-toggle',
    type: 'button',
    'aria-label': initialMotionState.label,
    title: initialMotionState.label,
    'data-tooltip': initialMotionState.label,
    onClick: () => {
      if (reducedMotion()) return;
      setPaused(!isPaused());
      refreshMotionButton();
      toast(isPaused() ? 'Motion paused.' : 'Motion on.', { type: 'info' });
      window.dispatchEvent(new CustomEvent('av:motion:change'));
    },
  }, icon(initialMotionState.glyph));

  function refreshMotionButton() {
    const state = motionButtonState();
    motionButton.disabled = state.disabled;
    motionButton.setAttribute('aria-label', state.label);
    motionButton.title = state.label;
    motionButton.dataset.tooltip = state.label;
    motionButton.replaceChildren(icon(state.glyph));
  }

  refreshMotionButton();
  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change', () => {
    refreshMotionButton();
    window.dispatchEvent(new CustomEvent('av:motion:change'));
  });

  function applyDisplaySettings() {
    const settings = getSettings() || {};
    document.documentElement.dataset.theme = settings.theme === 'light' ? 'light' : 'dark';
    if (settings.adultMode === true) document.documentElement.dataset.adultMode = 'on';
    else delete document.documentElement.dataset.adultMode;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      themeColor.content = settings.adultMode === true
        ? '#16040A'
        : settings.theme === 'light' ? '#F7F2F6' : '#0B0D12';
    }
  }

  function adultEnabled() {
    try {
      return getSettings().adultMode === true;
    } catch {
      return false;
    }
  }

  function setAdultMode(enabled) {
    if (enabled) {
      const previous = getSettings().hideMature !== false;
      setSetting('adultModePreviousHideMature', previous);
      setSetting('hideMature', false);
      setSetting('adultMode', true);
    } else {
      setSetting('adultMode', false);
      setSetting('hideMature', getSettings().adultModePreviousHideMature !== false);
    }
    refreshAdultButton();
  }

  const adultDialogTitleId = `av-adult-title-${instanceCount}`;
  const adultDialogDescId = `av-adult-desc-${instanceCount}`;
  const adultDialog = h('dialog', {
    class: 'adult-dialog',
    closedby: 'any',
    'aria-labelledby': adultDialogTitleId,
    'aria-describedby': adultDialogDescId,
  },
    h('form', { class: 'adult-dialog__form', method: 'dialog' },
      h('p', { class: 'manage-eyebrow', text: '18+ mode' }),
      h('h1', { class: 'adult-dialog__title', id: adultDialogTitleId, text: 'Turn on 18+ mode?' }),
      h('p', {
        class: 'adult-dialog__desc',
        id: adultDialogDescId,
        text: 'Catalog results will be filtered to adult-tagged AniList titles, and the whole app switches to the Krazii crimson theme. Turn it off again from the same button.',
      }),
      h('p', {
        class: 'adult-dialog__note',
        text: 'No explicit imagery is generated or hosted here; cover art and streams still come from the existing catalog sources.',
      }),
      h('div', { class: 'adult-dialog__actions' },
        h('button', { class: 'btn btn--ghost', type: 'submit', value: 'cancel', autofocus: true }, 'Cancel'),
        h('button', { class: 'btn btn--primary', type: 'submit', value: 'enable' }, 'Enable 18+ mode'),
      ),
    ),
  );

  const adultButton = h('button', {
    class: 'btn btn--ghost adult-toggle has-tooltip',
    id: 'adult-toggle',
    type: 'button',
    onClick: () => {
      if (adultEnabled()) {
        setAdultMode(false);
        toast('18+ mode off. Your usual catalog filters are back.', { type: 'info' });
        return;
      }
      if (typeof adultDialog.showModal === 'function') adultDialog.showModal();
      else if (window.confirm('Turn on 18+ mode?')) setAdultMode(true);
    },
  },
    h('span', { class: 'adult-toggle__badge', 'aria-hidden': 'true', text: '18+' }),
    h('span', { class: 'adult-toggle__label', text: '18+ Mode' }),
  );

  function refreshAdultButton() {
    const on = adultEnabled();
    adultButton.setAttribute('aria-pressed', String(on));
    const label = on ? 'Turn off 18+ mode' : 'Turn on 18+ mode';
    adultButton.setAttribute('aria-label', label);
    adultButton.title = label;
    adultButton.dataset.tooltip = label;
    const labelNode = adultButton.querySelector('.adult-toggle__label');
    if (labelNode) labelNode.textContent = on ? '18+ On' : '18+ Mode';
  }

  adultDialog.addEventListener('close', () => {
    const choice = adultDialog.returnValue;
    adultDialog.returnValue = '';
    if (choice !== 'enable') return;
    setAdultMode(true);
    toast('18+ mode on. Adult-tagged titles only.', { type: 'info' });
  });

  applyDisplaySettings();
  refreshAdultButton();
  const unsubscribeStore = subscribeStore(() => {
    applyDisplaySettings();
    refreshAdultButton();
  });

  const navIndicator = h('span', { class: 'nav-indicator', 'aria-hidden': 'true' });

  const topbar = h('header', { class: 'topbar' },
    h('a', { class: 'topbar__brand', href: '/', 'data-link': '' },
      h('span', { class: 'topbar__brand-mark', 'aria-hidden': 'true' }, icon('sparkle')),
      h('span', {}, 'Anivexa'),
    ),
    h('nav', { class: 'topbar__nav', 'aria-label': 'Primary' },
      navIndicator,
      PRIMARY_ITEMS.map((item) => makeLink(item, 'topbar__link')),
    ),
    h('div', { class: 'topbar__actions' },
      h('search', { class: 'nav-search' }, searchForm),
      motionButton,
      adultButton,
      (() => {
        const settingsLink = h('a', {
          class: 'btn btn--ghost nav-link',
          href: '/settings',
          'data-link': '',
          dataset: { route: 'settings' },
        }, 'Settings');
        linkRegistry.push({ name: 'settings', el: settingsLink });
        return settingsLink;
      })(),
    ),
  );

  const bottomTabs = h('nav', { class: 'bottom-tabs', 'aria-label': 'Mobile primary' },
    MOBILE_ITEMS.map((item) => makeLink(item, 'bottom-tabs__tab')),
  );

  function refreshAuthUi() {
    const admin = isAdmin();
    const { label: labelText, description } = accountLinkState();
    motionButton.hidden = !admin;
    for (const { name, el } of linkRegistry) {
      if (name !== 'account') continue;
      const label = el.querySelector('.nav-link__label');
      if (label) label.textContent = labelText;
      el.setAttribute('aria-label', description);
      el.title = description;
    }
    positionIndicator();
  }

  refreshAuthUi();
  const unsubscribeAuth = subscribeAuth(refreshAuthUi);

  const roulette = mountGenreRoulette(topbar.querySelector('.topbar__actions'), { onNavigate: navigate });

  container.replaceChildren(topbar, bottomTabs, adultDialog);

  function positionIndicator() {
    const nav = navIndicator.parentElement;
    const active = nav?.querySelector('.nav-link.is-active, .nav-link[aria-current="page"]');
    if (!active) {
      navIndicator.classList.remove('is-visible');
      navIndicator.style.inlineSize = '0px';
      return;
    }
    navIndicator.style.inlineSize = `${active.offsetWidth}px`;
    navIndicator.style.transform = `translateX(${active.offsetLeft}px)`;
    navIndicator.classList.add('is-visible');
  }

  function update(route = getRoute()) {
    const activeName = activeRouteName(route);
    for (const { name, el } of linkRegistry) {
      const isActive = name === activeName;
      el.classList.toggle('is-active', isActive);
      el.classList.toggle('nav-link--active', isActive);
      if (isActive) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    }
    const query = route?.name === 'search' ? route?.query?.q : null;
    if (typeof query === 'string') searchInput.value = query;
    positionIndicator();
  }

  function onKeyDown(event) {
    if (event.defaultPrevented) return;
    const key = event.key || '';
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key.toLowerCase() === 'k') {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && key === '/' && !isTyping(event.target)) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (key === 'Escape' && typeof document !== 'undefined' && document.activeElement === searchInput
      && searchInput.getAttribute('aria-expanded') !== 'true') {
      searchInput.blur();
    }
  }

  if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', positionIndicator);
  if (document.fonts?.ready) document.fonts.ready.then(positionIndicator).catch(() => {});
  update();

  return {
    update,
    focusSearch() {
      searchInput.focus();
      searchInput.select();
    },
    toggleAdultMode() {
      adultButton.click();
    },
    openRoulette() {
      roulette.button?.click?.();
    },
    destroy() {
      if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', positionIndicator);
      unsubscribeStore();
      unsubscribeAuth();
      suggestions.destroy();
      roulette.destroy();
      container.replaceChildren();
    },
  };
}
