import * as store from '../store.js';
import { PROVIDERS } from '../config.js';
import { getMap, getEpisodes, getHealth } from '../api.js';
import { toast } from '../components/toast.js';
import { escapeHtml, isNumericId, providerLabel } from '../utils.js';

const SECTIONS = [
  { id: 'settings', label: 'Preferences', href: '/settings' },
  { id: 'status', label: 'Provider status', href: '/settings/status' },
  { id: 'tools', label: 'Labs & tools', href: '/settings/tools' },
];

const SUBTITLE_OPTIONS = ['en', 'ja', 'es', 'fr', 'de', 'pt-BR', 'id', 'ru'];
const QUALITY_OPTIONS = [['auto', 'Auto'], ['1080', '1080p'], ['720', '720p'], ['480', '480p']];
const esc = (value) => escapeHtml(String(value ?? ''));
const labelFor = (name) => providerLabel(name);

function fmt(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString() : esc(value);
}

function pick(source, keys) {
  for (const key of keys) {
    if (source && source[key] !== undefined && source[key] !== null) return source[key];
  }
  return null;
}

function groupHead(kicker, id, title, hint = '') {
  return `
    <header class="settings__group-head">
      <p class="settings__eyebrow">${esc(kicker)}</p>
      <h3 id="${id}">${esc(title)}</h3>
      ${hint ? `<p class="settings__hint">${esc(hint)}</p>` : ''}
    </header>`;
}

function toggleRow(key, label, hint, checked) {
  return `
    <div class="settings__row settings__row--toggle">
      <div class="settings__row-text">
        <label class="settings__label" for="setting-${key}">${esc(label)}</label>
        <p class="settings__hint">${esc(hint)}</p>
      </div>
      <input type="checkbox" class="settings__checkbox" id="setting-${key}" data-setting="${key}" ${checked ? 'checked' : ''}>
    </div>`;
}

