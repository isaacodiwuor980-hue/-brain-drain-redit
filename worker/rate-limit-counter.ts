interface SqlCursor<T> {
  toArray(): T[];
}

interface DurableSqlStorage {
  exec<T = unknown>(query: string, ...bindings: Array<string | number>): SqlCursor<T>;
}

interface DurableObjectStorage {
  sql: DurableSqlStorage;
  transactionSync<T>(callback: () => T): T;
}

interface DurableObjectState {
  storage: DurableObjectStorage;
  blockConcurrencyWhile<T>(callback: () => Promise<T> | T): Promise<T>;
}

interface CounterRow {
  count: number;
  reset_at_ms: number;
}

interface FixedWindowCounterState {
  count: number;
  resetAtMs: number;
}

/** Bound opportunistic cleanup so one consume can never delete an unbounded expired-row set. */
export function shouldRunCounterCleanup(tick: number): boolean {
  return Number.isSafeInteger(tick) && tick > 0 && tick % 64 === 0;
}

/** Pure fixed-window transition, shared by the Durable Object and unit tests. */
export function nextFixedWindowCounter(
  current: FixedWindowCounterState | null,
  nowMs: number,
  windowMs: number,
): FixedWindowCounterState {
  if (!current || current.resetAtMs <= nowMs) {
    return { count: 1, resetAtMs: nowMs + windowMs };
  }

  return { count: current.count + 1, resetAtMs: current.resetAtMs };
}

/**
 * Sharded Cloudflare Durable Object for strict, shared rate-limit counters.
 * Only a keyed HMAC-SHA-256 digest of the client IP + limiter namespace is persisted.
 * This is operational security state, not MindSpool application data.
 */
export class RateLimitCounter {
  private readonly ready: Promise<void>;
  // Hibernation may reset this counter; that only delays cleanup, never affects
  // rate-limit correctness. Each cleanup invocation deletes at most 25 rows.
  private cleanupTick = 0;

  constructor(private readonly ctx: DurableObjectState) {
    this.ready = ctx.blockConcurrencyWhile(() => {
      ctx.storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS rate_limit_counters (
          counter_key TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          reset_at_ms INTEGER NOT NULL
        )`,
      );
      ctx.storage.sql.exec(
        "CREATE INDEX IF NOT EXISTS rate_limit_counters_expiry ON rate_limit_counters(reset_at_ms)",
      );
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/healthz") {
      await this.ready;
      return Response.json({ status: "ok" });
    }

    if (request.method !== "POST" || url.pathname !== "/consume") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    await this.ready;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "Invalid rate-limit request" }, { status: 400 });
    }

    if (!payload || typeof payload !== "object") {
      return Response.json({ error: "Invalid rate-limit request" }, { status: 400 });
    }

    const input = payload as { key?: unknown; windowMs?: unknown; max?: unknown };
    const key = typeof input.key === "string" ? input.key : "";
    const windowMs = Number(input.windowMs);
    const max = Number(input.max);

    if (
      !/^[a-f0-9]{64}$/.test(key) ||
      !Number.isSafeInteger(windowMs) ||
      windowMs < 1_000 ||
      windowMs > 86_400_000 ||
      !Number.isSafeInteger(max) ||
      max < 1 ||
      max > 1_000_000
    ) {
      return Response.json({ error: "Invalid rate-limit request" }, { status: 400 });
    }

    const nowMs = Date.now();
    const next = this.ctx.storage.transactionSync(() => {
      this.cleanupTick += 1;
      if (shouldRunCounterCleanup(this.cleanupTick)) {
        this.ctx.storage.sql.exec(
          `DELETE FROM rate_limit_counters
           WHERE rowid IN (
             SELECT rowid FROM rate_limit_counters
             WHERE reset_at_ms <= ?
             ORDER BY reset_at_ms
             LIMIT 25
           )`,
          nowMs,
        );
      }

      const existing = this.ctx.storage.sql
        .exec<CounterRow>(
          "SELECT count, reset_at_ms FROM rate_limit_counters WHERE counter_key = ?",
          key,
        )
        .toArray()[0];

      const state = nextFixedWindowCounter(
        existing
          ? { count: Number(existing.count), resetAtMs: Number(existing.reset_at_ms) }
          : null,
        nowMs,
        windowMs,
      );

      this.ctx.storage.sql.exec(
        `INSERT INTO rate_limit_counters (counter_key, count, reset_at_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(counter_key) DO UPDATE SET
           count = excluded.count,
           reset_at_ms = excluded.reset_at_ms`,
        key,
        state.count,
        state.resetAtMs,
      );

      return state;
    });

    return Response.json({
      count: next.count,
      resetAtEpochSec: Math.ceil(next.resetAtMs / 1_000),
    });
  }
}
