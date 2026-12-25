import type { NextFunction, Request, Response } from "express";
import { config } from "./config";

interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Distinct budgets must not share Redis keys across limiter tiers. */
  namespace?: "read" | "write" | "auth" | "media";
}

interface Bucket {
  count: number;
  resetAt: number;
}

export type RateLimiter = (req: Request, res: Response, next: NextFunction) => Promise<void> | void;

export type RateLimitNamespace = "read" | "write" | "auth" | "media";

export interface SharedRateLimitStore {
  consume(input: {
    key: string;
    namespace: RateLimitNamespace;
    windowMs: number;
    max: number;
  }): Promise<{ count: number; resetAtEpochSec: number }>;
  check(): Promise<boolean>;
}

let sharedRateLimitStore: SharedRateLimitStore | null = null;

/** Inject a platform-native atomic counter backend without changing Node/Redis behavior. */
export function configureSharedRateLimitStore(store: SharedRateLimitStore | null): void {
  sharedRateLimitStore = store;
}

/** True when production has a configured fleet-wide counter implementation. */
export function hasConfiguredRateLimitStore(): boolean {
  return sharedRateLimitStore !== null || Boolean(config.redis.url);
}

let warnedMissingRateLimitStore = false;

/**
 * Production fails closed (503 on /api/*) when neither an injected shared
 * store nor REDIS_URL is available. Announce this operational dependency once
 * at startup without changing the fail-closed request behavior.
 */
export function warnIfRateLimitStoreMissing(): boolean {
  if (!config.isProduction || hasConfiguredRateLimitStore()) return false;
  if (warnedMissingRateLimitStore) return true;
  warnedMissingRateLimitStore = true;
  console.warn(
    "[rate-limit] REDIS_URL is not set and no shared rate-limit store was configured. " +
      "Production rate limiting is failing closed: /api/* requests will return 503 until REDIS_URL is provided " +
      "(health endpoints /api/healthz and /api/ready are exempt; /api/ready reports checks.redis=fail).",
  );
  return true;
}

export interface RedisLike {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  ttl(key: string): Promise<number>;
}

function isHealthCheckRequest(req: Request): boolean {
  const url = (req.originalUrl || req.url || req.path || "").split("?")[0];
  return url === "/api/healthz" || url === "/api/ready" || url === "/healthz" || url === "/ready";
}

function setHeaders(res: Response, limit: number, remaining: number, resetEpochSec: number) {
  res.setHeader("X-RateLimit-Limit", String(limit));
  res.setHeader("X-RateLimit-Remaining", String(remaining));
  res.setHeader("X-RateLimit-Reset", String(resetEpochSec));
}

function reject(res: Response) {
  res.status(429).json({ error: "Too many requests, please try again later." });
}

/** Production must not silently downgrade a fleet-wide limit to per-instance memory. */
export function createUnavailableLimiter(): RateLimiter {
  return (_req, res, next) => {
    if (_req && isHealthCheckRequest(_req)) {
      next();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Retry-After", "5");
    res.status(503).json({ error: "Rate limiting service temporarily unavailable" });
  };
}

const MAX_IN_MEMORY_BUCKETS = 50_000;

/**
 * Per-instance in-memory fixed-window counter. Development-only fallback.
 * Production uses a shared Redis budget and fails closed if Redis is absent
 * or unavailable, rather than silently weakening limits across instances.
 */
export function createInMemoryLimiter({
  windowMs,
  max,
  maxBuckets = MAX_IN_MEMORY_BUCKETS,
}: RateLimitOptions & { maxBuckets?: number }): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, windowMs);
  cleanup.unref?.();

  return function rateLimit(req, res, next) {
    if (isHealthCheckRequest(req)) {
      next();
      return;
    }
    const key = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && buckets.size >= maxBuckets) {
        // Bound memory under unique-IP floods: prune expired entries first,
        // then evict the oldest entry if the map is still at capacity.
        for (const [existingKey, existingBucket] of buckets) {
          if (existingBucket.resetAt <= now) buckets.delete(existingKey);
        }
        if (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) buckets.delete(oldestKey);
        }
      }
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    setHeaders(res, max, Math.max(0, max - bucket.count), Math.ceil(bucket.resetAt / 1000));
    if (bucket.count > max) {
      reject(res);
      return;
    }
    next();
  };
}

/** Legacy helper retained for compatibility and existing unit tests. */
export function createRedisLimiter(client: RedisLike, { windowMs, max }: RateLimitOptions): RateLimiter {
  const windowSec = Math.ceil(windowMs / 1000);
  return async function rateLimit(req, res, next) {
    if (isHealthCheckRequest(req)) {
      next();
      return;
    }
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `rl:${ip}`;
    try {
      const count = await client.incr(key);
      if (count === 1) await client.expire(key, windowSec);
      const ttl = await client.ttl(key);
      const resetEpochSec = Math.ceil(Date.now() / 1000) + Math.max(ttl, 0);
      setHeaders(res, max, Math.max(0, max - count), resetEpochSec);
      if (count > max) {
        reject(res);
        return;
      }
      next();
    } catch {
      throw new Error("Redis rate-limit lookup failed");
    }
  };
}

