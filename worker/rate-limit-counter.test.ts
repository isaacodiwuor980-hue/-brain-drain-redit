import { describe, expect, it, vi } from "vitest";
import {
  EXPIRED_CLEANUP_INTERVAL_MS,
  MAX_EXPIRED_CLEANUP_BATCH,
  RateLimitCounter,
  nextFixedWindowCounter,
} from "./rate-limit-counter";

interface StoredCounterRow {
  counter_key: string;
  count: number;
  reset_at_ms: number;
}

function createFakeDurableObjectState(initialRows: StoredCounterRow[] = []) {
  const rows = new Map<string, StoredCounterRow>(
    initialRows.map((row) => [row.counter_key, { ...row }]),
  );
  const queries: Array<{ query: string; bindings: Array<string | number> }> = [];

  const storage = {
    sql: {
      exec<T = unknown>(query: string, ...bindings: Array<string | number>) {
        queries.push({ query, bindings });
        const normalized = query.replace(/\s+/g, " ").trim();

        if (
          normalized.startsWith("CREATE TABLE IF NOT EXISTS rate_limit_counters") ||
          normalized.startsWith("CREATE INDEX IF NOT EXISTS rate_limit_counters_expiry")
        ) {
          return { toArray: () => [] as T[] };
        }

        if (normalized.startsWith("DELETE FROM rate_limit_counters WHERE counter_key IN")) {
          const [nowMs, limit] = bindings as [number, number];
          const expired = [...rows.values()]
            .filter((row) => row.reset_at_ms <= nowMs)
            .sort((a, b) => a.reset_at_ms - b.reset_at_ms)
            .slice(0, limit);
          for (const row of expired) {
            rows.delete(row.counter_key);
          }
          return { toArray: () => [] as T[] };
        }

        if (normalized.startsWith("SELECT count, reset_at_ms FROM rate_limit_counters")) {
          const [key] = bindings as [string];
          const found = rows.get(key);
          return {
            toArray: () =>
              (found ? [{ count: found.count, reset_at_ms: found.reset_at_ms }] : []) as T[],
          };
        }

        if (normalized.startsWith("INSERT INTO rate_limit_counters")) {
          const [counter_key, count, reset_at_ms] = bindings as [string, number, number];
          rows.set(counter_key, { counter_key, count, reset_at_ms });
          return { toArray: () => [] as T[] };
        }

        throw new Error(`Unexpected SQL query in RateLimitCounter test: ${normalized}`);
      },
    },
    transactionSync<T>(callback: () => T): T {
      return callback();
    },
  };

  const state = {
    storage,
    blockConcurrencyWhile<T>(callback: () => Promise<T> | T): Promise<T> {
      return Promise.resolve(callback());
    },
  };

  return { state, rows, queries };
}

function hexKey(seed: number): string {
  return seed.toString(16).padStart(64, "0");
}

describe("Cloudflare Durable Object fixed-window counter", () => {
  it("starts a new window at the first request", () => {
    expect(nextFixedWindowCounter(null, 10_000, 60_000)).toEqual({
      count: 1,
      resetAtMs: 70_000,
    });
  });

  it("increments within the active window without extending its expiry", () => {
    expect(
      nextFixedWindowCounter({ count: 4, resetAtMs: 70_000 }, 25_000, 60_000),
    ).toEqual({ count: 5, resetAtMs: 70_000 });
  });

  it("starts a fresh window once the previous window expires", () => {
    expect(
      nextFixedWindowCounter({ count: 99, resetAtMs: 20_000 }, 20_000, 60_000),
    ).toEqual({ count: 1, resetAtMs: 80_000 });
  });
});

