// Download jobs panel — a small, non-modal progress surface for long tasks
// (season ZIP packaging, direct file downloads). It never takes focus on its
// own and only ever occupies the bottom-right corner.
//
// API:
//   const id = startDownload(label, { total, detail });
//   updateDownload(id, { value, max, detail, status });
//   finishDownload(id, { status, detail });
//   failDownload(id, detail);
//   openDownloads(); toggleDownloads(); closeDownloads(); clearDownloads();
//
// `status` is a short state token ('running', 'packaging', 'success',
// 'error', 'warning', ...) used for styling; the human text belongs in `detail`.

let panel = null;
let list = null;
let live = null;
let clearBtn = null;
let emptyState = null;
let sequence = 0;
let forcedOpen = false;
const jobs = new Map();

function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function ensurePanel() {
  if (typeof document === 'undefined' || !document.body) return null;
  if (panel?.isConnected) return panel;

  live = document.createElement('p');
  live.className = 'av-downloads__live visually-hidden';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');

  list = document.createElement('ul');
  list.className = 'av-downloads__list';

  emptyState = document.createElement('p');
  emptyState.className = 'av-downloads__empty muted';
  emptyState.textContent = 'No downloads in this session.';

  panel = document.createElement('section');
  panel.className = 'av-downloads';
  panel.setAttribute('aria-label', 'Downloads');
  panel.setAttribute('role', 'region');

  const title = document.createElement('h2');
  title.className = 'av-downloads__title';
  title.textContent = 'Downloads';

  clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'av-downloads__clear btn btn--ghost btn--sm';
  clearBtn.textContent = 'Clear all';
  clearBtn.setAttribute('aria-label', 'Clear all downloads');
  clearBtn.addEventListener('click', () => clearDownloads());

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'av-downloads__close';
  closeBtn.setAttribute('aria-label', 'Close downloads');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => closeDownloads());

  const actions = document.createElement('div');
  actions.className = 'av-downloads__actions';
  actions.append(clearBtn, closeBtn);

  const head = document.createElement('div');
  head.className = 'av-downloads__head';
  head.append(title, live, actions);

  panel.append(head, list, emptyState);
  // Escape closes the panel when forced open with no focusable job, or dismisses focused job.
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    const active = document.activeElement;
    const focusedJob = active instanceof Element ? active.closest('.av-download') : null;
    if (focusedJob?.dataset.downloadId) {
      dismissJob(focusedJob.dataset.downloadId);
      return;
    }
    if (jobs.size) {
      dismissJob([...jobs.keys()].pop());
      return;
    }
    closeDownloads();
  });

  document.body.appendChild(panel);
  syncPanelState();
  return panel;
}

function announce(text) {
  if (!live || !text) return;
  // Clear first so repeated identical messages are still announced.
  live.textContent = '';
  live.textContent = String(text);
}

function syncPanelState() {
  if (!panel) return;
  const hasJobs = jobs.size > 0;
  if (emptyState) emptyState.hidden = hasJobs;
  if (clearBtn) clearBtn.disabled = !hasJobs;
  panel.dataset.empty = hasJobs ? 'false' : 'true';
}

function syncEmpty() {
  if (jobs.size) {
    syncPanelState();
    return;
  }
  if (forcedOpen) {
    syncPanelState();
    return;
  }
  if (panel) panel.remove();
  panel = null;
  list = null;
  live = null;
  clearBtn = null;
  emptyState = null;
}

function clampNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function setProgress(job, value, max) {
  const { progress } = job;
  if (!progress) return;
  const resolvedMax = clampNumber(max, job.max);
  if (resolvedMax > 0) {
    const resolvedValue = Math.min(Math.max(0, clampNumber(value, 0)), resolvedMax);
    progress.max = resolvedMax;
    progress.value = resolvedValue;
    progress.setAttribute('aria-valuetext', `${Math.round(resolvedValue)} of ${Math.round(resolvedMax)}`);
    job.value = resolvedValue;
    job.max = resolvedMax;
    return;
  }
  // No known total: a <progress> without value/max renders indeterminate.
  progress.removeAttribute('value');
  progress.removeAttribute('max');
  progress.removeAttribute('aria-valuetext');
  job.value = 0;
  job.max = 0;
}

function dismissJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  if (job.timer) clearTimeout(job.timer);
  job.timer = null;
  const hadFocus = job.node.contains(document.activeElement);
  job.node.remove();
  if (hadFocus) {
    const next = list?.querySelector('.av-download__dismiss')
      || panel?.querySelector('.av-downloads__clear')
      || panel?.querySelector('.av-downloads__close');
    if (next instanceof HTMLElement) {
      try {
        next.focus({ preventScroll: true });
      } catch {
        next.focus();
      }
    } else if (typeof document.activeElement?.blur === 'function') {
      document.activeElement.blur();
    }
  }
  syncEmpty();
}

