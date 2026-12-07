const listeners = new Set();
let started = false;
let teardown = null;

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseQuery(search = '') {
  const query = {};
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  for (const [key, value] of params) {
    if (Object.prototype.hasOwnProperty.call(query, key)) {
      query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    } else {
      query[key] = value;
    }
  }
  return query;
}

function parsePath(pathname = '/', search = '') {
  const cleanPath = pathname && pathname.startsWith('/') ? pathname : `/${pathname || ''}`;
  const segments = cleanPath.split('/').filter(Boolean).map(decodeSegment);
  const query = parseQuery(search);
  const [first, second] = segments;

  let name = 'discover';
  let params = {};

  if (first === 'anime' && second) {
    name = 'title';
    params = { id: second };
  } else if (first === 'watch' && second) {
    name = 'watch';
    params = {
      id: second,
      epId: query.ep || query.episode || null,
      provider: query.provider || null,
      audio: query.audio || null,
    };
  } else if (first === 'search') {
    name = 'search';
    params = { q: query.q || '' };
  } else if (first === 'library') {
    name = 'library';
  } else if (first === 'calendar') {
    name = 'calendar';
  } else if (first === 'account') {
    name = 'account';
  } else if (first === 'settings') {
    if (second === 'status') {
      name = 'status';
      params = { section: 'status' };
    } else if (second === 'tools') {
      name = 'tools';
      params = { section: 'tools' };
    } else {
      name = 'settings';
      params = { section: 'settings' };
    }
  }

  return {
    path: cleanPath || '/',
    name,
    params,
    query,
  };
}

function parseLocation() {
  if (typeof window === 'undefined' || !window.location) return parsePath('/', '');
  return parsePath(window.location.pathname || '/', window.location.search || '');
}

function cloneRoute(route) {
  return {
    path: route.path,
    name: route.name,
    params: { ...route.params },
    query: { ...route.query },
  };
}

function fromInput(input) {
  const raw = typeof input === 'string' ? input : String(input ?? '/');
  const absolute = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) || raw.startsWith('//');
  if (absolute) {
    try {
      const url = new URL(raw, typeof window !== 'undefined' ? window.location.href : undefined);
      if (typeof window !== 'undefined' && url.origin !== window.location.origin) return null;
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return null;
    }
  }
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`;
  const [pathname, ...rest] = withSlash.split('?');
  return `${pathname || '/'}${rest.length ? `?${rest.join('?')}` : ''}`;
}

let current = parseLocation();

function notify() {
  const route = cloneRoute(current);
  for (const fn of listeners) {
    try {
      fn(route);
    } catch (error) {
      // One subscriber must not prevent the rest of the app from rendering.
      if (typeof console !== 'undefined' && console.error) console.error('Route listener failed:', error);
    }
  }
}

/**
 * Subscribe to route changes. The subscriber is called once immediately with
 * the current route (so callers can render the initial view), then on changes.
 * Returns an unsubscribe function.
 */
export function onRoute(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  try {
    fn(cloneRoute(current));
  } catch (error) {
    if (typeof console !== 'undefined' && console.error) console.error('Route listener failed:', error);
  }
  return () => listeners.delete(fn);
}

/** History API navigation; no full page reload for internal paths. */
export function navigate(path, { replace = false } = {}) {
  const target = fromInput(path);
  if (target === null) {
    if (typeof window !== 'undefined') window.location.assign(path);
    return;
  }

  if (typeof window !== 'undefined' && window.history?.[replace ? 'replaceState' : 'pushState']) {
    try {
      window.history[replace ? 'replaceState' : 'pushState']({}, '', target);
    } catch {
      window.location.assign(target);
      return;
    }
  }

  const [pathname, ...rest] = target.split('?');
  current = parsePath(pathname, rest.length ? `?${rest.join('?')}` : '');
  notify();
}

export function getRoute() {
  return cloneRoute(current);
}

/** Start popstate handling and delegated clicks on internal a[data-link] links. */
export function startRouter(mount) {
  if (started) return teardown || (() => {});
  started = true;

  const onPopState = () => {
    current = parseLocation();
    notify();
  };

  const onClick = (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
    const anchor = origin?.closest?.('a[data-link]');
    if (!anchor || anchor.getAttribute('data-link') === 'external') return;
    if (anchor.hasAttribute('download')) return;
    if (anchor.target && anchor.target !== '' && anchor.target !== '_self') return;

    let url;
    try {
      url = new URL(anchor.href, window.location.href);
    } catch {
      return;
    }
    if (url.origin !== window.location.origin) return;
    if (!/^https?:$/.test(url.protocol)) return;

    event.preventDefault();
    navigate(`${url.pathname}${url.search}${url.hash}`);
  };

  if (typeof document !== 'undefined') document.addEventListener('click', onClick);
  if (typeof window !== 'undefined') window.addEventListener('popstate', onPopState);

  teardown = () => {
    if (typeof document !== 'undefined') document.removeEventListener('click', onClick);
    if (typeof window !== 'undefined') window.removeEventListener('popstate', onPopState);
    started = false;
    teardown = null;
  };
  return teardown;
}
