import { h, classNames } from '../utils.js';

let container = null;
const dismissers = new WeakMap();
const MAX_TOASTS = 5;

function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getContainer() {
  if (typeof document === 'undefined' || !document.body) return null;
  if (container?.isConnected) return container;
  container = h('div', {
    class: 'av-toast-stack',
    role: 'region',
    'aria-live': 'polite',
    'aria-relevant': 'additions text',
    'aria-label': 'Notifications',
  });
  document.body.appendChild(container);
  return container;
}

function normalizeAction(action) {
  if (typeof action === 'function') {
    return { label: action.label || 'Undo', onClick: typeof action.onClick === 'function' ? action.onClick : action };
  }
  if (!action || typeof action !== 'object') return null;
  const label = action.label || action.text || action.title || 'Action';
  if (typeof action.onClick !== 'function' && typeof action.handler !== 'function' && !action.href) return null;
  return {
    label,
    href: action.href || null,
    external: !!action.external,
    onClick: typeof action.onClick === 'function'
      ? action.onClick
      : (typeof action.handler === 'function' ? action.handler : null),
  };
}

function typeClass(type) {
  const normalized = String(type || 'info').toLowerCase();
  if (normalized === 'warning') return 'warn';
  if (normalized === 'danger') return 'error';
  return normalized;
}

/**
 * Show a transient, stackable status message.
 * Returns an idempotent dismiss function.
 */
export function toast(message, { type = 'info', duration = 5000, action } = {}) {
  const stack = getContainer();
  if (!stack) return () => {};

  const kind = typeClass(type);
  const reduced = prefersReducedMotion();
  const returnFocus = typeof document !== 'undefined' ? document.activeElement : null;
  const actionConfig = normalizeAction(action);
  let remaining = Math.max(0, Number(duration) || 0);
  let timer = null;
  let startedAt = 0;
  let hovered = false;
  let focused = false;
  let dismissed = false;

  const stopTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    if (dismissed || hovered || focused || remaining <= 0) return;
    startedAt = Date.now();
    timer = setTimeout(dismiss, remaining);
  };
  const pause = () => {
    if (!timer) return;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
    stopTimer();
  };
  const resume = () => {
    if (timer || hovered || focused) return;
    schedule();
  };

  function restoreFocus() {
    const next = stack.querySelector('.toast:not(.toast--leaving) [data-toast-dismiss]');
    const target = next || (returnFocus instanceof Element && returnFocus.isConnected ? returnFocus : null);
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  }

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    stopTimer();
    const hadFocus = node.contains(typeof document !== 'undefined' ? document.activeElement : null);
    node.classList.add('toast--leaving');
    const remove = () => {
      node.remove();
      if (hadFocus) restoreFocus();
    };
    if (reduced) remove();
    else setTimeout(remove, 160);
  }

  const messageNode = h('span', { class: 'toast__message' },
    typeof message === 'string' || typeof message === 'number' ? String(message) : message);

  // Firefox 149+ feature: use document.ariaNotify() for the visible message
  // only (plain string, no control names). Kept separate from the live region
  // so controls are never announced twice.
  if (typeof document !== 'undefined' && typeof document.ariaNotify === 'function') {
    const announce = typeof message === 'string' || typeof message === 'number' ? String(message) : '';
    if (announce) {
      try { document.ariaNotify(announce, { priority: kind === 'error' ? 'high' : 'normal' }); } catch { /* noop */ }
    }
  }

  let actionNode = null;
  if (actionConfig) {
    const attrs = {
      class: 'btn btn--ghost toast__action',
      onClick: () => {
        try {
          actionConfig.onClick?.();
        } finally {
          dismiss();
        }
      },
    };
    if (actionConfig.href) {
      attrs.href = actionConfig.href;
      if (!actionConfig.external) attrs['data-link'] = '';
    } else {
      attrs.type = 'button';
    }
    actionNode = h(actionConfig.href ? 'a' : 'button', attrs, actionConfig.label);
  }

  const closeNode = h('button', {
    class: 'btn btn--icon toast__close',
    type: 'button',
    'data-toast-dismiss': '',
    'aria-label': 'Dismiss notification',
    onClick: dismiss,
  }, '×');

  const node = h('div', {
    class: classNames('toast', `toast--${kind}`, reduced && 'toast--reduced'),
    dataset: { type: kind },
    onMouseenter: () => { hovered = true; pause(); },
    onMouseleave: () => { hovered = false; resume(); },
    onFocusin: () => { focused = true; pause(); },
    onFocusout: (event) => {
      if (!node.contains(event.relatedTarget)) {
        focused = false;
        resume();
      }
    },
  },
    h('span', { class: 'toast__dot', 'aria-hidden': 'true' }),
    messageNode,
    actionNode,
    closeNode,
  );

  if (reduced) node.style.transition = 'none';
  dismissers.set(node, dismiss);
  stack.appendChild(node);

  // Let each trimmed toast play its own leave transition. Marking a node as
  // leaving is enough; do not confuse the newest toast's `dismissed` flag with
  // the oldest toast's state.
  let overflow = stack.children.length - MAX_TOASTS;
  for (const child of [...stack.children]) {
    if (overflow <= 0) break;
    if (child.classList.contains('toast--leaving')) continue;
    dismissers.get(child)?.();
    overflow -= 1;
  }

  schedule();
  return dismiss;
}
