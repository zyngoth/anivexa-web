import http from 'node:http';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { createReadStream, promises as fsPromises } from 'node:fs';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZipArchive } from 'archiver';
import { TTLCache, cacheHeaders } from './cache.js';
import { telemetry } from './telemetry.js';
import { handleAuth } from './auth.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(HERE, '..', 'public');

const PORT = positiveInt(process.env.PORT, 4001);
const HOST = String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
const ANIVEXA_ORIGIN = String(process.env.ANIVEXA_ORIGIN || 'http://127.0.0.1:4000')
  .replace(/\/+$/, '');
const ANILIST_URL = 'https://graphql.anilist.co';
const USER_AGENT = process.env.PROXY_USER_AGENT
  || 'AnivexaWeb/1.0 (local proxy; https://anilist.co)';

const REQUEST_TIMEOUT_MS = positiveInt(process.env.PROXY_TIMEOUT_MS, 30_000);
const MEDIA_TIMEOUT_MS = positiveInt(process.env.MEDIA_TIMEOUT_MS, 15_000);
const ANILIST_TTL_MS = positiveInt(process.env.ANILIST_TTL_MS, 5 * 60 * 1000);
const ANILIST_STALE_TTL_MS = positiveInt(process.env.ANILIST_STALE_TTL_MS, 24 * 60 * 60 * 1000);
const MAP_TTL_MS = positiveInt(process.env.MAP_TTL_MS, 30 * 24 * 60 * 60 * 1000);
const MAP_STALE_TTL_MS = positiveInt(process.env.MAP_STALE_TTL_MS, 60 * 24 * 60 * 60 * 1000);
const EPISODES_TTL_MS = positiveInt(process.env.EPISODES_TTL_MS, 10 * 60 * 1000);
const EPISODES_STALE_TTL_MS = positiveInt(process.env.EPISODES_STALE_TTL_MS, 24 * 60 * 60 * 1000);
const WATCH_TTL_MS = positiveInt(process.env.WATCH_TTL_MS, 2 * 60 * 1000);
const WATCH_STALE_TTL_MS = positiveInt(process.env.WATCH_STALE_TTL_MS, 30 * 60 * 1000);

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const PROVIDERS = new Set([
  'anihq', 'reanime', 'anikoto', 'animegg', 'animenosub', 'anizone', 'aniwaves',
  'pahenime', 'kaa', 'kickassanime', 'animedunya', 'animeonsen', 'anipm',
  'animeheaven', 'mmani',
]);
const PROVIDER_ALIASES = { kickassanime: 'kaa' };

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'set-cookie',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
  '.m3u': 'application/vnd.apple.mpegurl; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
};

const anilistCache = new TTLCache({
  maxEntries: 128,
  maxBytes: 16 * 1024 * 1024,
});
const anivexaCache = new TTLCache({
  maxEntries: 256,
  maxBytes: 48 * 1024 * 1024,
});

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}

class UpstreamError extends HttpError {
  constructor(message, { status = 502, body = null, retry = null } = {}) {
    super(status, message, { body, retry });
    this.name = 'UpstreamError';
    this.retry = retry;
    this.body = body;
  }
}