describe("RateLimitCounter Durable Object fetch handler", () => {
  it("responds to health probes and rejects unknown routes or malformed inputs", async () => {
    const { state } = createFakeDurableObjectState();
    const counter = new RateLimitCounter(state);

    const health = await counter.fetch(new Request("https://rate-limit.internal/healthz"));
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: "ok" });

    const notFound = await counter.fetch(new Request("https://rate-limit.internal/other"));
    expect(notFound.status).toBe(404);

    const badKey = await counter.fetch(
      new Request("https://rate-limit.internal/consume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "raw-ip", windowMs: 60_000, max: 10 }),
      }),
    );
    expect(badKey.status).toBe(400);
  });

  it("bounds expired-row cleanup per consume while preserving active windows and resetting expired active keys", async () => {
    const now = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);

    try {
      const initialRows: StoredCounterRow[] = [];
      for (let i = 1; i <= 60; i += 1) {
        initialRows.push({
          counter_key: hexKey(i),
          count: 5,
          reset_at_ms: now - 10_000 + i,
        });
      }
      // Active unexpired key that must not be deleted.
      const unexpiredKey = hexKey(999);
      initialRows.push({
        counter_key: unexpiredKey,
        count: 3,
        reset_at_ms: now + 30_000,
      });
      // Expired active key newer than the oldest 25 rows; must still reset cleanly to count=1.
      const expiredActiveKey = hexKey(60);

      const { state, rows, queries } = createFakeDurableObjectState(initialRows);
      const counter = new RateLimitCounter(state);

      const response = await counter.fetch(
        new Request("https://rate-limit.internal/consume", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: expiredActiveKey, windowMs: 60_000, max: 20 }),
        }),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        count: 1,
        resetAtEpochSec: Math.ceil((now + 60_000) / 1_000),
      });

      const deleteQuery = queries.find((q) =>
        q.query.includes("DELETE FROM rate_limit_counters"),
      );
      expect(deleteQuery).toBeDefined();
      expect(deleteQuery?.query).toContain("LIMIT ?");
      expect(deleteQuery?.bindings).toEqual([now, MAX_EXPIRED_CLEANUP_BATCH]);

      // 60 expired - 25 deleted oldest + 1 unexpired + 0 net new (expiredActiveKey was upserted) = 36 rows.
      expect(rows.size).toBe(61 - MAX_EXPIRED_CLEANUP_BATCH);
      for (let oldest = 1; oldest <= MAX_EXPIRED_CLEANUP_BATCH; oldest += 1) {
        expect(rows.has(hexKey(oldest))).toBe(false);
      }
      expect(rows.get(unexpiredKey)).toEqual({
        counter_key: unexpiredKey,
        count: 3,
        reset_at_ms: now + 30_000,
      });
      expect(rows.get(expiredActiveKey)).toEqual({
        counter_key: expiredActiveKey,
        count: 1,
        reset_at_ms: now + 60_000,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("throttles repeated expired-row DELETE sweeps within the cooldown interval and resumes afterwards", async () => {
    let fakeNow = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);

    try {
      const initialRows: StoredCounterRow[] = [];
      for (let i = 1; i <= 40; i += 1) {
        initialRows.push({
          counter_key: hexKey(i),
          count: 1,
          reset_at_ms: fakeNow - 5_000 + i,
        });
      }

      const { state, rows, queries } = createFakeDurableObjectState(initialRows);
      const counter = new RateLimitCounter(state);

      const postConsume = (keySeed: number) =>
        counter.fetch(
          new Request("https://rate-limit.internal/consume", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: hexKey(keySeed), windowMs: 60_000, max: 50 }),
          }),
        );

      const countDeletes = () =>
        queries.filter((q) => q.query.includes("DELETE FROM rate_limit_counters")).length;

      // First request triggers bounded batch cleanup (25 of 40 deleted).
      expect((await postConsume(500)).status).toBe(200);
      expect(countDeletes()).toBe(1);
      expect(rows.size).toBe(40 - MAX_EXPIRED_CLEANUP_BATCH + 1);

      // Subsequent burst requests inside EXPIRED_CLEANUP_INTERVAL_MS skip DELETE sweeps.
      fakeNow += EXPIRED_CLEANUP_INTERVAL_MS - 1;
      expect((await postConsume(501)).status).toBe(200);
      expect((await postConsume(502)).status).toBe(200);
      expect(countDeletes()).toBe(1);

      // Once the cooldown elapses, the remaining 15 expired rows are swept cleanly.
      fakeNow += 1;
      expect((await postConsume(503)).status).toBe(200);
      expect(countDeletes()).toBe(2);
      // Only the 4 freshly inserted active keys (500..503) remain.
      expect(rows.size).toBe(4);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
