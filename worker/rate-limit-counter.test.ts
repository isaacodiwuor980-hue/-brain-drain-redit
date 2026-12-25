import { describe, expect, it } from "vitest";
import {
  CLEANUP_EVERY_REQUESTS,
  MAX_EXPIRED_COUNTERS_PER_CLEANUP,
  nextFixedWindowCounter,
  RateLimitCounter,
} from "./rate-limit-counter";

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

  it("runs bounded expired-row cleanup only once per request batch", async () => {
    const statements: Array<{ query: string; bindings: Array<string | number> }> = [];
    const sql = {
      exec: (query: string, ...bindings: Array<string | number>) => {
        statements.push({ query, bindings });
        return { toArray: () => [] };
      },
    };
    const storage = {
      sql,
      transactionSync: <T,>(callback: () => T): T => callback(),
    };
    const ctx = {
      storage,
      blockConcurrencyWhile: <T,>(callback: () => Promise<T> | T): Promise<T> => Promise.resolve(callback()),
    };
    const counter = new RateLimitCounter(ctx);
    const makeRequest = (index: number) => new Request("https://counter.test/consume", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: index.toString(16).padStart(64, "0"), windowMs: 60_000, max: 10 }),
    });

    for (let index = 0; index < CLEANUP_EVERY_REQUESTS - 1; index += 1) {
      expect((await counter.fetch(makeRequest(index))).status).toBe(200);
    }
    expect(statements.some(({ query }) => query.includes("DELETE FROM rate_limit_counters"))).toBe(false);

    expect((await counter.fetch(makeRequest(CLEANUP_EVERY_REQUESTS))).status).toBe(200);
    const cleanups = statements.filter(({ query }) => query.includes("DELETE FROM rate_limit_counters"));
    expect(cleanups).toHaveLength(1);
    expect(cleanups[0].query).toContain("ORDER BY reset_at_ms ASC");
    expect(cleanups[0].query).toContain("LIMIT ?");
    expect(cleanups[0].bindings[1]).toBe(MAX_EXPIRED_COUNTERS_PER_CLEANUP);
  });
});