/**
 * Create a job and show the panel. Never focuses anything.
 * Returns a job id (or '' when the DOM is unavailable).
 */
export function startDownload(label, { total = 0, detail = '' } = {}) {
  if (!ensurePanel()) return '';
  if (panel) panel.hidden = false;

  const id = `dl-${++sequence}`;
  const safeTotal = Math.max(0, clampNumber(total, 0));

  const labelNode = document.createElement('span');
  labelNode.className = 'av-download__label';
  labelNode.textContent = String(label || 'Download');
  labelNode.title = String(label || 'Download');

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'av-download__dismiss';
  dismiss.setAttribute('aria-label', `Dismiss ${labelNode.textContent}`);
  dismiss.textContent = '×';

  const row = document.createElement('div');
  row.className = 'av-download__row';
  row.append(labelNode, dismiss);

  const progress = document.createElement('progress');
  progress.className = 'av-download__progress';
  progress.setAttribute('aria-label', labelNode.textContent);

  const detailNode = document.createElement('span');
  detailNode.className = 'av-download__detail';
  detailNode.textContent = String(detail || '');

  const node = document.createElement('li');
  node.className = 'av-download';
  node.dataset.status = 'running';
  node.dataset.downloadId = id;
  node.append(row, progress, detailNode);

  const job = {
    id, node, progress, detailNode, labelNode, timer: null, value: 0, max: 0, status: 'running',
  };

  dismiss.addEventListener('click', () => dismissJob(id));
  jobs.set(id, job);
  list.appendChild(node);
  setProgress(job, 0, safeTotal);
  if (detail) announce(`${labelNode.textContent}: ${detail}`);
  else announce(`${labelNode.textContent} started`);
  syncPanelState();

  return id;
}

/** Update a job's progress and/or detail without touching focus. */
export function updateDownload(id, { value, max, detail, status } = {}) {
  const job = jobs.get(id);
  if (!job) return;

  if (value !== undefined || max !== undefined) {
    setProgress(job, value, max);
  }
  if (detail !== undefined) {
    job.detailNode.textContent = String(detail || '');
  }
  if (status !== undefined && status && status !== job.status) {
    job.status = String(status);
    job.node.dataset.status = job.status;
    // State changes (checking -> packaging, etc.) are worth announcing;
    // per-tick numbers are not, so they stay in aria-valuetext only.
    if (status !== 'running') {
      announce(`${job.labelNode.textContent}: ${detail || job.status}`);
    }
  }
}

/** Mark a job complete. Success jobs dismiss themselves after a short pause. */
export function finishDownload(id, { status = 'success', detail = '' } = {}) {
  const job = jobs.get(id);
  if (!job) return;

  job.status = String(status || 'success');
  job.node.dataset.status = job.status;
  job.detailNode.textContent = String(detail || '');
  if (job.max > 0) setProgress(job, job.max, job.max);
  else {
    // Indeterminate job: show a complete bar rather than a spinning one.
    job.progress.removeAttribute('value');
    job.progress.max = 1;
    job.progress.value = 1;
  }
  job.progress.setAttribute('aria-valuetext', 'Complete');
  announce(detail ? `${job.labelNode.textContent}: ${detail}` : `${job.labelNode.textContent} complete`);

  if (job.timer) clearTimeout(job.timer);
  if (job.status !== 'error') {
    const delay = prefersReducedMotion() ? 4000 : 7000;
    job.timer = setTimeout(() => dismissJob(id), delay);
  }
}

/** Mark a job failed. Errors stay until the user dismisses them. */
export function failDownload(id, detail = '') {
  finishDownload(id, { status: 'error', detail: detail || 'Failed' });
}

/** Open the downloads panel (shows empty state when no jobs exist). */
export function openDownloads() {
  forcedOpen = true;
  const node = ensurePanel();
  if (node) node.hidden = false;
  syncPanelState();
}

/** Close the downloads panel. Jobs remain tracked in memory. */
export function closeDownloads() {
  forcedOpen = false;
  if (!jobs.size) {
    syncEmpty();
    return;
  }
  if (panel) panel.hidden = true;
}

/** Toggle the downloads panel visibility. */
export function toggleDownloads() {
  if (panel?.isConnected && !panel.hidden) {
    closeDownloads();
    return;
  }
  openDownloads();
}

/** Dismiss all download jobs from the current session. */
export function clearDownloads() {
  for (const id of [...jobs.keys()]) dismissJob(id);
  syncPanelState();
  announce('Downloads cleared');
}

export default {
  startDownload, updateDownload, finishDownload, failDownload,
  openDownloads, closeDownloads, toggleDownloads, clearDownloads,
};