function positiveInt(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

// Media relaying is the only user-controlled outbound fetch. Keep it away from
// the local machine, RFC1918 space, link-local metadata endpoints and other
// non-public ranges — including targets reached through DNS or redirects.
const BLOCKED_NETWORKS = [
  // IPv4: current network, private, CGNAT, loopback, link-local, benchmarking,
  // documentation, multicast and reserved space.
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24',
  '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24',
  '224.0.0.0/4', '240.0.0.0/4',
  // IPv6: unspecified, loopback, IPv4-compatible/mapped, NAT64, discard-only,
  // tunnels, documentation, unique-local, link-local and multicast.
  '::/96', '::1/128', '::ffff:0:0/96', '64:ff9b::/96', '100::/64',
  '2001::/32', '2001:db8::/32', '2002::/16', 'fc00::/7', 'fe80::/10', 'ff00::/8',
].map((cidr) => {
  const [base, prefix] = cidr.split('/');
  return { bytes: ipToBytes(base), prefix: Number(prefix) };
}).filter((network) => network.bytes);

const BLOCKED_HOSTNAMES = new Set([
  'localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback',
]);

function ipToBytes(value) {
  const text = String(value).toLowerCase().split('%')[0];
  const version = isIP(text);
  if (version === 4) {
    const parts = text.split('.').map(Number);
    if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    return Uint8Array.from(parts);
  }
  if (version !== 6) return null;

  // Expand an embedded IPv4 tail into its two hexadecimal groups first.
  const expanded = text.replace(
    /(\d{1,3}(?:\.\d{1,3}){3})$/,
    (_match, ipv4) => {
      const parts = ipv4.split('.').map(Number);
      return `${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
    },
  );
  const halves = expanded.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;

  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const bytes = new Uint8Array(16);
  groups.forEach((group, index) => {
    const number = parseInt(group, 16);
    bytes[index * 2] = (number >> 8) & 0xff;
    bytes[index * 2 + 1] = number & 0xff;
  });
  return bytes;
}

function prefixMatches(base, prefix, bytes) {
  if (base.length !== bytes.length) return false;
  const wholeBytes = Math.floor(prefix / 8);
  for (let index = 0; index < wholeBytes; index += 1) {
    if (base[index] !== bytes[index]) return false;
  }
  const remaining = prefix % 8;
  if (!remaining) return true;
  const mask = (0xff << (8 - remaining)) & 0xff;
  return (base[wholeBytes] & mask) === (bytes[wholeBytes] & mask);
}

function isBlockedAddress(address) {
  const bytes = ipToBytes(address);
  if (!bytes) return true; // Fail closed on anything that cannot be classified.
  return BLOCKED_NETWORKS.some((network) => prefixMatches(network.bytes, network.prefix, bytes));
}

function isBlockedHostname(hostname) {
  const lower = String(hostname).toLowerCase().replace(/\.$/, '');
  if (BLOCKED_HOSTNAMES.has(lower)) return true;
  return ['.localhost', '.local', '.internal', '.localdomain']
    .some((suffix) => lower.endsWith(suffix));
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Range, If-Range, Authorization, X-Requested-With',
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Proxy-Cache, X-Proxy-Fetched-At, Content-Range, Content-Length, Content-Type, Retry-After',
  );
}

function sendJson(res, status, payload, { head = false, headers = {} } = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.statusCode = status;
  setCors(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) res.setHeader(name, String(value));
  }
  res.end(head ? undefined : body);
}

function recordProxy(endpoint, provider, status, started, ok) {
  telemetry.record({
    endpoint,
    provider,
    status,
    latencyMs: Math.max(0, Date.now() - started),
    ok,
  });
}

function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS, {
  keepTimerForBody = false,
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const clear = () => clearTimeout(timer);

  const promise = fetch(url, { ...options, signal: controller.signal });
  if (!keepTimerForBody) return promise.finally(clear);

  return promise.then((response) => {
    response.proxyClearTimeout = clear;
    return response;
  }, (err) => {
    clear();
    throw err;
  });
}

function clearFetchTimer(response) {
  if (typeof response?.proxyClearTimeout === 'function') {
    response.proxyClearTimeout();
    delete response.proxyClearTimeout;
  }
}

function friendlyError(err, fallback) {
  if (!err) return fallback;
  if (err.name === 'AbortError') return `${fallback} timed out`;
  return err.message || fallback;
}

function retryFrom(value) {
  if (!value || typeof value !== 'object') return { retryAfter: null, retryAfterMs: null };
  const seconds = value.retryAfter ?? value.retry_after ?? value.retry;
  const milliseconds = value.retryAfterMs ?? value.retry_after_ms;
  if (Number.isFinite(Number(seconds))) {
    return {
      retryAfter: Math.max(0, Math.ceil(Number(seconds))),
      retryAfterMs: Number.isFinite(Number(milliseconds))
        ? Math.max(0, Number(milliseconds))
        : Math.max(0, Number(seconds) * 1000),
    };
  }
  return { retryAfter: null, retryAfterMs: null };
}

function parseRetryAfter(response, body) {
  const header = response?.headers?.get?.('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) {
      return { retryAfter: Math.max(0, Math.ceil(seconds)), retryAfterMs: Math.max(0, seconds * 1000) };
    }
    const date = Date.parse(header);
    if (Number.isFinite(date)) {
      const delayMs = Math.max(0, date - Date.now());
      return { retryAfter: Math.ceil(delayMs / 1000), retryAfterMs: delayMs };
    }
  }
  return retryFrom(body);
}

function retryHeaders(retry) {
  if (!retry || retry.retryAfter === null || retry.retryAfter === undefined) return {};
  return {
    'Retry-After': String(retry.retryAfter),
    'X-Proxy-Retry-After-Ms': String(retry.retryAfterMs ?? retry.retryAfter * 1000),
  };
}

function errorPayload(message, err, retry = null) {
  const resolvedRetry = retry ?? err?.retry ?? { retryAfter: null, retryAfterMs: null };
  const payload = {
    error: message,
    detail: friendlyError(err, ''),
    retryAfter: resolvedRetry.retryAfter ?? null,
    retryAfterMs: resolvedRetry.retryAfterMs ?? null,
  };
  if (err?.body) payload.upstream = err.body;
  return payload;
}

async function readBody(req, limitBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      throw new HttpError(413, 'Request body too large');
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return '';
  return Buffer.concat(chunks).toString('utf8');
}

function collectHeaders(headers) {
  const result = {};
  if (!headers) return result;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => { result[key.toLowerCase()] = value; });
  } else {
    for (const [key, value] of Object.entries(headers)) result[key.toLowerCase()] = value;
  }
  return result;
}

function applyUpstreamHeaders(res, headers, { skip = new Set() } = {}) {
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === 'content-length' || lower === 'content-encoding') continue;
    if (skip.has(lower)) continue;
    try {
      res.setHeader(name, value);
    } catch {
      // Ignore invalid upstream header values rather than crashing the proxy.
    }
  }
}

function headerValue(headers, name) {
  return headers?.[name.toLowerCase()];
}

function sendPayload(req, res, payload, { state, fetchedAt }) {
  const headers = payload.headers || {};
  const body = Buffer.isBuffer(payload.body)
    ? payload.body
    : Buffer.from(JSON.stringify(payload.body ?? null));

  res.statusCode = payload.status || 200;
  applyUpstreamHeaders(res, headers, { skip: new Set(['content-type']) });
  setCors(res);
  res.setHeader('Content-Type', headerValue(headers, 'content-type') || 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [name, value] of Object.entries(cacheHeaders(state, fetchedAt))) {
    res.setHeader(name, value);
  }
  if (req.method === 'HEAD') return res.end();
  return res.end(body);
}

function upstreamRequestHeaders(req, extra = {}) {
  const headers = {
    Accept: req.headers.accept || 'application/json, */*',
    'User-Agent': USER_AGENT,
    'Accept-Encoding': 'identity',
  };
  for (const name of ['authorization', 'range', 'if-range', 'x-requested-with']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  return { ...headers, ...extra };
}

function safeJson(buffer) {
  if (!Buffer.isBuffer(buffer)) return buffer;
  const text = buffer.toString('utf8').slice(0, 2_000_000);
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 1000);
  }
}

function normalizeEndpoint(pathname) {
  if (pathname === '/api/health') return '/api/health';
  if (pathname === '/api/anilist') return '/api/anilist';
  if (pathname === '/api/media' || pathname.startsWith('/api/media/')) return '/api/media';
  if (pathname === '/api/download') return '/api/download';
  if (pathname === '/api/season-zip') return '/api/season-zip';
  if (pathname.startsWith('/api/anivexa/map/')) return '/api/anivexa/map/:id';
  if (pathname.startsWith('/api/anivexa/episodes/')) return '/api/anivexa/episodes/:id';
  if (pathname.startsWith('/api/anivexa/watch/')) return '/api/anivexa/watch/:episode';
  if (pathname.startsWith('/api/anivexa/stream/')) return '/api/anivexa/stream/:id';
  if (pathname.startsWith('/api/anivexa/')) return '/api/anivexa/other';
  return pathname;
}

function parseProvider(upstreamPath) {
  const segments = String(upstreamPath).split('/').filter(Boolean);
  const candidates = segments[0] === 'episodes'
    ? segments.slice(1, -1)
    : segments.slice(1, 3);
  for (const candidate of candidates) {
    if (PROVIDERS.has(candidate)) return PROVIDER_ALIASES[candidate] || candidate;
  }
  return 'anivexa';
}

function ttlForUpstreamPath(upstreamPath) {
  if (upstreamPath.startsWith('/map/')) {
    return { ttlMs: MAP_TTL_MS, staleTtlMs: MAP_STALE_TTL_MS };
  }
  if (upstreamPath.startsWith('/episodes/')) {
    return { ttlMs: EPISODES_TTL_MS, staleTtlMs: EPISODES_STALE_TTL_MS };
  }
  if (upstreamPath.startsWith('/watch/')) {
    return { ttlMs: WATCH_TTL_MS, staleTtlMs: WATCH_STALE_TTL_MS };
  }
  return { ttlMs: 0, staleTtlMs: 0 };
}

function validateNumericAnimeId(upstreamPath) {
  if (!upstreamPath.startsWith('/map/') && !upstreamPath.startsWith('/episodes/')) return;
  const segments = upstreamPath.split('/').filter(Boolean);
  const last = segments[segments.length - 1];
  if (!/^\d+$/.test(last || '')) {
    throw new HttpError(400, 'AniList id must be numeric');
  }
}

function cacheState(result) {
  if (result.revalidating) return 'stale';
  return result.fromCache ? 'hit' : 'miss';
}

async function handleHealth(req, res, started) {
  const summary = telemetry.summary();
  recordProxy('/api/health', 'proxy', 200, started, true);
  sendJson(res, 200, {
    ok: true,
    uptime: summary.uptime,
    telemetry: summary,
  }, { head: req.method === 'HEAD' });
}

async function handleAnilist(req, res, url, started) {
  const endpoint = '/api/anilist';
  const provider = 'anilist';
  let status = 500;
  let ok = false;

  // Telemetry belongs to the inbound request, not to the cache loader. The
  // loader can also run as an unattended stale revalidation, so recording in
  // both places double-counted cold misses.
  try {
    if (req.method !== 'POST') {
      throw new HttpError(405, 'POST is required for /api/anilist');
    }

    const raw = await readBody(req);
    let input;
    try {
      input = raw ? JSON.parse(raw) : {};
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
    if (!input || typeof input.query !== 'string' || !input.query.trim()) {
      throw new HttpError(400, 'A GraphQL query string is required');
    }

    const forwardBody = JSON.stringify({
      query: input.query,
      variables: input.variables && typeof input.variables === 'object' ? input.variables : {},
      ...(input.operationName ? { operationName: input.operationName } : {}),
    });

    const loader = async () => {
      let response;
      try {
        response = await fetchWithTimeout(ANILIST_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
            'Accept-Encoding': 'identity',
          },
          body: forwardBody,
        }, REQUEST_TIMEOUT_MS, { keepTimerForBody: true });
      } catch (err) {
        throw new UpstreamError(friendlyError(err, 'AniList request failed'), {
          status: 502,
        });
      }

      let text;
      try {
        text = await response.text();
      } finally {
        clearFetchTimer(response);
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text.slice(0, 1000) };
      }

      const retry = parseRetryAfter(response, parsed);
      const graphErrors = Array.isArray(parsed?.errors) && parsed.errors.length
        ? parsed.errors
        : null;
      const upstreamOk = response.ok && !graphErrors;

      const body = graphErrors
        ? { error: graphErrors[0]?.message || 'AniList GraphQL error', errors: graphErrors }
        : parsed;
      const payload = {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body,
      };

      if (!upstreamOk) {
        const message = graphErrors?.[0]?.message
          || `AniList responded ${response.status}`;
        const failureStatus = response.status === 429
          ? 429
          : (response.status >= 400 && response.status < 600 ? response.status : 502);
        throw new UpstreamError(message, { status: failureStatus, body, retry });
      }

      return {
        value: payload,
        ttlMs: ANILIST_TTL_MS,
        staleTtlMs: ANILIST_STALE_TTL_MS,
        size: Buffer.byteLength(JSON.stringify(body)),
      };
    };

    const result = await anilistCache.staleWhileRevalidate(forwardBody, loader, {
      ttlMs: ANILIST_TTL_MS,
      staleTtlMs: ANILIST_STALE_TTL_MS,
    });

    if (result.revalidation) result.revalidation.catch(() => {});
    const state = cacheState(result);
    const fetchedAt = result.entry?.fetchedAt || Date.now();
    status = result.value?.status || 200;
    sendPayload(req, res, result.value, { state, fetchedAt });
    ok = true;
  } catch (err) {
    status = err instanceof HttpError ? err.status : 500;
    throw err;
  } finally {
    recordProxy(endpoint, provider, status, started, ok);
  }
}

async function handleAnivexa(req, res, url, started) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, 'Only GET and HEAD are supported for /api/anivexa/*');
  }

  const upstreamPath = url.pathname.slice('/api/anivexa'.length) || '/';
  validateNumericAnimeId(upstreamPath);

  const target = new URL(`${ANIVEXA_ORIGIN}${upstreamPath}${url.search}`);
  const endpoint = normalizeEndpoint(url.pathname);
  const provider = parseProvider(upstreamPath);
  const { ttlMs, staleTtlMs } = ttlForUpstreamPath(upstreamPath);

  const loader = async () => {
    const fetchStarted = Date.now();
    let response;
    try {
      response = await fetchWithTimeout(target, {
        method: 'GET',
        headers: upstreamRequestHeaders(req),
        redirect: 'manual',
      }, REQUEST_TIMEOUT_MS, { keepTimerForBody: true });
    } catch (err) {
      recordProxy(endpoint, provider, 0, fetchStarted, false);
      throw new UpstreamError(friendlyError(err, 'Anivexa API request failed'), {
        status: 502,
      });
    }

    let body;
    try {
      body = Buffer.from(await response.arrayBuffer());
    } finally {
      clearFetchTimer(response);
    }
    const headers = collectHeaders(response.headers);
    const ok = response.ok || response.status === 302 || response.status === 304;
    recordProxy(endpoint, provider, response.status, fetchStarted, ok);

    const payload = { status: response.status, headers, body };
    if (!ok) {
      const parsed = safeJson(body);
      const retry = parseRetryAfter(response, parsed);
      throw new UpstreamError(
        `Anivexa API responded ${response.status}`,
        { status: response.status, body: parsed, retry },
      );
    }

    return { value: payload, ttlMs, staleTtlMs, size: body.length };
  };

  if (ttlMs <= 0) {
    const payload = await loader();
    return sendPayload(req, res, payload, {
      state: 'miss',
      fetchedAt: Date.now(),
    });
  }

  const result = await anivexaCache.staleWhileRevalidate(target.toString(), loader, {
    ttlMs,
    staleTtlMs,
  });
  if (result.revalidation) result.revalidation.catch(() => {});

  return sendPayload(req, res, result.value, {
    state: cacheState(result),
    fetchedAt: result.entry?.fetchedAt || Date.now(),
  });
}

const MANIFEST_EXT = /\.(?:m3u8|m3u)(?:\?|$)/i;
const MANIFEST_TYPE = /(?:mpegurl|m3u)/i;
const NON_HTTP_SCHEME = /^(?:data|blob|skd|skd\+|crypto|javascript|about):/i;

function proxyMediaUrl(absolute, proxyOrigin = '') {
  // Add a dummy .ts extension for ffmpeg's HLS demuxer allowed_extensions check.
  const base = proxyOrigin ? '/api/media/seg.ts' : '/api/media';
  const p = `${base}?url=${encodeURIComponent(absolute)}`;
  return proxyOrigin ? `${String(proxyOrigin).replace(/\/+$/, '')}${p}` : p;
}

function rewriteUri(raw, baseUrl, proxyOrigin = '') {
  const value = String(raw).trim();
  if (!value || value.startsWith('#') || NON_HTTP_SCHEME.test(value)) return raw;
  try {
    const resolved = new URL(value, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return raw;
    return proxyMediaUrl(resolved.toString(), proxyOrigin);
  } catch {
    return raw;
  }
}

function rewriteManifest(text, baseUrl, proxyOrigin = '') {
  return text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;

    if (trimmed.startsWith('#')) {
      return line.replace(
        /\bURI\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s]+))/g,
        (match, doubleQuoted, singleQuoted, bare) => {
          const raw = doubleQuoted ?? singleQuoted ?? bare;
          const rewritten = rewriteUri(raw, baseUrl, proxyOrigin);
          if (rewritten === raw) return match;
          if (doubleQuoted !== undefined) return `URI="${rewritten}"`;
          if (singleQuoted !== undefined) return `URI='${rewritten}'`;
          return `URI=${rewritten}`;
        },
      );
    }

    const rewritten = rewriteUri(trimmed, baseUrl, proxyOrigin);
    return rewritten === trimmed ? line : line.replace(trimmed, rewritten);
  }).join('\n');
}

function safeContentDispositionFilename(raw) {
  const name = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
  return name || 'download';
}

function setMediaHeaders(res, response, headers, {
  statusOverride,
  contentType,
  contentLength,
  manifest = false,
  downloadFilename = '',
}) {
  res.statusCode = statusOverride || response.status || 200;
  applyUpstreamHeaders(res, headers);
  setCors(res);
  res.setHeader('Content-Type', contentType || headerValue(headers, 'content-type') || 'application/octet-stream');
  if (Number.isFinite(contentLength)) {
    res.setHeader('Content-Length', String(contentLength));
  } else {
    res.removeHeader('Content-Length');
  }
  if (!headerValue(headers, 'accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (downloadFilename) {
    const safe = safeContentDispositionFilename(downloadFilename);
    res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(safe)}`);
  }
  if (manifest) res.setHeader('Cache-Control', 'public, max-age=60');
  for (const [name, value] of Object.entries(cacheHeaders('miss', Date.now()))) {
    res.setHeader(name, value);
  }
}

async function pipeWebStream(stream, res) {
  const reader = stream.getReader();
  try {
    while (!res.destroyed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
    if (!res.writableEnded) res.end();
  } catch (err) {
    try {
      reader.releaseLock?.();
    } catch {
      // The stream may already be closed.
    }
    if (!res.writableEnded && !res.destroyed) res.destroy();
  }
}

const MAX_MEDIA_REDIRECTS = 5;

// Validate the literal URL and every address DNS returns, then repeat for
// each redirect hop. A public host must never be able to bounce the relay
// into loopback, private, link-local or other restricted network space.
async function assertSafeMediaTarget(candidate, reject) {
  let target;
  try {
    target = new URL(candidate);
  } catch {
    return reject(400, 'Invalid url parameter');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return reject(403, 'Only http(s) media URLs are allowed');
  }
  if (target.username || target.password) {
    return reject(403, 'Media URLs with credentials are not allowed');
  }

  const hostname = target.hostname
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    .toLowerCase();
  if (!hostname) return reject(403, 'Media URL must include a host');

  if (isIP(hostname) !== 0) {
    if (isBlockedAddress(hostname)) return reject(403, `Blocked media target: ${hostname}`);
    return target;
  }

  if (isBlockedHostname(hostname)) return reject(403, `Blocked media target: ${hostname}`);
  let addresses;
  try {
    addresses = await dnsLookup(hostname, { all: true });
  } catch {
    return reject(502, `Could not resolve media host: ${hostname}`);
  }
  if (!addresses.length) return reject(502, `Could not resolve media host: ${hostname}`);
  if (addresses.some(({ address }) => isBlockedAddress(address))) {
    return reject(403, `Blocked media target: ${hostname} resolves to a restricted address`);
  }
  return target;
}

async function fetchMediaSafely(initial, { method, headers, reject, onError }) {
  let current = initial;
  for (let hop = 0; hop <= MAX_MEDIA_REDIRECTS; hop += 1) {
    let response;
    try {
      response = await fetchWithTimeout(current, {
        method,
        headers,
        redirect: 'manual',
      }, MEDIA_TIMEOUT_MS);
    } catch (err) {
      onError?.(err);
      throw new UpstreamError(friendlyError(err, 'Media relay failed'), {
        status: err.name === 'AbortError' ? 504 : 502,
      });
    }

    const location = response.headers.get('location');
    if (!location || response.status < 300 || response.status >= 400) {
      return { response, finalUrl: current };
    }
    if (response.body) await response.body.cancel().catch(() => {});
    if (hop === MAX_MEDIA_REDIRECTS) reject(403, 'Too many media redirects');

    let next;
    try {
      next = new URL(location, current);
    } catch {
      return reject(400, 'Invalid media redirect target');
    }
    current = await assertSafeMediaTarget(next, reject);
  }
  return reject(403, 'Too many media redirects');
}

const DOWNLOAD_TIMEOUT_MS = positiveInt(process.env.DOWNLOAD_TIMEOUT_MS, 30 * 60 * 1000);

async function withHlsTranscode({ manifestText, manifestUrl, outputPath, onSpawn }) {
  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'anivexa-dl-'));
  const manifestPath = path.join(tmpDir, 'index.m3u8');
  const localOrigin = `http://127.0.0.1:${PORT}`;
  const rewritten = rewriteManifest(manifestText, manifestUrl, localOrigin);
  await fsPromises.writeFile(manifestPath, rewritten, 'utf8');

  let ffmpeg = null;
  let finished = false;
  const cleanup = async () => {
    if (ffmpeg && !ffmpeg.killed) {
      try { ffmpeg.kill('SIGKILL'); } catch {}
    }
    await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  };

  return await new Promise((resolve) => {
    const outputArgs = outputPath
      ? ['-movflags', 'frag_keyframe+empty_moov+faststart', '-f', 'mp4', outputPath]
      : ['-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'];
    ffmpeg = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-protocol_whitelist', 'file,http,https,tcp,tls,crypto',
      '-allowed_extensions', '3gp,aac,avi,ac3,eac3,flac,m4a,m4s,m4v,mkv,mov,mp2,mp3,mp4,mpeg,mpegts,mpg,ogg,ogv,oga,ts,vob,vtt,wav,webvtt,cmfv,cmfa,ec3,fmp4,m3u8,key,txt',
      '-i', manifestPath,
      '-map', '0:v:0?',
      '-map', '0:a:0?',
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      ...outputArgs,
    ], { stdio: ['ignore', outputPath ? 'ignore' : 'pipe', 'pipe'] });

    let stderr = '';
    ffmpeg.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000);
    });

    const finish = async (ok, detail) => {
      if (finished) return;
      finished = true;
      await cleanup();
      resolve({ ok, detail: detail || stderr.slice(-500) });
    };

    onSpawn?.({ ffmpeg, finish, getStderr: () => stderr });

    ffmpeg.on('error', (err) => finish(false, err.message));
    ffmpeg.on('close', (code) => {
      if (code === 0) return finish(true);
      return finish(false, stderr.slice(-500) || `ffmpeg exited with code ${code}`);
    });

    setTimeout(() => {
      if (!finished) {
        try { ffmpeg.kill('SIGKILL'); } catch {}
        finish(false, 'Transcode timed out');
      }
    }, DOWNLOAD_TIMEOUT_MS).unref?.();
  });
}

