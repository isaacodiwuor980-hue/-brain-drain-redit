import { describe, expect, it } from "vitest";
import { MAX_EXPIRED_COUNTERS_PER_REQUEST, nextFixedWindowCounter, RateLimitCounter } from "./rate-limit-counter";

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

  it("bounds expired-row cleanup to a fixed batch per request", async () => {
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
    const response = await counter.fetch(new Request("https://counter.test/consume", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "a".repeat(64), windowMs: 60_000, max: 10 }),
    }));

    expect(response.status).toBe(200);
    const cleanup = statements.find(({ query }) => query.includes("DELETE FROM rate_limit_counters"));
    expect(cleanup?.query).toContain("ORDER BY reset_at_ms ASC");
    expect(cleanup?.query).toContain("LIMIT ?");
    expect(cleanup?.bindings[1]).toBe(MAX_EXPIRED_COUNTERS_PER_REQUEST);
  });
});
