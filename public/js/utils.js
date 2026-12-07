import { PROVIDER_LABELS } from './config.js';

const SVG_TAGS = new Set([
  'svg', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
  'g', 'defs', 'symbol', 'use', 'text', 'tspan', 'mask', 'clipPath',
  'linearGradient', 'radialGradient', 'stop', 'filter', 'feGaussianBlur',
]);

const BOOLEAN_ATTRS = new Set([
  'allowfullscreen', 'async', 'autofocus', 'checked', 'controls', 'default',
  'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'ismap', 'loop',
  'multiple', 'muted', 'nomodule', 'novalidate', 'open', 'playsinline',
  'readonly', 'required', 'reversed', 'selected',
]);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (value) => !!value && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function camelToKebab(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[\s_]+/g, '-')
    .toLowerCase();
}

function isNodeLike(value) {
  return !!value && typeof value === 'object' && typeof value.nodeType === 'number';
}

/** Join class names from strings, arrays and { name: truthy } objects. */
export function classNames(...values) {
  const out = [];
  const add = (value) => {
    if (!value && value !== 0) return;
    if (typeof value === 'string' || typeof value === 'number') {
      out.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(add);
      return;
    }
    if (typeof value === 'object') {
      for (const [key, enabled] of Object.entries(value)) {
        if (enabled) out.push(key);
      }
    }
  };
  values.forEach(add);
  return out.filter(Boolean).join(' ').trim();
}

/**
 * Tiny DOM builder. Supports nested arrays/iterables, class/dataset/style,
 * `on*` listeners (including arrays of handlers), `ref`, `text` and `html`.
 */
export function h(tag, attrs, ...children) {
  if (typeof tag !== 'string') throw new TypeError('h(): tag must be a string');

  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc) throw new Error('h(): no document available');

  if (attrs != null && (!isPlainObject(attrs) || isNodeLike(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }

  const el = SVG_TAGS.has(tag)
    ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
    : doc.createElement(tag);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'ref') {
        if (typeof value === 'function') value(el);
        continue;
      }
      if (key === 'class' || key === 'className') {
        const classes = classNames(value);
        if (classes) el.setAttribute('class', classes);
        continue;
      }
      if (key === 'dataset') {
        if (isPlainObject(value)) {
          for (const [dataKey, dataValue] of Object.entries(value)) {
            if (dataValue == null) continue;
            const attr = dataKey.startsWith('data-') ? dataKey : `data-${camelToKebab(dataKey)}`;
            el.setAttribute(attr, String(dataValue));
          }
        }
        continue;
      }
      if (key === 'style') {
        if (typeof value === 'string') {
          el.setAttribute('style', value);
        } else if (isPlainObject(value)) {
          for (const [prop, propValue] of Object.entries(value)) {
            if (propValue == null) continue;
            if (prop.startsWith('--')) el.style.setProperty(prop, String(propValue));
            else el.style[prop] = propValue;
          }
        }
        continue;
      }
      if (key === 'text') {
        if (value != null) el.textContent = String(value);
        continue;
      }
      if (key === 'html') {
        if (value != null) el.innerHTML = String(value);
        continue;
      }
      if (key.startsWith('on') && key.length > 2) {
        const eventName = key.slice(2).toLowerCase();
        const handlers = Array.isArray(value) ? value : [value];
        for (const handler of handlers) {
          if (typeof handler === 'function') el.addEventListener(eventName, handler);
          else if (isPlainObject(handler) && typeof handler.handler === 'function') {
            el.addEventListener(eventName, handler.handler, handler.options);
          }
        }
        continue;
      }
      if (key === 'aria' && isPlainObject(value)) {
        for (const [ariaKey, ariaValue] of Object.entries(value)) {
          if (ariaValue == null) continue;
          el.setAttribute(`aria-${camelToKebab(ariaKey)}`, String(ariaValue));
        }
        continue;
      }

      const isAriaOrData = key.startsWith('aria-') || key.startsWith('data-');
      if (value == null || (value === false && !isAriaOrData)) continue;
      if (value === true) {
        el.setAttribute(key, isAriaOrData || !BOOLEAN_ATTRS.has(key) ? 'true' : '');
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }

  const append = (parent, child) => {
    if (child == null || child === false || child === true) return;
    if (isNodeLike(child)) {
      parent.appendChild(child);
      return;
    }
    if (Array.isArray(child)) {
      child.forEach((item) => append(parent, item));
      return;
    }
    if (typeof child !== 'string' && typeof child[Symbol.iterator] === 'function') {
      for (const item of child) append(parent, item);
      return;
    }
    parent.appendChild(doc.createTextNode(String(child)));
  };

  children.forEach((child) => append(el, child));
  return el;
}

