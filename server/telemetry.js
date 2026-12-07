const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 20_000;

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return Math.round(sorted[middle]);
  return Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function rate(success, total) {
  if (!total) return 0;
  return Math.round((success / total) * 1000) / 10;
}

function emptyBucket() {
  return {
    requests: 0,
    success: 0,
    failure: 0,
    successRate: 0,
    medianLatencyMs: 0,
    medianSuccessLatencyMs: 0,
    lastStatus: null,
    lastSeenAt: null,
    statuses: {},
    latencies: [],
    successLatencies: [],
  };
}

function accumulate(bucket, entry) {
  bucket.requests += 1;
  bucket.latencies.push(entry.latencyMs);
  if (entry.ok) {
    bucket.success += 1;
    bucket.successLatencies.push(entry.latencyMs);
  } else {
    bucket.failure += 1;
  }

  const status = String(entry.status ?? 0);
  bucket.statuses[status] = (bucket.statuses[status] ?? 0) + 1;
  bucket.lastStatus = entry.status;
  if (!bucket.lastSeenAt || entry.timestamp > bucket.lastSeenAt) {
    bucket.lastSeenAt = entry.timestamp;
  }
}

function finalize(bucket) {
  const { latencies, successLatencies, ...rest } = bucket;
  return {
    ...rest,
    successRate: rate(bucket.success, bucket.requests),
    medianLatencyMs: median(latencies),
    p50Ms: median(latencies),
    medianSuccessLatencyMs: median(successLatencies),
  };
}

/** Rolling 24-hour in-memory telemetry derived from proxy traffic only. */
export class Telemetry {
  constructor({ windowMs = DAY_MS, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    this.windowMs = Math.max(60_000, Number(windowMs) || DAY_MS);
    this.maxEntries = Math.max(100, Number(maxEntries) || DEFAULT_MAX_ENTRIES);
    this.entries = [];
  }

  record({ endpoint = 'unknown', provider = 'unknown', status = 0, latencyMs = 0, ok } = {}) {
    this.prune();

    const timestamp = Date.now();
    const numericLatency = Number.isFinite(latencyMs) ? Math.max(0, latencyMs) : 0;
    const numericStatus = Number.isFinite(status) ? status : 0;
    const succeeded = typeof ok === 'boolean'
      ? ok
      : numericStatus >= 200 && numericStatus < 400;

    this.entries.push({
      endpoint: String(endpoint || 'unknown'),
      provider: String(provider || 'unknown'),
      status: numericStatus,
      latencyMs: numericLatency,
      ok: succeeded,
      timestamp,
    });

    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  prune() {
    const cutoff = Date.now() - this.windowMs;
    const firstFresh = this.entries.findIndex((entry) => entry.timestamp >= cutoff);
    if (firstFresh > 0) this.entries.splice(0, firstFresh);
    else if (firstFresh === -1) this.entries.length = 0;
  }

  summary() {
    this.prune();

    const total = emptyBucket();
    const endpoints = new Map();
    const providers = new Map();

    for (const entry of this.entries) {
      accumulate(total, entry);

      if (!endpoints.has(entry.endpoint)) endpoints.set(entry.endpoint, emptyBucket());
      accumulate(endpoints.get(entry.endpoint), entry);

      if (!providers.has(entry.provider)) providers.set(entry.provider, emptyBucket());
      accumulate(providers.get(entry.provider), entry);
    }

    const uptime = process.uptime();
    const asObject = (map) => Object.fromEntries(
      [...map.entries()].map(([name, bucket]) => [name, finalize(bucket)]),
    );

    return {
      ok: true,
      uptime: Math.round(uptime * 100) / 100,
      uptimeMs: Math.round(uptime * 1000),
      windowMs: this.windowMs,
      generatedAt: new Date().toISOString(),
      total: finalize(total),
      endpoints: asObject(endpoints),
      providers: asObject(providers),
    };
  }

  reset() {
    this.entries.length = 0;
  }
}

export const telemetry = new Telemetry();
export default telemetry;