async function transcodeHlsToMp4({ manifestText, manifestUrl, filename, req, res, started }) {
  const endpoint = '/api/download';
  const provider = 'download';
  const safeName = safeContentDispositionFilename(filename || 'video.mp4');
  const dlName = safeName.endsWith('.mp4') ? safeName : `${safeName}.mp4`;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Disposition', `attachment; filename="${dlName}"; filename*=UTF-8''${encodeURIComponent(dlName)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  setCors(res);

  const result = await withHlsTranscode({
    manifestText,
    manifestUrl,
    onSpawn: ({ ffmpeg }) => {
      ffmpeg.stdout.on('data', (chunk) => {
        if (!res.writableEnded) res.write(chunk);
      });
      ffmpeg.stdout.on('error', () => { try { ffmpeg.kill('SIGKILL'); } catch {} });
      req.on('close', () => {
        if (!res.writableEnded) { try { ffmpeg.kill('SIGKILL'); } catch {} }
      });
    },
  });

  recordProxy(endpoint, provider, result.ok ? 200 : 502, started, result.ok);
  if (!result.ok) {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'HLS transcode failed', detail: result.detail });
    } else if (!res.writableEnded) {
      res.destroy();
    }
  } else if (!res.writableEnded) {
    res.end();
  }
}

async function handleDownload(req, res, url, started) {
  const rawUrl = url.searchParams.get('url');
  const downloadFilename = String(url.searchParams.get('filename') || 'download.mp4').slice(0, 140);
  const endpoint = '/api/download';
  const provider = 'download';
  const reject = (status, message) => {
    recordProxy(endpoint, provider, status, started, false);
    throw new HttpError(status, message);
  };
  const onFetchError = () => recordProxy(endpoint, provider, 0, started, false);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    reject(405, 'Only GET and HEAD are supported for /api/download');
  }
  if (!rawUrl) reject(400, 'Missing required url parameter');

  const initialTarget = await assertSafeMediaTarget(rawUrl, reject);
  const head = req.method === 'HEAD';
  const headers = {
    Accept: '*/*',
    'User-Agent': USER_AGENT,
    'Accept-Encoding': 'identity',
    Referer: `${initialTarget.origin}/`,
    Origin: initialTarget.origin,
  };

  const fetched = await fetchMediaSafely(initialTarget, { method: 'GET', headers, reject, onError: onFetchError });
  const response = fetched.response;
  const target = fetched.finalUrl;
  const upstream = collectHeaders(response.headers);
  const contentType = headerValue(upstream, 'content-type') || '';
  const ok = response.ok || response.status === 206 || response.status === 304;
  if (!ok) {
    const detail = await response.text().catch(() => '');
    recordProxy(endpoint, provider, response.status, started, false);
    return sendJson(res, response.status >= 400 && response.status < 600 ? response.status : 502, {
      error: 'Download failed',
      detail: detail.slice(0, 500),
    }, { head });
  }

  const isManifest = MANIFEST_EXT.test(target.pathname) || MANIFEST_TYPE.test(contentType);
  if (isManifest) {
    const text = await response.text().catch(() => '');
    if (!text.trimStart().startsWith('#EXTM3U')) {
      recordProxy(endpoint, provider, 415, started, false);
      return sendJson(res, 415, { error: 'Unsupported manifest format', detail: 'Only HLS (.m3u8) manifests are supported for server-side download.' }, { head });
    }
    if (head) {
      recordProxy(endpoint, provider, 200, started, true);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${safeContentDispositionFilename(downloadFilename)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      setCors(res);
      return res.end();
    }
    return await transcodeHlsToMp4({ manifestText: text, manifestUrl: target.toString(), filename: downloadFilename, req, res, started });
  }

  // Direct file: stream through with attachment disposition.
  recordProxy(endpoint, provider, response.status, started, true);
  const contentLength = Number(headerValue(upstream, 'content-length'));
  setMediaHeaders(res, response, upstream, {
    contentType: contentType || 'application/octet-stream',
    contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
    downloadFilename,
  });
  if (head || !response.body) return res.end();
  return pipeWebStream(response.body, res);
}