/** Escape a value for safe interpolation into an HTML string. */
export function escapeHtml(value) {
  if (value == null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Trailing-edge debounce with cancel()/flush(). */
export function debounce(fn, wait = 0, options = {}) {
  if (typeof fn !== 'function') throw new TypeError('debounce(): expected a function');
  const opts = typeof options === 'boolean' ? { leading: options } : (options || {});
  const leading = !!opts.leading;
  const trailing = opts.trailing !== false;
  let timer = null;
  let lastArgs = null;
  let lastThis = null;
  let lastResult;

  const invoke = () => {
    if (!lastArgs) return lastResult;
    const args = lastArgs;
    const ctx = lastThis;
    lastArgs = null;
    lastThis = null;
    lastResult = fn.apply(ctx, args);
    return lastResult;
  };

  function debounced(...args) {
    lastArgs = args;
    lastThis = this;
    if (timer) clearTimeout(timer);
    if (leading && !timer) lastResult = fn.apply(lastThis, lastArgs);
    timer = setTimeout(() => {
      timer = null;
      if (trailing) invoke();
    }, Math.max(0, Number(wait) || 0));
    return lastResult;
  }

  debounced.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    lastArgs = null;
    lastThis = null;
  };
  debounced.flush = () => {
    if (!timer) return lastResult;
    clearTimeout(timer);
    timer = null;
    return invoke();
  };

  return debounced;
}

/** Format seconds as m:ss, or h:mm:ss past an hour. */
export function formatTime(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '0:00';
  const total = Math.floor(n);
  const s = String(total % 60).padStart(2, '0');
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Human relative time; accepts Date, ms or seconds since epoch. */
export function formatRelative(value) {
  if (value == null) return '';
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && !/^\d+$/.test(value.trim())) ms = Date.parse(value);
  else ms = Number(value);

  if (!Number.isFinite(ms)) return '';
  // AniList airingAt is in seconds; epoch-ms values are ~1e12+.
  if (Math.abs(ms) < 1e12) ms *= 1000;

  const deltaSeconds = (Date.now() - ms) / 1000;
  const abs = Math.abs(deltaSeconds);
  if (abs < 10) return 'just now';

  const units = [
    [31536000, 'y'], [2592000, 'mo'], [604800, 'w'],
    [86400, 'd'], [3600, 'h'], [60, 'm'],
  ];
  for (const [size, label] of units) {
    if (abs >= size) {
      const amount = Math.floor(abs / size);
      return deltaSeconds >= 0 ? `${amount}${label} ago` : `in ${amount}${label}`;
    }
  }
  return deltaSeconds >= 0 ? 'just now' : 'in a moment';
}

/** Clamp a number into [min, max]. */
export function clamp(value, min, max) {
  let lower = Number(min) || 0;
  let upper = Number(max) || 0;
  if (lower > upper) [lower, upper] = [upper, lower];
  const n = Number(value);
  if (!Number.isFinite(n)) return lower;
  return Math.min(upper, Math.max(lower, n));
}

/** Compact number display: 999 / 1.2k / 3.4m / 1.1b. */
export function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const units = [[1e9, 'b'], [1e6, 'm'], [1e3, 'k']];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      const scaled = abs / size;
      const text = scaled >= 100 ? String(Math.round(scaled)) :
        scaled.toFixed(1).replace(/\.0$/, '');
      return `${sign}${text}${suffix}`;
    }
  }
  return `${sign}${Math.round(abs)}`;
}

/** Pretty provider name with a readable fallback for unknown providers. */
export function providerLabel(name) {
  if (!name) return '';
  const key = String(name).toLowerCase();
  if (hasOwn(PROVIDER_LABELS, key)) return PROVIDER_LABELS[key];
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/** True only for positive integer AniList-style ids. */
export function isNumericId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return false;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0;
}
