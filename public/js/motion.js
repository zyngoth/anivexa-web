/** Shared motion controls. Progressive enhancement only. */

const reduceQuery = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

let paused = false;
let initialized = false;
let revealObserver = null;
const observedTargets = new Set();

function motionRoot() {
  return document.documentElement;
}

export function motionEnabled() {
  return !paused && !(reduceQuery?.matches ?? false);
}

export function isPaused() {
  return paused;
}

export function reducedMotion() {
  return Boolean(reduceQuery?.matches ?? false);
}

function applyState() {
  const enabled = motionEnabled();
  motionRoot().classList.toggle('has-motion', enabled);
  motionRoot().classList.toggle('motion-paused', paused);
  motionRoot().classList.toggle('reduced-motion', reduceQuery?.matches ?? false);

  if (!enabled) {
    clearRevealTracking();
    // If motion is disabled, content must never stay in a hidden start state.
    for (const el of document.querySelectorAll('[data-reveal]:not(.is-revealed)')) {
      el.classList.add('is-revealed');
    }
  } else {
    // Re-observe anything rendered while motion was off so resuming cannot
    // strand new content in the hidden start state.
    observeReveals(document);
  }
}

function clearRevealTracking() {
  if (revealObserver) {
    revealObserver.disconnect();
    revealObserver = null;
  }
  observedTargets.clear();
}

export function initMotion() {
  if (initialized) return;
  initialized = true;

  if (reduceQuery?.addEventListener) reduceQuery.addEventListener('change', applyState);
  else if (reduceQuery?.addListener) reduceQuery.addListener(applyState);

  applyState();
}

export function setPaused(value) {
  paused = Boolean(value);
  applyState();
}

export function observeReveals(scope = document) {
  // Drop detached nodes before collecting new ones; repeated view re-renders
  // otherwise leave stale elements pinned by the observer.
  for (const el of [...observedTargets]) {
    if (el.isConnected) continue;
    revealObserver?.unobserve(el);
    observedTargets.delete(el);
  }

  const candidates = scope instanceof Element && scope.matches('[data-reveal]')
    ? [scope, ...scope.querySelectorAll('[data-reveal]:not(.is-revealed)')]
    : [...scope.querySelectorAll('[data-reveal]:not(.is-revealed)')];
  const unseen = candidates.filter((el) => !el.classList.contains('is-revealed') && !observedTargets.has(el));

  if (!motionEnabled()) {
    unseen.forEach((el) => el.classList.add('is-revealed'));
    return;
  }

  const targets = unseen;
  if (!targets.length) return;

  if (!('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('is-revealed'));
    return;
  }

  if (!revealObserver) {
    revealObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-revealed');
        revealObserver?.unobserve(entry.target);
        observedTargets.delete(entry.target);
      }
    }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });
  }

  targets.forEach((el, index) => {
    observedTargets.add(el);
    if (!el.style.getPropertyValue('--reveal-delay')) {
      const explicit = Number(el.dataset.revealDelay);
      const position = Number.isFinite(explicit) ? explicit : index % 10;
      el.style.setProperty('--reveal-delay', `${Math.max(0, position) * 55}ms`);
    }
    revealObserver.observe(el);
  });
}

export function runViewTransition(update) {
  if (!motionEnabled() || typeof document.startViewTransition !== 'function') {
    update();
    return Promise.resolve();
  }

  try {
    return document.startViewTransition(update).finished.catch(() => {});
  } catch {
    update();
    return Promise.resolve();
  }
}

export function pulseElement(el, className = 'is-pulsed') {
  if (!el || !motionEnabled()) return;

  el.classList.remove(className);
  // Force a style flush so repeated pulses restart the animation.
  void el.offsetWidth;
  el.classList.add(className);

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    el.classList.remove(className);
    el.removeEventListener('animationend', finish);
  };

  el.addEventListener('animationend', finish);
  window.setTimeout(finish, 1400);
}

window.AnivexaMotion = {
  initMotion,
  motionEnabled,
  isPaused,
  reducedMotion,
  setPaused,
  observeReveals,
  runViewTransition,
  pulseElement,
};

export default window.AnivexaMotion;
