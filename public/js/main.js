import { navigate, onRoute, startRouter, getRoute } from './router.js';
import { escapeHtml } from './utils.js';
import { PROVIDERS } from './config.js';
import { getHealth } from './api.js';
import { getSettings, subscribe as subscribeStore } from './store.js';
import {
  getAuth as authState, isAdmin, isAuthenticated, loadAuth, logout, subscribe as subscribeAuth,
} from './auth.js';
import {
  initMotion, isPaused, observeReveals, reducedMotion, runViewTransition, setPaused,
} from './motion.js';
import { mountNav } from './components/nav.js';
import { mountCommandPalette } from './components/commandPalette.js';
import { mountMiniPlayerHost } from './components/miniPlayer.js';
import { toast } from './components/toast.js';
import { renderDiscover } from './views/discover.js';
import { renderSearch } from './views/search.js';
import { renderTitle } from './views/title.js';
import { renderWatch } from './views/watch.js';
import { renderLibrary } from './views/library.js';
import { renderCalendar } from './views/calendar.js';
import { renderAccount } from './views/account.js';
import { renderSettings } from './views/settings.js';

const app = document.getElementById('app');

if (!app) {
  throw new Error('Anivexa Web: #app mount point is missing from index.html');
}

app.innerHTML = `
  <a class="skip-link" href="#main">Skip to content</a>
  <div id="nav-mount" class="nav-mount"></div>
  <main id="main" class="page" tabindex="-1"></main>
  <div id="mini-player-mount" class="mini-player-mount"></div>
`;

const navMount = document.getElementById('nav-mount');
const main = document.getElementById('main');

const nav = mountNav(navMount);
const miniPlayer = mountMiniPlayerHost(document.getElementById('mini-player-mount'));

initMotion();
loadAuth().catch(() => {});

function motionCommandLabel() {
  if (reducedMotion()) return 'Motion follows system setting';
  return isPaused() ? 'Resume motion' : 'Pause motion';
}

function buildCommands() {
  const adultOn = getSettings()?.adultMode === true;
  return [
    {
      id: 'search',
      label: 'Search anime',
      hint: '⌘K / Ctrl K',
      group: 'Navigate',
      keywords: ['find', 'browse'],
      icon: '⌕',
      run: () => nav.focusSearch?.(),
    },
    {
      id: 'discover',
      label: 'Open Discover',
      group: 'Navigate',
      keywords: ['home', 'feed'],
      icon: '⌂',
      run: () => navigate('/'),
    },
    {
      id: 'library',
      label: 'Open Library',
      group: 'Navigate',
      keywords: ['watchlist', 'saved'],
      icon: '▤',
      run: () => navigate('/library'),
    },
    {
      id: 'calendar',
      label: 'Open Calendar',
      group: 'Navigate',
      keywords: ['schedule', 'airing'],
      icon: '◷',
      run: () => navigate('/calendar'),
    },
    {
      id: 'settings',
      label: 'Open Settings',
      group: 'Navigate',
      keywords: ['preferences', 'options'],
      icon: '⚙',
      run: () => navigate('/settings'),
    },
    {
      id: 'account',
      label: isAuthenticated() ? 'Open Account' : 'Sign in',
      hint: isAdmin() ? 'Admin' : 'Account',
      group: 'Account',
      keywords: ['profile', 'login', 'register', 'user'],
      icon: '◉',
      run: () => navigate('/account'),
    },
    ...(isAuthenticated() ? [{
      id: 'sign-out',
      label: 'Sign out',
      group: 'Account',
      keywords: ['logout', 'account'],
      icon: '↪',
      run: async () => {
        try {
          await logout();
          toast('Signed out.', { type: 'info' });
        } catch {
          toast('Could not sign out. Try again.', { type: 'warn' });
        }
      },
    }] : []),
    {
      id: 'adult-mode',
      label: adultOn ? 'Turn off 18+ Mode' : 'Turn on 18+ Mode',
      hint: 'Krazii',
      group: 'Preferences',
      keywords: ['nsfw', 'mature', 'theme', 'krazii'],
      icon: '18+',
      run: () => nav.toggleAdultMode?.(),
    },
    ...(isAdmin() ? [{
      id: 'motion',
      label: motionCommandLabel(),
      hint: 'Admin',
      group: 'Preferences',
      keywords: ['animation', 'pause', 'resume'],
      icon: isPaused() ? '▶' : '❚❚',
      run() {
        if (reducedMotion()) {
          toast('Motion follows your system setting.', { type: 'info' });
          return;
        }
        setPaused(!isPaused());
        toast(isPaused() ? 'Motion paused.' : 'Motion on.', { type: 'info' });
        window.dispatchEvent(new CustomEvent('av:motion:change'));
      },
    }] : []),
    {
      id: 'random',
      label: 'Random anime',
      hint: 'Genre roulette',
      group: 'Discover',
      keywords: ['dice', 'surprise', 'roulette'],
      icon: '◇',
      run: () => nav.openRoulette?.(),
    },
    {
      id: 'theater',
      label: 'Toggle theater mode',
      hint: 'T',
      group: 'Player',
      keywords: ['video', 'wide', 'cinema'],
      icon: '⛶',
      run() {
        if (getRoute()?.name !== 'watch') {
          toast('Open a video to use theater mode.', { type: 'info' });
          return;
        }
        window.dispatchEvent(new CustomEvent('av:command:theater'));
      },
    },
    {
      id: 'provider-status',
      label: 'Check provider status',
      group: 'System',
      keywords: ['health', 'latency', 'sources', 'telemetry'],
      icon: '◉',
      run: async () => {
        try {
          const health = await getHealth();
          const telemetry = health?.telemetry || health || {};
          const providers = telemetry.providers || telemetry.byProvider || {};
          const reporting = PROVIDERS.filter((name) => providers[name] != null);
          toast(
            reporting.length
              ? `Provider status: ${reporting.length} sources reporting.`
              : 'Provider status unavailable.',
            { type: reporting.length ? 'info' : 'warn' },
          );
        } catch {
          toast('Provider status unavailable.', { type: 'warn' });
        }
        navigate('/settings/status');
      },
    },
  ];
}

