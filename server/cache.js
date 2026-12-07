import { createHash } from 'node:crypto';

const DEFAULT_MAX_ENTRIES = 128;
const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;
const DEFAULT_STALE_MULTIPLIER = 6;

export function hashKey(key) {
  return createHash('sha256').update(String(key)).digest('hex');
}

export function cacheHeaders(state, fetchedAt = Date.now()) {
  const timestamp = Number.isFinite(fetchedAt) ? fetchedAt : Date.now();
  return {
    'X-Proxy-Cache': state,
    'X-Proxy-Fetched-At': new Date(timestamp).toISOString(),
  };
}

function estimateSize(value, explicitSize) {
  if (Number.isFinite(explicitSize)) return Math.max(0, Math.floor(explicitSize));
  if (Buffer.isBuffer(value)) return value.length;
  if (typeof value === 'string') return Buffer.byteLength(value);
  try {
    return Buffer.byteLength(JSON.stringify(value));
  } catch {
    return 1024;
  }
}

function normalizeLoaderResult(result, options) {
  if (
    result &&
    typeof result === 'object' &&
    Object.prototype.hasOwnProperty.call(result, 'value')
  ) {
    return {
      value: result.value,
      ttlMs: result.ttlMs ?? options.ttlMs,
      staleTtlMs: result.staleTtlMs ?? options.staleTtlMs,
      size: result.size,
    };
  }
  return {
    value: result,
    ttlMs: options.ttlMs,
    staleTtlMs: options.staleTtlMs,
  };
}

/**
 * Small LRU-ish TTL cache. Keys are hashed with SHA-256 so arbitrary bodies
 * and URLs can be used without leaking them into memory keys.
 *
 * Entries remain readable as "stale" after their fresh TTL expires, which
 * lets the proxy serve a cached copy while a background refresh runs.
 */
export class TTLCache {
  constructor({
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxBytes = DEFAULT_MAX_BYTES,
    staleMultiplier = DEFAULT_STALE_MULTIPLIER,
  } = {}) {
    this.maxEntries = Math.max(1, Number(maxEntries) || DEFAULT_MAX_ENTRIES);
    this.maxBytes = Math.max(1024, Number(maxBytes) || DEFAULT_MAX_BYTES);
    this.staleMultiplier = Math.max(1, Number(staleMultiplier) || DEFAULT_STALE_MULTIPLIER);
    this.entries = new Map();
    this.inflight = new Map();
    this.totalBytes = 0;
  }

  hash(key) {
    return hashKey(key);
  }

  set(key, value, ttlMs = 5 * 60 * 1000, options = {}) {
    this.prune();

    const hashed = hashKey(key);
    const createdAt = Date.now();
    const ttl = Math.max(0, Number(ttlMs) || 0);
    const staleTtl = Math.max(
      ttl,
      Number(options.staleTtlMs ?? ttl * this.staleMultiplier) || ttl,
    );
    const sizeBytes = estimateSize(value, options.size);

    const previous = this.entries.get(hashed);
    if (previous) this.#removeHash(hashed);

    this.entries.set(hashed, {
      hash: hashed,
      key: String(key),
      value,
      createdAt,
      ttlMs: ttl,
      staleUntil: createdAt + staleTtl,
      sizeBytes,
      lastAccess: createdAt,
    });
    this.totalBytes += sizeBytes;
    this.#evict();
    return hashed;
  }

  getEntry(key, { stale = false } = {}) {
    const hashed = hashKey(key);
    const entry = this.entries.get(hashed);
    if (!entry) return null;

    const now = Date.now();
    const freshUntil = entry.createdAt + entry.ttlMs;

    if (now < freshUntil) {
      entry.lastAccess = now;
      return this.#view(entry, 'hit', now, freshUntil);
    }
    if (stale && now < entry.staleUntil) {
      entry.lastAccess = now;
      return this.#view(entry, 'stale', now, freshUntil);
    }

    this.#removeHash(hashed);
    return null;
  }

  get(key, options) {
    return this.getEntry(key, options)?.value;
  }

  has(key, { stale = false } = {}) {
    const hashed = hashKey(key);
    const entry = this.entries.get(hashed);
    if (!entry) return false;

    const now = Date.now();
    if (now < entry.createdAt + entry.ttlMs) return true;
    if (stale && now < entry.staleUntil) return true;

    this.#removeHash(hashed);
    return false;
  }

  delete(key) {
    const hashed = hashKey(key);
    const existed = this.entries.has(hashed);
    this.#removeHash(hashed);
    return existed;
  }

  clear() {
    this.entries.clear();
    this.inflight.clear();
    this.totalBytes = 0;
  }

  prune() {
    const now = Date.now();
    for (const [hashed, entry] of this.entries) {
      if (now >= entry.staleUntil) this.#removeHash(hashed);
    }
  }

  stats() {
    this.prune();
    return {
      entries: this.entries.size,
      bytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  /** Deduplicated loader used by both cold misses and stale refreshes. */
  load(key, loader, options = {}) {
    const hashed = hashKey(key);
    const existing = this.inflight.get(hashed);
    if (existing) return existing;

    const promise = (async () => {
      const result = normalizeLoaderResult(await loader(), options);
      this.set(key, result.value, result.ttlMs, {
        staleTtlMs: result.staleTtlMs,
        size: result.size,
      });
      return result.value;
    })();

    this.inflight.set(hashed, promise);
    const clearInflight = () => {
      if (this.inflight.get(hashed) === promise) this.inflight.delete(hashed);
    };
    promise.then(clearInflight, clearInflight);
    return promise;
  }

  /**
   * Stale-while-revalidate helper. A fresh entry is returned immediately; a
   * stale entry is returned with a `revalidation` promise the caller may safely
   * ignore; a cold miss awaits the loader.
   */
  async staleWhileRevalidate(key, loader, options = {}) {
    const entry = this.getEntry(key, { stale: true });

    if (entry?.state === 'hit') {
      return {
        entry,
        value: entry.value,
        revalidating: false,
        fromCache: true,
        revalidation: null,
      };
    }
    if (entry?.state === 'stale') {
      const revalidation = this.load(key, loader, options).catch(() => null);
      return {
        entry,
        value: entry.value,
        revalidating: true,
        fromCache: true,
        revalidation,
      };
    }

    const value = await this.load(key, loader, options);
    return {
      entry: this.getEntry(key, { stale: true }),
      value,
      revalidating: false,
      fromCache: false,
      revalidation: null,
    };
  }

  #view(entry, state, now, freshUntil) {
    return {
      key: entry.key,
      hash: entry.hash,
      value: entry.value,
      state,
      fetchedAt: entry.createdAt,
      ageMs: Math.max(0, now - entry.createdAt),
      remainingMs: Math.max(0, freshUntil - now),
      staleUntil: entry.staleUntil,
      sizeBytes: entry.sizeBytes,
    };
  }

  #removeHash(hashed) {
    const entry = this.entries.get(hashed);
    if (!entry) return;
    this.totalBytes = Math.max(0, this.totalBytes - entry.sizeBytes);
    this.entries.delete(hashed);
  }

  #evict() {
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      let oldestHash = null;
      let oldestAccess = Infinity;
      for (const [hashed, entry] of this.entries) {
        if (entry.lastAccess < oldestAccess) {
          oldestAccess = entry.lastAccess;
          oldestHash = hashed;
        }
      }
      if (!oldestHash) break;
      this.#removeHash(oldestHash);
    }
  }
}

export default TTLCache;
