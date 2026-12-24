import crypto from "node:crypto";

export class RateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  public check(key: string): { allowed: boolean; remaining: number; resetMs: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (hits.length >= this.maxRequests) {
      const oldest = hits[0] ?? now;
      this.buckets.set(key, hits);
      return {
        allowed: false,
        remaining: 0,
        resetMs: Math.max(0, oldest + this.windowMs - now)
      };
    }

    hits.push(now);
    this.buckets.set(key, hits);
    return {
      allowed: true,
      remaining: this.maxRequests - hits.length,
      resetMs: this.windowMs
    };
  }
}

export type CircuitState = "closed" | "open" | "half_open";

interface BreakerRecord {
  failures: number;
  openedAt?: number;
}

export class CircuitBreaker {
  private readonly records = new Map<string, BreakerRecord>();

  constructor(
    private readonly failureThreshold = 3,
    private readonly cooldownMs = 30_000
  ) {}

  public getState(key: string): CircuitState {
    const rec = this.records.get(key);
    if (!rec || rec.openedAt === undefined) return "closed";
    if (Date.now() - rec.openedAt >= this.cooldownMs) return "half_open";
    return "open";
  }

  public canAttempt(key: string): boolean {
    return this.getState(key) !== "open";
  }

  public recordSuccess(key: string): void {
    this.records.delete(key);
  }

  public recordFailure(key: string): void {
    const rec = this.records.get(key) ?? { failures: 0 };
    rec.failures += 1;
    if (rec.failures >= this.failureThreshold) {
      rec.openedAt = Date.now();
    }
    this.records.set(key, rec);
  }

  public snapshot(): Record<string, CircuitState> {
    const out: Record<string, CircuitState> = {};
    for (const key of this.records.keys()) {
      out[key] = this.getState(key);
    }
    return out;
  }
}

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: { maxRetries: number; baseDelayMs?: number } = { maxRetries: 2 }
): Promise<T> {
  const baseDelayMs = options.baseDelayMs ?? 150;
  let lastError: unknown;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isNonRetryable = /\((?:400|401|403|404)\)/.test(msg);
      if (isNonRetryable || attempt === options.maxRetries) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 100);
      const delay = baseDelayMs * 2 ** attempt + jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class LruCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number
  ) {}

  public static hashKey(parts: unknown): string {
    return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  }

  public get(key: string): T | undefined {
    if (this.maxEntries <= 0) return undefined;
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: T): void {
    if (this.maxEntries <= 0) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs
    });
  }

  public get size(): number {
    return this.store.size;
  }
}