const commandPalette = mountCommandPalette({ commands: buildCommands() });

function refreshCommands() {
  commandPalette.update(buildCommands());
}

const unsubscribeCommandsStore = subscribeStore((event) => {
  if (event?.detail?.action === 'setting') refreshCommands();
});
window.addEventListener('av:motion:change', refreshCommands);
const unsubscribeCommandsAuth = subscribeAuth(() => refreshCommands());

let activeView = null;
let firstRender = true;

function destroyActiveView() {
  if (!activeView) return;
  try {
    activeView.destroy?.();
  } catch (error) {
    console.warn('Anivexa Web: view cleanup failed', error);
  }
  activeView = null;
}

function renderNotFound(container, route) {
  container.innerHTML = `
    <section class="section">
      <div class="empty-state">
        <h1 class="section__title">Nothing here</h1>
        <p class="muted">No page matches <span class="mono">${escapeHtml(route?.path ?? '')}</span>.</p>
        <p><a class="btn btn--primary" data-link href="/">Back to Discover</a></p>
      </div>
    </section>
  `;
}

function focusRouteTarget() {
  const target = main.querySelector('[data-route-focus], h1, h2') || main;
  if (target !== main && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }
}

const MORPH_NAME = 'poster-morph';
let morphSource = null;

function clearMorphNames() {
  if (morphSource) {
    morphSource.style.viewTransitionName = '';
    morphSource = null;
  }
  for (const el of main.querySelectorAll('[data-morph-target], [data-morph-source]')) {
    el.style.viewTransitionName = '';
  }
}

document.addEventListener('click', (event) => {
  if (!window.AnivexaMotion?.motionEnabled?.()) return;
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest('a[data-link]');
  if (!link || !main.contains(link)) return;
  clearMorphNames();
  const source = link.querySelector('[data-morph-source]') || link.closest('[data-morph-source]');
  if (!source) return;
  morphSource = source;
  source.style.viewTransitionName = MORPH_NAME;
}, true);

function applyRoute(route) {
  destroyActiveView();
  main.replaceChildren();
  nav.update?.(route);
  main.dataset.route = route?.name || 'not-found';

  const { name, params, query } = route;

  try {
    switch (name) {
      case 'discover':
        activeView = renderDiscover(main, {});
        break;
      case 'search':
        activeView = renderSearch(main, { route });
        break;
      case 'title':
        activeView = renderTitle(main, { id: params?.id });
        break;
      case 'watch':
        activeView = renderWatch(main, {
          id: params?.id,
          epId: query?.ep ?? query?.episode,
          provider: query?.provider,
          audio: query?.audio,
        });
        break;
      case 'library':
        activeView = renderLibrary(main, {});
        break;
      case 'calendar':
        activeView = renderCalendar(main, route);
        break;
      case 'account':
        activeView = renderAccount(main, { toast });
        break;
      case 'settings':
        activeView = renderSettings(main, { section: 'settings' });
        break;
      case 'status':
        activeView = renderSettings(main, { section: 'status' });
        break;
      case 'tools':
        activeView = renderSettings(main, { section: 'tools' });
        break;
      default:
        renderNotFound(main, route);
    }
  } catch (error) {
    console.error('Anivexa Web: failed to render route', route, error);
    main.innerHTML = `
      <section class="section">
        <div class="empty-state">
          <h1 class="section__title">Something broke</h1>
          <p class="muted">This screen could not be rendered.</p>
          <p><a class="btn" data-link href="/">Go home</a></p>
        </div>
      </section>
    `;
    toast('Failed to load this page. Check the console for details.', { type: 'error' });
  }

  if (!firstRender) {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  firstRender = false;

  if (morphSource) {
    const target = main.querySelector('[data-morph-target]');
    if (target) target.style.viewTransitionName = MORPH_NAME;
  }

  main.classList.remove('av-view-enter');
  void main.offsetWidth;
  main.classList.add('av-view-enter');
  observeReveals(main);
}

function renderRoute(route) {
  const isFirstRender = firstRender;
  const done = runViewTransition(() => applyRoute(route));
  done.finally(() => {
    clearMorphNames();
    if (!isFirstRender) focusRouteTarget();
  });
}

onRoute(renderRoute);
startRouter(document);

window.AnivexaDebug = {
  get route() {
    return window.location.pathname + window.location.search;
  },
  navigate(path) {
    import('./router.js').then(({ navigate }) => navigate(path));
  },
  nav,
  commandPalette,
  miniPlayer,
  refreshCommands,
  get auth() {
    return authState();
  },
};
