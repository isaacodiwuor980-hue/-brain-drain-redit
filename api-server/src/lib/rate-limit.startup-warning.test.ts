import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * F5: production without a shared rate-limit store (no injected Worker store,
 * no REDIS_URL) fails closed with 503 on /api/* by design. The failure must be
 * announced once at startup naming the missing dependency — and must never
 * throw, so local dev and the Worker (which injects a store and sets
 * REDIS_URL="") keep booting.
 */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function loadModule() {
  return import("./rate-limit");
}

describe("warnIfRateLimitStoreMissing (F5)", () => {
  it("warns in production mentioning REDIS_URL and never throws", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { warnIfRateLimitStoreMissing, hasConfiguredRateLimitStore } = await loadModule();
    expect(hasConfiguredRateLimitStore()).toBe(false);
    expect(() => warnIfRateLimitStoreMissing()).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("REDIS_URL");
  });

  it("only warns once per process", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { warnIfRateLimitStoreMissing } = await loadModule();
    warnIfRateLimitStoreMissing();
    warnIfRateLimitStoreMissing();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("stays silent when REDIS_URL is configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "redis://example.invalid:6379");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { warnIfRateLimitStoreMissing, hasConfiguredRateLimitStore } = await loadModule();
    expect(hasConfiguredRateLimitStore()).toBe(true);
    warnIfRateLimitStoreMissing();
    expect(warn).not.toHaveBeenCalled();
  });

  it("stays silent when a shared store is injected (Cloudflare Worker)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { warnIfRateLimitStoreMissing, configureSharedRateLimitStore } = await loadModule();
    configureSharedRateLimitStore({
      consume: async () => ({ count: 1, resetAtEpochSec: Math.floor(Date.now() / 1000) + 60 }),
      check: async () => true,
    });
    warnIfRateLimitStoreMissing();
    expect(warn).not.toHaveBeenCalled();
  });

  it("stays silent outside production (local dev keeps its in-memory limiter)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("REDIS_URL", "");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { warnIfRateLimitStoreMissing } = await loadModule();
    expect(warnIfRateLimitStoreMissing()).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});
