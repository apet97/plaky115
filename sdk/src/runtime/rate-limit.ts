export type RateLimitSnapshot = {
  limit?: number | undefined;
  remaining?: number | undefined;
  resetAt?: number | undefined;
};

export type RateLimitOptions = {
  windowMs?: number | undefined;
  maxPerWindow?: number | undefined;
};

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_RATE_LIMIT_MAX = 200;

export class RateLimitSink {
  last: RateLimitSnapshot = {};
  readonly windowMs: number;
  readonly maxPerWindow: number;
  private snapshotExpiresAt = 0;
  private timestamps: number[] = [];

  constructor(opts: RateLimitOptions = {}) {
    this.windowMs = opts.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
    this.maxPerWindow = opts.maxPerWindow ?? DEFAULT_RATE_LIMIT_MAX;
  }

  observe(headers: Headers, now = Date.now()): void {
    const limit = parseNum(headers.get("x-ratelimit-limit"));
    const remaining = parseNum(headers.get("x-ratelimit-remaining"));
    const reset = parseNum(headers.get("x-ratelimit-reset"));
    const snap: RateLimitSnapshot = {};
    if (limit !== undefined) snap.limit = limit;
    if (remaining !== undefined) snap.remaining = remaining;
    if (reset !== undefined) {
      snap.resetAt = reset >= 1_000_000_000_000 ? reset : reset >= 1_000_000_000 ? reset * 1000 : now + reset * 1000;
    }
    this.snapshotExpiresAt = snap.resetAt ?? now + this.windowMs;
    this.last = snap;
    this.record(now);
  }

  record(now: number = Date.now()): void {
    this.timestamps.push(now);
    this.prune(now);
  }

  estimatedRemaining(now: number = Date.now()): number {
    this.prune(now);
    if (now < this.snapshotExpiresAt && typeof this.last.remaining === "number") return this.last.remaining;
    return Math.max(0, this.maxPerWindow - this.timestamps.length);
  }

  wouldThrottle(now: number = Date.now()): boolean {
    return this.estimatedRemaining(now) <= 0;
  }

  msUntilNextSlot(now: number = Date.now()): number {
    if (this.estimatedRemaining(now) > 0) return 0;
    const serverWait = this.last.remaining === undefined ? 0 : this.snapshotExpiresAt - now;
    const nextExpiry = this.timestamps[this.timestamps.length - this.maxPerWindow];
    const localWait = nextExpiry === undefined ? 0 : nextExpiry + this.windowMs - now;
    return Math.max(0, serverWait, localWait);
  }

  reset(): void {
    this.timestamps = [];
    this.snapshotExpiresAt = 0;
    this.last = {};
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    let drop = 0;
    while (drop < this.timestamps.length && (this.timestamps[drop] ?? 0) <= cutoff) drop++;
    if (drop > 0) this.timestamps.splice(0, drop);
  }
}

function parseNum(v: string | null): number | undefined {
  if (v == null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