async function handleMedia(req, res, url, started) {
  const rawUrl = url.searchParams.get('url');
  const downloadFilename = String(url.searchParams.get('filename') || '').slice(0, 140);
  const endpoint = '/api/media';
  const provider = 'media';

  const reject = (status, message) => {
    recordProxy(endpoint, provider, status, started, false);
    throw new HttpError(status, message);
  };
  const onFetchError = () => recordProxy(endpoint, provider, 0, started, false);

  if (!rawUrl) reject(400, 'Missing required url parameter');

  let target = await assertSafeMediaTarget(rawUrl, reject);
  const head = req.method === 'HEAD';
  const manifestByExtension = MANIFEST_EXT.test(target.pathname);
  const headers = {
    Accept: '*/*',
    'User-Agent': USER_AGENT,
    'Accept-Encoding': 'identity',
    Referer: `${target.origin}/`,
    Origin: target.origin,
  };
  if (!manifestByExtension && req.headers.range) headers.Range = req.headers.range;
  if (!manifestByExtension && req.headers['if-range']) headers['If-Range'] = req.headers['if-range'];

  let response;
  let headRangeFallback = false;
  const fetchOpts = { reject, onError: onFetchError };
  if (head) {
    const first = await fetchMediaSafely(target, { method: 'HEAD', headers, ...fetchOpts });
    response = first.response;
    target = first.finalUrl;
    if (response.status === 405 || response.status === 501) {
      const fallback = await fetchMediaSafely(target, {
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-' },
        ...fetchOpts,
      });
      response = fallback.response;
      target = fallback.finalUrl;
      headRangeFallback = true;
      if (response.body) await response.body.cancel().catch(() => {});
    }
  } else {
    const fetched = await fetchMediaSafely(target, { method: 'GET', headers, ...fetchOpts });
    response = fetched.response;
    target = fetched.finalUrl;
  }

  const upstream = collectHeaders(response.headers);
  const contentType = headerValue(upstream, 'content-type') || '';
  const ok = response.ok || response.status === 206 || response.status === 304;
  recordProxy(endpoint, provider, response.status, started, ok);

  if (!ok) {
    const detail = await response.text().catch(() => '');
    return sendJson(res, response.status >= 400 && response.status < 600 ? response.status : 502, {
      error: 'Media relay failed',
      detail: detail.slice(0, 500),
      retryAfter: null,
      retryAfterMs: null,
    }, { head });
  }

  const shouldInspectAsText = !head && (manifestByExtension || MANIFEST_TYPE.test(contentType));
  if (shouldInspectAsText) {
    const buffer = Buffer.from(await response.arrayBuffer());
    const text = buffer.toString('utf8');
    if (text.trimStart().startsWith('#EXTM3U')) {
      if (downloadFilename) {
        return sendJson(res, 415, {
          error: 'HLS stream cannot be downloaded as a video file',
          detail: 'This source is an HLS playlist (.m3u8), not a direct video file. Use an external HLS downloader.',
        }, { head });
      }
      const ffmpegStyle = String(url.pathname || '').includes('/seg');
      const proxyOrigin = ffmpegStyle ? `http://127.0.0.1:${PORT}` : '';
      const rewritten = Buffer.from(rewriteManifest(text, target.toString(), proxyOrigin));
      setMediaHeaders(res, response, upstream, {
        contentType: 'application/vnd.apple.mpegurl; charset=utf-8',
        contentLength: rewritten.length,
        manifest: true,
        downloadFilename,
      });
      return res.end(rewritten);
    }
    setMediaHeaders(res, response, upstream, {
      contentType: contentType || 'application/octet-stream',
      contentLength: buffer.length,
      downloadFilename,
    });
    return res.end(buffer);
  }

  const contentRangeMatch = head && headRangeFallback
    ? /\/(\d+)\s*$/.exec(headerValue(upstream, 'content-range') || '')
    : null;
  const contentLength = head && headRangeFallback
    ? (contentRangeMatch ? Number(contentRangeMatch[1]) : undefined)
    : Number(headerValue(upstream, 'content-length'));
  const statusOverride = head && headRangeFallback ? 200 : undefined;

  setMediaHeaders(res, response, upstream, {
    statusOverride,
    contentType: contentType || 'application/octet-stream',
    contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
    downloadFilename,
  });

  if (head || !response.body) return res.end();
  return pipeWebStream(response.body, res);
}

