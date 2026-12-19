import { describe, expect, it } from "vitest";
import { nextFixedWindowCounter } from "./rate-limit-counter";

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

  it("resets cleanly if stored counter state is corrupted or non-finite", () => {
    expect(
      nextFixedWindowCounter({ count: 0, resetAtMs: 70_000 }, 20_000, 60_000),
    ).toEqual({ count: 1, resetAtMs: 80_000 });
    expect(
      nextFixedWindowCounter({ count: Number.NaN, resetAtMs: 70_000 }, 20_000, 60_000),
    ).toEqual({ count: 1, resetAtMs: 80_000 });
    expect(
      nextFixedWindowCounter({ count: 5, resetAtMs: Number.NaN }, 20_000, 60_000),
    ).toEqual({ count: 1, resetAtMs: 80_000 });
  });
});
