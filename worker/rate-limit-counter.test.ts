import { describe, expect, it } from "vitest";
import { nextFixedWindowCounter, shouldRunCounterCleanup } from "./rate-limit-counter";

describe("Cloudflare Durable Object fixed-window counter", () => {
  it("runs bounded cleanup once every 64 consumes", () => {
    expect(shouldRunCounterCleanup(1)).toBe(false);
    expect(shouldRunCounterCleanup(63)).toBe(false);
    expect(shouldRunCounterCleanup(64)).toBe(true);
    expect(shouldRunCounterCleanup(128)).toBe(true);
    expect(shouldRunCounterCleanup(0)).toBe(false);
  });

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