const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_NAME = 140;

function zipSafeName(raw, fallback) {
  const name = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_ZIP_ENTRY_NAME);
  return name || fallback;
}

async function parseSeasonZipPayload(req) {
  const raw = await readBody(req, 1024 * 1024);
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (type.includes('application/json')) return JSON.parse(raw || '{}');
  const field = new URLSearchParams(raw).get('payload');
  return JSON.parse(field || '{}');
}

/**
 * Streams a whole season as one ZIP. Episode URLs are gathered by the client
 * from the watch API; every URL still goes through the same SSRF checks as the
 * media relay before anything is written to the response.
 */
async function handleSeasonZip(req, res, started) {
  const endpoint = '/api/season-zip';
  const provider = 'season-zip';
  const reject = (status, message) => {
    recordProxy(endpoint, provider, status, started, false);
    throw new HttpError(status, message);
  };

  if (req.method !== 'POST') reject(405, 'Method not allowed');

  let payload;
  try {
    payload = await parseSeasonZipPayload(req);
  } catch {
    return reject(400, 'Invalid season ZIP payload');
  }

  const rawEpisodes = Array.isArray(payload?.episodes) ? payload.episodes : [];
  if (!rawEpisodes.length) reject(400, 'No episodes were provided');
  if (rawEpisodes.length > MAX_ZIP_ENTRIES) {
    reject(413, `A season ZIP can contain at most ${MAX_ZIP_ENTRIES} episodes`);
  }

  const title = String(payload?.title || 'anivexa-season');
  const zipTitle = zipSafeName(title, 'anivexa-season');
  const usedNames = new Set();
  const entries = [];
  const failures = [];
  for (const [index, item] of rawEpisodes.entries()) {
    const rawUrl = typeof item === 'string' ? item : item?.url;
    const fallbackName = `episode-${index + 1}`;
    const base = zipSafeName(item?.name || fallbackName, fallbackName);
    if (!rawUrl || typeof rawUrl !== 'string') {
      failures.push(`${base} (no URL)`);
      continue;
    }
    let target;
    try {
      target = await assertSafeMediaTarget(rawUrl, reject);
    } catch (err) {
      // An unreachable or malformed source is skipped, never allowed to kill
      // the archive. Restricted targets are still rejected outright.
      if (err instanceof HttpError && (err.status === 400 || err.status === 502)) {
        failures.push(`${base} (${err.message})`);
        continue;
      }
      throw err;
    }
    let name = base;
    let suffix = 2;
    while (usedNames.has(name.toLowerCase())) {
      const dot = base.lastIndexOf('.');
      name = dot > 0
        ? `${base.slice(0, dot)}-${suffix}${base.slice(dot)}`
        : `${base}-${suffix}`;
      suffix += 1;
    }
    usedNames.add(name.toLowerCase());
    entries.push({ target, name });
  }

  if (!entries.length) reject(400, 'No downloadable episode URLs were provided');
  recordProxy(endpoint, provider, 200, started, true);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zipTitle}-season.zip"; filename*=UTF-8''${encodeURIComponent(`${title} - Season.zip`)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  setCors(res);

  const archive = new ZipArchive({ store: true, forceZip64: true });
  const activeResponses = new Set();
  let completed = false;

  const abortActive = () => {
    if (completed) return;
    for (const response of activeResponses) {
      response.body?.cancel().catch(() => {});
    }
    activeResponses.clear();
  };
  res.on('close', abortActive);

  archive.on('warning', (err) => {
    console.warn('[season-zip] skipped entry:', err.message);
  });
  archive.on('error', (err) => {
    console.error('[season-zip] archive failed:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Could not build the season ZIP' });
    else if (!res.writableEnded) res.destroy();
  });

  archive.pipe(res);

  const headers = {
    Accept: '*/*',
    'User-Agent': USER_AGENT,
    'Accept-Encoding': 'identity',
  };
  const skip = (_status, message) => { throw new Error(message); };

  let added = 0;
  for (const entry of entries) {
    if (res.destroyed) break;
    try {
      const fetched = await fetchMediaSafely(entry.target, {
        method: 'GET', headers, reject: skip,
      });
      const response = fetched.response;
      if (!response.ok && response.status !== 206) {
        await response.body?.cancel?.().catch(() => {});
        failures.push(`${entry.name} (HTTP ${response.status})`);
        continue;
      }
      if (!response.body) {
        failures.push(`${entry.name} (empty response)`);
        continue;
      }
      const type = String(response.headers.get('content-type') || '').toLowerCase();
      if (type.includes('text/html') || type.includes('application/json')) {
        await response.body.cancel().catch(() => {});
        failures.push(`${entry.name} (not a direct video file: ${type.split(';')[0] || 'unknown type'})`);
        continue;
      }

      const reader = response.body.getReader();
      const first = await reader.read();
      const firstChunk = first.value ? Buffer.from(first.value) : Buffer.alloc(0);
      // Check more than 512 bytes for robustness (BOM, leading whitespace, etc.)
      // Strip UTF-8 BOM and any leading whitespace before inspecting.
      const headText = firstChunk.subarray(0, Math.min(2048, firstChunk.length)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
      // Detect HLS manifest: content-type includes mpegurl, or body starts with #EXTM3U (with BOM/whitespace handling)
      const isManifestByType = type.includes('mpegurl') || type.includes('x-mpegurl');
      const isManifestByContent = headText.startsWith('#EXTM3U');
      const isManifest = isManifestByType || isManifestByContent;

      if (isManifest) {
        // Read full manifest, then server-side transcode to MP4.
        let manifestText = firstChunk.toString('utf8');
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) manifestText += Buffer.from(value).toString('utf8');
        }
        // Double-check the full manifest starts with #EXTM3U (after trimStart)
        if (!manifestText.trimStart().startsWith('#EXTM3U')) {
          failures.push(`${entry.name} (unsupported manifest)`);
          continue;
        }
        const tmpOut = path.join(os.tmpdir(), `anivexa-zip-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`);
        try {
          const t = await withHlsTranscode({
            manifestText,
            manifestUrl: fetched.finalUrl.toString(),
            outputPath: tmpOut,
          });
          if (!t.ok) {
            failures.push(`${entry.name} (transcode failed: ${t.detail || 'unknown'})`);
            await fsPromises.rm(tmpOut, { force: true }).catch(() => {});
            continue;
          }
          const mp4Name = entry.name.replace(/\.[^.]+$/, '') + '.mp4';
          archive.append(createReadStream(tmpOut), { name: mp4Name, store: true });
          added += 1;
          // Clean up temp file after archive reads it - schedule delayed removal.
          setTimeout(() => fsPromises.rm(tmpOut, { force: true }).catch(() => {}), 10 * 60 * 1000);
        } catch (err) {
          failures.push(`${entry.name} (transcode failed: ${friendlyError(err, 'unknown')})`);
          await fsPromises.rm(tmpOut, { force: true }).catch(() => {});
        }
        continue;
      }

      if (headText.startsWith('<!DOCTYPE') || headText.startsWith('<html')) {
        await reader.cancel().catch(() => {});
        failures.push(`${entry.name} (HTML content, not a direct video file)`);
        continue;
      }

      // Never stream obviously-text content (e.g. text/plain non-manifest) as a video file.
      if (type.includes('text/plain') || type.startsWith('text/')) {
        await reader.cancel().catch(() => {});
        failures.push(`${entry.name} (text content, not a direct video file: ${type.split(';')[0] || 'text'})`);
        continue;
      }

      async function* bodyChunks() {
        if (firstChunk.length) yield firstChunk;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) yield Buffer.from(value);
        }
      }
      const stream = Readable.from(bodyChunks());
      const release = () => activeResponses.delete(response);
      stream.once('end', release);
      stream.once('error', release);
      activeResponses.add(response);
      archive.append(stream, { name: entry.name, store: true });
      added += 1;
    } catch (err) {
      failures.push(`${entry.name} (${friendlyError(err, 'unavailable')})`);
    }
  }

  if (failures.length) {
    archive.append(
      `Anivexa season ZIP\n\n${added} of ${added + failures.length} episodes were included.\n\n`
        + `Not included:\n${failures.map((line) => `- ${line}`).join('\n')}\n`,
      { name: 'download-report.txt' },
    );
  }

  try {
    await archive.finalize();
    completed = true;
  } catch {
    // The archive already reported the failure through its error event.
  }
}

function mimeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()]
    || 'application/octet-stream';
}

function sendFile(req, res, filePath, stat) {
  res.statusCode = 200;
  res.setHeader('Content-Type', mimeFor(filePath));
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'HEAD') return res.end();

  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) sendJson(res, 500, { error: 'Could not read static file' });
    else res.end();
  });
  return stream.pipe(res);
}

async function serveStatic(req, res, url) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'Malformed URL path');
  }
  if (decodedPath.includes('\0')) {
    throw new HttpError(400, 'Malformed URL path');
  }

  const requested = path.resolve(PUBLIC_DIR, `.${decodedPath}`);
  const relative = path.relative(PUBLIC_DIR, requested);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new HttpError(403, 'Path traversal rejected');
  }

  let target = requested;
  try {
    const stat = await fsPromises.stat(target);
    if (stat.isDirectory()) target = path.join(target, 'index.html');
  } catch {
    target = path.join(PUBLIC_DIR, 'index.html');
  }

  try {
    const stat = await fsPromises.stat(target);
    if (!stat.isFile()) throw new Error('Not a file');
    return sendFile(req, res, target, stat);
  } catch {
    return sendJson(res, 404, {
      error: 'Not found',
      detail: 'Anivexa Web shell is not available yet.',
    }, { head: req.method === 'HEAD' });
  }
}