export function createAtomicRedisLimiter(
  client: { eval(script: string, numKeys: number, key: string, seconds: number): Promise<unknown> },
  { windowMs, max, namespace = "read" }: RateLimitOptions,
): RateLimiter {
  const windowSec = Math.ceil(windowMs / 1000);
  const script = `
    local count = redis.call('INCR', KEYS[1])
    local ttl = redis.call('TTL', KEYS[1])
    if ttl < 0 then
      redis.call('EXPIRE', KEYS[1], ARGV[1])
      ttl = redis.call('TTL', KEYS[1])
    end
    return {count, ttl}
  `;
  return async function rateLimit(req, res, next) {
    if (isHealthCheckRequest(req)) {
      next();
      return;
    }
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `rl:v2:${namespace}:${ip}`;
    try {
      const result = await client.eval(script, 1, key, windowSec);
      if (!Array.isArray(result) || result.length !== 2 ||
          !Number.isSafeInteger(result[0]) || result[0] < 1 ||
          !Number.isSafeInteger(result[1]) || result[1] < 0) {
        throw new Error("Invalid rate-limit response");
      }
      const [count, ttl] = result as [number, number];
      setHeaders(res, max, Math.max(0, max - count), Math.ceil(Date.now() / 1000) + ttl);
      if (count > max) {
        reject(res);
        return;
      }
      next();
    } catch {
      throw new Error("Redis rate-limit lookup failed");
    }
  };
}

type IoredisClient = import("ioredis").default;
let sharedRedisClient: IoredisClient | null = null;
let sharedRedisClientPromise: Promise<IoredisClient | null> | null = null;
let sharedRedisClientUrl: string | null = null;

/**
 * One shared Redis connection serves every limiter tier. It reconnects after
 * transient disconnects; initial connection attempts are bounded so requests
 * fail closed promptly while Redis is unavailable.
 */
async function getSharedRedisClient(redisUrl: string): Promise<IoredisClient | null> {
  if (sharedRedisClientUrl && sharedRedisClientUrl !== redisUrl) {
    sharedRedisClient?.disconnect();
    sharedRedisClient = null;
    sharedRedisClientPromise = null;
  }
  sharedRedisClientUrl = redisUrl;

  if (sharedRedisClient && sharedRedisClient.status !== "end") return sharedRedisClient;
  if (sharedRedisClientPromise) return sharedRedisClientPromise;

  const attempt = (async (): Promise<IoredisClient | null> => {
    let client: IoredisClient | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const mod = await import("ioredis");
      const Redis = mod.default;
      client = new Redis(redisUrl, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        lazyConnect: true,
        connectTimeout: 2_000,
        commandTimeout: 2_000,
        // Reconnect indefinitely with a capped delay after an established
        // connection drops. The initial connect is separately time-bounded.
        retryStrategy: (times) => Math.min(times * 250, 2_000),
      });
      sharedRedisClient = client;
      client.on("end", () => {
        if (sharedRedisClient === client) {
          sharedRedisClient = null;
          sharedRedisClientPromise = null;
        }
      });

      const connection = client.connect();
      connection.catch(() => {});
      await Promise.race([
        connection,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error("Redis initial connection timed out")), 2_500);
        }),
      ]);
      return client;
    } catch {
      if (client && sharedRedisClient === client) sharedRedisClient = null;
      if (client) client.disconnect();
      return null;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  })();

  sharedRedisClientPromise = attempt;
  const result = await attempt;
  if (!result && sharedRedisClientPromise === attempt) sharedRedisClientPromise = null;
  return result;
}

/** Used by readiness probes; liveness probes deliberately do not call this. */
export async function checkRateLimitStore(): Promise<boolean> {
  if (sharedRateLimitStore) {
    try {
      return await sharedRateLimitStore.check();
    } catch {
      return false;
    }
  }

  const redisUrl = config.redis.url;
  if (!redisUrl) return false;
  const client = await getSharedRedisClient(redisUrl);
  if (!client || client.status !== "ready") return false;
  try {
    await client.ping();
    return true;
  } catch {
    return false;
  }
}

/**
 * Production fails closed when shared Redis is absent or unavailable.
 * Development may use an in-memory fallback. Health endpoints bypass the
 * limiter so liveness/readiness can report dependency state accurately.
 */
export function createRateLimiter(opts: RateLimitOptions): RateLimiter {
  const fallback = config.isProduction ? createUnavailableLimiter() : createInMemoryLimiter(opts);
  const sharedStore = sharedRateLimitStore;

  if (sharedStore) {
    return async function rateLimit(req, res, next) {
      if (isHealthCheckRequest(req)) {
        next();
        return;
      }

      try {
        const result = await sharedStore.consume({
          key: req.ip || req.socket?.remoteAddress || "unknown",
          namespace: opts.namespace ?? "read",
          windowMs: opts.windowMs,
          max: opts.max,
        });
        if (
          !Number.isSafeInteger(result.count) ||
          result.count < 1 ||
          !Number.isSafeInteger(result.resetAtEpochSec) ||
          result.resetAtEpochSec < 1
        ) {
          throw new Error("Invalid shared rate-limit response");
        }

        setHeaders(
          res,
          opts.max,
          Math.max(0, opts.max - result.count),
          result.resetAtEpochSec,
        );
        if (result.count > opts.max) {
          reject(res);
          return;
        }
        next();
      } catch {
        // A production store failure must remain fail-closed (503).
        await fallback(req, res, next);
      }
    };
  }

  const redisUrl = config.redis.url;
  if (!redisUrl) return fallback;

  return async function rateLimit(req, res, next) {
    if (isHealthCheckRequest(req)) {
      next();
      return;
    }
    const client = await getSharedRedisClient(redisUrl);
    if (!client || client.status !== "ready") {
      await fallback(req, res, next);
      return;
    }
    const primary = createAtomicRedisLimiter(client, opts);
    try {
      await primary(req, res, next);
    } catch {
      await fallback(req, res, next);
    }
  };
}
