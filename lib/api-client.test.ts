import { afterEach, describe, expect, it, vi } from "vitest";
import { api, computeBackoffMs, isRetryableStatus, parseRetryAfterMs } from "./api-client";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("computeBackoffMs", () => {
  it("never exceeds the cap", () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      expect(computeBackoffMs(attempt, 8_000)).toBeLessThanOrEqual(8_000);
    }
  });

  it("applies jitter (is not deterministic)", () => {
    const values = new Set(Array.from({ length: 40 }, () => computeBackoffMs(3, 8_000)));
    expect(values.size).toBeGreaterThan(1);
  });

  it("stays inside [0, exponential window] per attempt", () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const cap = Math.min(8_000, 250 * 2 ** attempt);
      for (let i = 0; i < 25; i++) {
        const value = computeBackoffMs(attempt, 8_000);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(cap);
      }
    }
  });

  it("grows the window with the attempt count (until the cap)", () => {
    // Average of many samples approximates exponential/2.
    const sample = (attempt: number) => {
      let sum = 0;
      for (let i = 0; i < 200; i++) sum += computeBackoffMs(attempt, 8_000);
      return sum / 200;
    };
    expect(sample(2)).toBeGreaterThan(sample(0));
    expect(sample(4)).toBeGreaterThan(sample(2));
  });

  it("returns an integer", () => {
    expect(Number.isInteger(computeBackoffMs(2))).toBe(true);
  });
});

describe("isRetryableStatus", () => {
  it("retries transient conditions only", () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(408)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(502)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
  });

  it("never retries deterministic client errors", () => {
    expect(isRetryableStatus(400)).toBe(false);
    expect(isRetryableStatus(401)).toBe(false);
    expect(isRetryableStatus(403)).toBe(false);
    expect(isRetryableStatus(404)).toBe(false);
    expect(isRetryableStatus(422)).toBe(false);
  });
});

describe("api client resilience", () => {
  it("works in non-DOM runtimes without global window", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.get("/healthz")).resolves.toEqual({ ok: true });
  });

  it("caps Retry-After delays and unwinds promptly on timeout/abort during backoff", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("busy", { status: 503, headers: { "Retry-After": "86400" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const startedAt = Date.now();
    await expect(api.get("/busy", { retries: 1, timeoutMs: 40 })).rejects.toMatchObject({ status: 0 });
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts immediately during retry backoff when caller signal aborts", async () => {
    const external = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("busy", { status: 503, headers: { "Retry-After": "10" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const startedAt = Date.now();
    setTimeout(() => external.abort(), 20);
    await expect(
      api.get("/busy-abort", { retries: 2, timeoutMs: 10_000, signal: external.signal }),
    ).rejects.toMatchObject({ status: 0 });
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caps and parses Retry-After seconds and HTTP-dates safely", () => {
    expect(parseRetryAfterMs("99999")).toBe(30_000);
    expect(parseRetryAfterMs("2")).toBe(2_000);
    expect(parseRetryAfterMs("-5")).toBe(0);
    expect(parseRetryAfterMs("invalid")).toBeNull();
    const future = new Date(Date.now() + 120_000).toUTCString();
    expect(parseRetryAfterMs(future)).toBe(30_000);
  });
});