const server = http.createServer(async (req, res) => {
  res.on('error', () => {});
  const started = Date.now();

  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendJson(res, 400, { error: 'Invalid request URL' });
  }

  try {
    if (req.method === 'OPTIONS') {
      setCors(res);
      res.statusCode = 204;
      return res.end();
    }

    const pathname = url.pathname;

    if (pathname === '/api/health') return handleHealth(req, res, started);
    if (pathname === '/api/anilist') return await handleAnilist(req, res, url, started);
    if (pathname === '/api/anivexa' || pathname.startsWith('/api/anivexa/')) {
      return await handleAnivexa(req, res, url, started);
    }
    if (pathname === '/api/media' || pathname.startsWith('/api/media/')) return await handleMedia(req, res, url, started);
    if (pathname === '/api/download') return await handleDownload(req, res, url, started);
    if (pathname === '/api/season-zip') return await handleSeasonZip(req, res, started);
    if (pathname.startsWith('/api/auth/')) {
      if (await handleAuth(req, res, url, { readBody, sendJson })) return;
    }
    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Unknown API endpoint' }, {
        head: req.method === 'HEAD',
      });
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return await serveStatic(req, res, url);
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }

    const status = err instanceof HttpError ? err.status : 500;
    if (!(err instanceof HttpError)) console.error('[proxy] request failed:', err);
    return sendJson(res, status, errorPayload(
      err instanceof HttpError ? err.message : 'Proxy request failed',
      err,
    ), {
      head: req.method === 'HEAD',
      headers: err instanceof HttpError ? retryHeaders(err.retry) : {},
    });
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  }
});

server.timeout = 0;
server.listen(PORT, HOST, () => {
  console.log(`Anivexa Web proxy → http://${HOST}:${PORT}`);
  console.log(`Anivexa API origin  → ${ANIVEXA_ORIGIN}`);
  console.log(`Static root        → ${PUBLIC_DIR}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