function providerRows(preferred, movedName = '', moveDir = 0) {
  const enabled = preferred.filter((name) => PROVIDERS.includes(name));
  const others = PROVIDERS.filter((name) => !enabled.includes(name));
  const row = (name, index) => {
    const on = index >= 0;
    const label = labelFor(name);
    const moved = on && name === movedName && moveDir !== 0;
    const movedClass = moved ? ' is-reordered' : '';
    const movedStyle = moved ? ` style="--reorder-shift:${moveDir < 0 ? '-8px' : '8px'}"` : '';
    return `
      <div class="providers__row${on ? ' is-enabled' : ''}${movedClass}"${movedStyle} data-provider="${esc(name)}">
        <label class="providers__check">
          <input type="checkbox" data-provider-toggle="${esc(name)}" ${on ? 'checked' : ''}>
          <span>${esc(label)}</span>
        </label>
        <span class="providers__order mono">${on ? `#${index + 1}` : '—'}</span>
        <div class="providers__move">
          <button type="button" class="btn btn--icon btn--small" data-action="provider-up" data-provider="${esc(name)}"
            aria-label="Move ${esc(label)} up" ${!on || index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn btn--icon btn--small" data-action="provider-down" data-provider="${esc(name)}"
            aria-label="Move ${esc(label)} down" ${!on || index === enabled.length - 1 ? 'disabled' : ''}>↓</button>
        </div>
      </div>`;
  };
  return `
    <div class="providers">
      ${enabled.map((name, index) => row(name, index)).join('')}
      ${others.length ? '<p class="providers__divider muted">Available providers</p>' : ''}
      ${others.map((name) => row(name, -1)).join('')}
    </div>`;
}

function collectHealthRows(telemetry) {
  const rows = [];
  const addRow = (stats, fallbackProvider, fallbackEndpoint) => {
    const success = pick(stats, ['success', 'successes', 'ok', 'successCount']);
    const failure = pick(stats, ['failure', 'failures', 'failed', 'error', 'errors', 'failureCount']);
    const latency = pick(stats, ['medianLatencyMs', 'medianLatency', 'median', 'p50', 'latencyMs']);
    if (success === null && failure === null && latency === null) return;
    rows.push({
      provider: pick(stats, ['provider', 'name']) ?? fallbackProvider ?? 'all',
      endpoint: pick(stats, ['endpoint', 'route', 'path']) ?? fallbackEndpoint ?? 'all',
      success,
      failure,
      latency,
    });
  };

  const visit = (source, kind) => {
    if (Array.isArray(source)) {
      source.forEach((item) => addRow(item, kind === 'provider' ? 'provider' : 'all', 'all'));
      return;
    }
    if (!source || typeof source !== 'object') return;
    for (const [name, stats] of Object.entries(source)) {
      if (!stats || typeof stats !== 'object') {
        addRow({ success: stats }, kind === 'provider' ? name : 'all', kind === 'provider' ? 'all' : name);
        continue;
      }
      const nested = stats.endpoints || stats.byEndpoint;
      if (kind === 'provider' && nested && typeof nested === 'object' && !Array.isArray(nested)) {
        for (const [endpoint, epStats] of Object.entries(nested)) addRow(epStats, name, endpoint);
      } else {
        addRow(stats, kind === 'provider' ? name : 'all', kind === 'provider' ? 'all' : name);
      }
    }
  };

  visit(pick(telemetry, ['providers', 'byProvider', 'providerStats']), 'provider');
  visit(pick(telemetry, ['endpoints', 'byEndpoint', 'endpointStats']), 'endpoint');
  if (!rows.length && pick(telemetry, ['success', 'failure', 'failures', 'medianLatencyMs']) !== null) {
    addRow(telemetry, 'all', 'all');
  }
  return rows;
}

function pillsMarkup(mappings) {
  const pills = [];
  const add = (label, value) => {
    if (value === null || value === undefined || value === '') return;
    pills.push({ label: String(label), value: typeof value === 'object' ? JSON.stringify(value) : String(value) });
  };
  if (Array.isArray(mappings)) {
    mappings.forEach((item, index) => {
      add(item?.provider || item?.name || item?.site || `mapping ${index + 1}`, item?.id ?? item?.url ?? item?.value);
    });
  } else if (mappings && typeof mappings === 'object') {
    for (const [key, value] of Object.entries(mappings)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        add(key, value.id ?? value.url ?? value.value);
      } else {
        add(key, value);
      }
    }
  }
  if (!pills.length) return '<p class="muted">No mappings returned for this ID.</p>';
  return `<div class="tools__pills">${pills.map((pill) => `
    <span class="tools__pill">
      <span class="tools__pill-label">${esc(pill.label)}</span>
      <code class="tools__pill-value mono">${esc(pill.value)}</code>
      <button type="button" class="btn btn--ghost btn--small" data-action="copy" data-copy="${esc(pill.value)}" aria-label="Copy ${esc(pill.label)} mapping">Copy</button>
    </span>`).join('')}</div>`;
}

export function renderSettings(container, params = {}) {
  const section = SECTIONS.some((item) => item.id === params?.section) ? params.section : 'settings';
  let destroyed = false;
  let unsubscribe = () => {};
  let healthState = { status: 'idle', data: null, error: '' };
  let mapState = { status: 'idle', id: '', data: null, error: '' };
  let jsonState = { status: 'idle', endpoint: 'map', id: '', data: null, error: '' };
  // Each async panel tracks its own request so one panel's submit cannot
  // invalidate an in-flight request in another panel.
  let healthGeneration = 0;
  let mapGeneration = 0;
  let jsonGeneration = 0;
  let reorderedProvider = '';
  let reorderDirection = 0;
  let countSignature = '';
  let countRun = 0;

  function motionAllowed() {
    const api = window.AnivexaMotion;
    if (api && typeof api.motionEnabled === 'function') return api.motionEnabled();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const paused = document.documentElement.classList.contains('motion-paused');
    return !reduced && !paused;
  }

  function tokenMs(name, fallback) {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const value = Number.parseFloat(raw);
    if (!Number.isFinite(value)) return fallback;
    return raw.endsWith('ms') ? value : value * 1000;
  }

  function animateCounts(root) {
    if (destroyed) return;
    const nodes = [...root.querySelectorAll('[data-count-up]')];
    if (!nodes.length) return;
    const signature = nodes.map((node) => node.dataset.countUp).join(':');
    if (signature === countSignature) return;
    countSignature = signature;
    if (!motionAllowed()) return;

    const run = ++countRun;
    const duration = Math.max(120, tokenMs('--motion-slower', 760));
    const start = performance.now();
    for (const node of nodes) {
      const target = Number(node.dataset.countUp);
      if (!Number.isFinite(target)) continue;
      node.textContent = '0';
      node.classList.add('is-counting');
      const step = (now) => {
        if (destroyed || run !== countRun || !node.isConnected) return;
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        node.textContent = String(Math.round(target * eased));
        if (t < 1) {
          requestAnimationFrame(step);
        } else {
          node.textContent = String(target);
          node.classList.remove('is-counting');
        }
      };
      requestAnimationFrame(step);
    }
  }

  function settings() {
    return store.getSettings() || {};
  }

  function navMarkup() {
    return `
      <nav class="settings__nav" aria-label="Settings sections">
        ${SECTIONS.map((item) => `
          <a class="settings__nav-link${item.id === section ? ' is-active' : ''}" href="${item.href}" data-link
            ${item.id === section ? 'aria-current="page"' : ''}>${esc(item.label)}</a>`).join('')}
      </nav>`;
  }

  function preferencesMarkup() {
    const current = settings();
    const preferred = Array.isArray(current.preferredProviders) ? current.preferredProviders : [];
    return `
      <div class="settings__groups">
        <section class="settings__group" aria-labelledby="settings-playback" data-reveal>
          ${groupHead('Playback', 'settings-playback', 'Playback', 'Tune how episodes start and which subtitle track and quality are preferred.')}
          ${toggleRow('autoplay', 'Autoplay', 'Start the next episode automatically when a stream loads. Turn off if you prefer to press play yourself.', current.autoplay !== false)}
          <div class="settings__row">
            <div class="settings__row-text">
              <label class="settings__label" for="setting-theme">Theme</label>
              <p class="settings__hint">Dark is the default; light is easier in bright rooms.</p>
            </div>
            <select class="select" id="setting-theme" data-setting="theme">
              <option value="dark"${current.theme === 'light' ? '' : ' selected'}>Dark</option>
              <option value="light"${current.theme === 'light' ? ' selected' : ''}>Light</option>
            </select>
          </div>
          <div class="settings__row">
            <div class="settings__row-text">
              <label class="settings__label" for="setting-defaultAudio">Default audio</label>
              <p class="settings__hint">Used when a provider offers both tracks.</p>
            </div>
            <select class="select" id="setting-defaultAudio" data-setting="defaultAudio">
              <option value="sub"${current.defaultAudio === 'dub' ? '' : ' selected'}>SUB</option>
              <option value="dub"${current.defaultAudio === 'dub' ? ' selected' : ''}>DUB</option>
            </select>
          </div>
          <div class="settings__row">
            <div class="settings__row-text">
              <label class="settings__label" for="setting-subtitleLanguage">Default subtitle language</label>
              <p class="settings__hint">Language code preferred for ASS subtitle tracks, e.g. en.</p>
            </div>
            <input class="input" id="setting-subtitleLanguage" data-setting="subtitleLanguage" list="subtitle-languages"
              value="${esc(current.subtitleLanguage || 'en')}" maxlength="16" autocomplete="off">
            <datalist id="subtitle-languages">
              ${SUBTITLE_OPTIONS.map((code) => `<option value="${esc(code)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="settings__row">
            <div class="settings__row-text">
              <label class="settings__label" for="setting-quality">Quality</label>
              <p class="settings__hint">Auto follows your connection; a fixed height picks the closest available level.</p>
            </div>
            <select class="select" id="setting-quality" data-setting="quality">
              ${QUALITY_OPTIONS.map(([value, label]) => `<option value="${esc(value)}"${String(current.quality || 'auto') === value ? ' selected' : ''}>${esc(label)}</option>`).join('')}
            </select>
          </div>
        </section>

        <section class="settings__group" aria-labelledby="settings-providers" data-reveal>
          ${groupHead('Priority', 'settings-providers', 'Preferred providers', `${preferred.length} active · checked providers are tried first, in this order.`)}
          ${providerRows(preferred, reorderedProvider, reorderDirection)}
        </section>

        <section class="settings__group" aria-labelledby="settings-content" data-reveal>
          ${groupHead('Boundaries', 'settings-content', 'Content & failover', 'Choose what is filtered and how playback recovers.')}
          ${toggleRow('hideMature', 'Hide mature titles', 'Filter adult-content titles from catalog results.', Boolean(current.hideMature))}
          ${toggleRow('allowProxyDecoded', 'Allow proxy-decoded streams', 'Enable streams the proxy can decode from encrypted manifests. Off by default.', Boolean(current.allowProxyDecoded))}
          ${toggleRow('autoFailover', 'Automatic failover', 'Try another provider when a stream fails, preserving your timestamp.', current.autoFailover !== false)}
        </section>

        <section class="settings__group" aria-labelledby="settings-diagnostics" data-reveal>
          ${groupHead('Diagnostics', 'settings-diagnostics', 'Debug telemetry', 'Optional local diagnostics for troubleshooting.')}
          ${toggleRow('debugTelemetry', 'Debug telemetry', 'Logs player/download errors to console and window.__anivexaTelemetry. No network send.', Boolean(current.debugTelemetry))}
        </section>
      </div>`;
  }

  function statusMarkup() {
    const rows = collectHealthRows(healthState.data?.telemetry ?? healthState.data);
    const uptime = healthState.data?.uptime;
    const uptimeLabel = Number.isFinite(Number(uptime))
      ? ` · uptime ${Math.floor(Number(uptime) / 60)}m`
      : '';
    const providerCount = new Set(rows.map((row) => String(row.provider))).size;
    const endpointCount = new Set(rows.map((row) => String(row.endpoint))).size;
    const metrics = rows.length ? `
      <div class="settings__metrics" aria-label="Telemetry summary">
        <div class="settings__metric"><span>Providers</span><strong class="mono" data-count-up="${providerCount}">${providerCount}</strong></div>
        <div class="settings__metric"><span>Endpoints</span><strong class="mono" data-count-up="${endpointCount}">${endpointCount}</strong></div>
        <div class="settings__metric"><span>Window</span><strong>24h</strong></div>
      </div>` : '';
    let body = '';
    if (healthState.status === 'loading') {
      body = `
        <div class="settings__status" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <span>Loading provider telemetry…</span>
        </div>
        <div class="settings__loading" aria-hidden="true">
          <span class="skeleton settings__loading-bar av-shimmer"></span>
          <span class="skeleton settings__loading-bar settings__loading-bar--short av-shimmer"></span>
        </div>`;
    } else if (healthState.status === 'error') {
      body = `
        <div class="empty-state settings__empty" data-reveal>
          <p class="empty-state__title">Could not load telemetry</p>
          <p class="empty-state__text">${esc(healthState.error)}</p>
          <div class="empty-state__actions"><button type="button" class="btn btn--primary btn--small" data-action="health-retry">Retry</button></div>
        </div>`;
    } else if (!rows.length) {
      body = `
        <div class="empty-state settings__empty" data-reveal>
          <p class="empty-state__title">No telemetry yet</p>
          <p class="empty-state__text">Data appears after you use the app.</p>
        </div>`;
    } else {
      body = `
        <div class="health__scroll">
          <table class="health__table">
            <caption class="sr-only">Rolling 24 hour provider and endpoint telemetry</caption>
            <thead><tr><th scope="col">Provider</th><th scope="col">Endpoint</th><th scope="col">Success</th><th scope="col">Failure</th><th scope="col">Median latency</th></tr></thead>
            <tbody>
              ${rows.map((row) => `<tr>
                <th scope="row">${esc(row.provider)}</th>
                <td class="mono">${esc(row.endpoint)}</td>
                <td>${fmt(row.success)}</td>
                <td>${fmt(row.failure)}</td>
                <td>${row.latency === null ? '—' : `${fmt(row.latency)} ms`}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    }
    return `
      <div class="settings__groups">
        <section class="settings__group" aria-labelledby="status-health" data-reveal>
          ${groupHead('Diagnostics', 'status-health', 'Provider health', `Rolling 24 hours${uptimeLabel}. The Anivexa API has no health endpoint — these numbers come from proxy traffic only.`)}
          ${metrics}
          ${body}
        </section>
      </div>`;
  }

  function toolsMarkup() {
    let mapBody = '';
    if (mapState.status === 'loading') {
      mapBody = '<p class="tools__loading" role="status"><span class="spinner" aria-hidden="true"></span> Resolving ID…<span class="skeleton tools__loading-bar av-shimmer" aria-hidden="true"></span></p>';
    } else if (mapState.status === 'error') {
      mapBody = `<p class="tools__error" role="alert">${esc(mapState.error)}</p>`;
    } else if (mapState.status === 'success') {
      mapBody = pillsMarkup(mapState.data?.mappings ?? mapState.data);
    } else {
      mapBody = '<p class="muted">Enter a numeric AniList ID to see provider mappings.</p>';
    }

    let jsonBody = '';
    if (jsonState.status === 'loading') {
      jsonBody = `<p class="tools__loading" role="status"><span class="spinner" aria-hidden="true"></span> ${jsonState.endpoint === 'episodes'
        ? 'Fetching episodes from all providers — this can take around 12 seconds…'
        : 'Fetching response…'}<span class="skeleton tools__loading-bar av-shimmer" aria-hidden="true"></span></p>`;
    } else if (jsonState.status === 'error') {
      jsonBody = `<p class="tools__error" role="alert">${esc(jsonState.error)}</p>`;
    } else if (jsonState.status === 'success') {
      jsonBody = `
        <div class="tools__result-head">
          <span class="section__meta mono">${esc(jsonState.endpoint)}</span>
          <button type="button" class="btn btn--ghost btn--small" data-action="copy" data-copy="${esc(JSON.stringify(jsonState.data, null, 2))}">Copy JSON</button>
        </div>
        <pre class="tools__json mono" tabindex="0">${esc(JSON.stringify(jsonState.data, null, 2))}</pre>`;
    } else {
      jsonBody = '<p class="muted">Choose an endpoint and run it to inspect the raw response.</p>';
    }

    return `
      <div class="tools">
        <header class="tools__intro">
          <p class="manage-eyebrow">Labs</p>
          <h2 class="section__title">Tools &amp; diagnostics</h2>
          <p class="section__meta">Inspect live proxy responses and convert IDs without leaving the app. These calls are read-only.</p>
        </header>

        <section class="settings__group tools__card" aria-labelledby="tools-converter" data-reveal>
          ${groupHead('Utility 01', 'tools-converter', 'ID converter', 'Convert an AniList ID into provider mapping IDs.')}
          <form class="tools__form" data-tool-form="map">
            <label class="sr-only" for="tools-map-id">AniList ID</label>
            <input class="input" id="tools-map-id" name="id" inputmode="numeric" placeholder="16498" value="${esc(mapState.id)}">
            <button type="submit" class="btn btn--primary btn--small">Convert</button>
          </form>
          <div class="tools__result" aria-live="polite">${mapBody}</div>
        </section>

        <section class="settings__group tools__card" aria-labelledby="tools-json" data-reveal>
          ${groupHead('Utility 02', 'tools-json', 'Raw JSON playground', 'Inspect exactly what the API returns. No transformations.')}
          <form class="tools__form" data-tool-form="json">
            <label class="sr-only" for="tools-json-endpoint">Endpoint</label>
            <select class="select" id="tools-json-endpoint" data-tool="endpoint">
              <option value="map"${jsonState.endpoint === 'map' ? ' selected' : ''}>/map/:id</option>
              <option value="episodes"${jsonState.endpoint === 'episodes' ? ' selected' : ''}>/episodes/:id</option>
              <option value="health"${jsonState.endpoint === 'health' ? ' selected' : ''}>/health (telemetry)</option>
            </select>
            <label class="sr-only" for="tools-json-id">AniList ID</label>
            <input class="input" id="tools-json-id" data-tool="id" inputmode="numeric" placeholder="16498" value="${esc(jsonState.id)}">
            <button type="submit" class="btn btn--primary btn--small">Run</button>
          </form>
          <div class="tools__result" aria-live="polite">${jsonBody}</div>
        </section>

        <section class="settings__group callout" aria-labelledby="tools-streams" data-reveal>
          ${groupHead('Reference', 'tools-streams', 'About encrypted and proxy-decoded streams')}
          <p>Some providers redirect to encrypted manifests — Reanime can 302 to FlixCloud, for example. A stream like that only plays when the proxy can decode it, so it is treated as a capability flag rather than a guarantee.</p>
          <p>Proxy-decoded streams stay out of automatic failover by default. Turn on <strong>Allow proxy-decoded streams</strong> in Preferences if you want them considered. Subtitles are ASS files and need a renderer; if one is unavailable, playback continues without subtitles.</p>
        </section>
      </div>`;
  }

  function render() {
    if (destroyed) return;
    container.innerHTML = `
      <div class="page settings">
        <div class="section__head">
          <div>
            <p class="manage-eyebrow">Account &amp; diagnostics</p>
            <h1 class="section__title">Settings</h1>
            <p class="section__meta">Preferences, provider status, and diagnostics. Developer tools live here — not in the main navigation.</p>
          </div>
        </div>
        ${navMarkup()}
        ${section === 'settings' ? preferencesMarkup() : section === 'status' ? statusMarkup() : toolsMarkup()}
      </div>`;

    reorderedProvider = '';
    reorderDirection = 0;
    window.AnivexaMotion?.observeReveals?.(container);
    animateCounts(container);
  }

  async function loadHealth() {
    const token = ++healthGeneration;
    healthState = { status: 'loading', data: null, error: '' };
    render();
    try {
      const data = await getHealth();
      if (destroyed || token !== healthGeneration) return;
      healthState = { status: 'success', data, error: '' };
    } catch (error) {
      if (destroyed || token !== healthGeneration) return;
      healthState = { status: 'error', data: null, error: error?.message || 'Could not load telemetry.' };
    }
    render();
  }

  async function copyText(value) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      toast('Copied to clipboard.', { type: 'success' });
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      try {
        textarea.select();
        document.execCommand('copy');
        toast('Copied to clipboard.', { type: 'success' });
      } catch {
        toast('Could not copy — select the text manually.', { type: 'error' });
      } finally {
        textarea.remove();
      }
    }
  }

  function handleChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    if (target.dataset.providerToggle) {
      const name = target.dataset.providerToggle;
      const next = settings().preferredProviders || [];
      const current = Array.isArray(next) ? next.filter((item) => PROVIDERS.includes(item)) : [];
      if (target.checked && !current.includes(name)) current.push(name);
      if (!target.checked) {
        const index = current.indexOf(name);
        if (index >= 0) current.splice(index, 1);
      }
      store.setSetting('preferredProviders', current);
      return;
    }
    const key = target.dataset.setting;
    if (!key) return;
    if (target.type === 'checkbox') {
      store.setSetting(key, target.checked);
    } else if (key === 'subtitleLanguage') {
      store.setSetting(key, target.value.trim() || 'en');
    } else {
      store.setSetting(key, target.value);
      if (key === 'theme') document.documentElement.dataset.theme = target.value;
    }
  }

  function moveProvider(name, direction) {
    const current = (settings().preferredProviders || []).filter((item) => PROVIDERS.includes(item));
    const index = current.indexOf(name);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return;
    [current[index], current[nextIndex]] = [current[nextIndex], current[index]];
    reorderedProvider = name;
    reorderDirection = direction;
    store.setSetting('preferredProviders', current);
  }

  function handleClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target || !container.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'provider-up') moveProvider(target.dataset.provider, -1);
    if (action === 'provider-down') moveProvider(target.dataset.provider, 1);
    if (action === 'health-retry') loadHealth();
    if (action === 'copy') copyText(target.dataset.copy || '');
  }

  function handleSubmit(event) {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form?.dataset?.toolForm) return;
    event.preventDefault();
    const which = form.dataset.toolForm;
    if (which === 'map') {
      const id = form.querySelector('[name="id"]')?.value.trim() || '';
      if (!isNumericId(id)) {
        toast('Enter a numeric AniList ID.', { type: 'error' });
        return;
      }
      mapState = { status: 'loading', id, data: null, error: '' };
      render();
      const token = ++mapGeneration;
      getMap(id).then((data) => {
        if (destroyed || token !== mapGeneration) return;
        mapState = { status: 'success', id, data, error: '' };
        render();
      }).catch((error) => {
        if (destroyed || token !== mapGeneration) return;
        mapState = { status: 'error', id, data: null, error: error?.message || 'Mapping lookup failed.' };
        render();
      });
      return;
    }
    if (which === 'json') {
      const endpoint = form.querySelector('[data-tool="endpoint"]')?.value || 'map';
      const id = form.querySelector('[data-tool="id"]')?.value.trim() || '';
      if (endpoint !== 'health' && !isNumericId(id)) {
        toast('Enter a numeric AniList ID.', { type: 'error' });
        return;
      }
      jsonState = { status: 'loading', endpoint, id, data: null, error: '' };
      render();
      const token = ++jsonGeneration;
      const request = endpoint === 'health' ? getHealth() : endpoint === 'episodes' ? getEpisodes(id) : getMap(id);
      request.then((data) => {
        if (destroyed || token !== jsonGeneration) return;
        jsonState = { status: 'success', endpoint, id, data, error: '' };
        render();
      }).catch((error) => {
        if (destroyed || token !== jsonGeneration) return;
        jsonState = { status: 'error', endpoint, id, data: null, error: error?.message || 'Request failed.' };
        render();
      });
    }
  }

  container.addEventListener('change', handleChange);
  container.addEventListener('click', handleClick);
  container.addEventListener('submit', handleSubmit);
  document.documentElement.dataset.theme = settings().theme === 'light' ? 'light' : 'dark';
  unsubscribe = store.subscribe(() => {
    document.documentElement.dataset.theme = settings().theme === 'light' ? 'light' : 'dark';
    render();
  });
  render();
  if (section === 'status') loadHealth();

  return {
    destroy() {
      destroyed = true;
      healthGeneration += 1;
      mapGeneration += 1;
      jsonGeneration += 1;
      countRun += 1;
      container.removeEventListener('change', handleChange);
      container.removeEventListener('click', handleClick);
      container.removeEventListener('submit', handleSubmit);
      unsubscribe();
    },
  };
}
