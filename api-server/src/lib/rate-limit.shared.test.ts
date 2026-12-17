import { afterEach, describe, expect, it, vi } from "vitest";

function makeRequest(ip = "203.0.113.17") {
  return {
    ip,
    socket: { remoteAddress: "127.0.0.1" },
    originalUrl: "/api/posts",
    url: "/api/posts",
    path: "/api/posts",
  } as never;
}

function makeResponse() {
  const headers: Record<string, string> = {};
  let status = 200;
  let body: unknown;
  const response = {
    setHeader: (name: string, value: string) => { headers[name] = String(value); },
    status: (value: number) => { status = value; return response; },
    json: (value: unknown) => { body = value; },
    headers,
    getStatus: () => status,
    getBody: () => body,
  };
  return response;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("injected shared rate-limit store", () => {
  it("uses namespace-isolated shared counters and rejects over-limit requests", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "");
    vi.resetModules();

    const { configureSharedRateLimitStore, createRateLimiter, checkRateLimitStore } =
      await import("./rate-limit");
    const consume = vi.fn()
      .mockResolvedValueOnce({ count: 1, resetAtEpochSec: 1_800_000_000 })
      .mockResolvedValueOnce({ count: 2, resetAtEpochSec: 1_800_000_000 });
    configureSharedRateLimitStore({ consume, check: async () => true });

    const limiter = createRateLimiter({
      namespace: "auth",
      windowMs: 60_000,
      max: 1,
    });

    const firstNext = vi.fn();
    const firstResponse = makeResponse();
    await limiter(makeRequest() as never, firstResponse as never, firstNext as never);

    const secondNext = vi.fn();
    const secondResponse = makeResponse();
    await limiter(makeRequest() as never, secondResponse as never, secondNext as never);

    expect(firstNext).toHaveBeenCalledOnce();
    expect(secondNext).not.toHaveBeenCalled();
    expect(secondResponse.getStatus()).toBe(429);
    expect(secondResponse.getBody()).toEqual({
      error: "Too many requests, please try again later.",
    });
    expect(consume).toHaveBeenCalledWith({
      key: "203.0.113.17",
      namespace: "auth",
      windowMs: 60_000,
      max: 1,
    });
    await expect(checkRateLimitStore()).resolves.toBe(true);
  });

  it("fails closed with 503 when the shared counter service is unavailable", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "");
    vi.resetModules();

    const { configureSharedRateLimitStore, createRateLimiter } = await import("./rate-limit");
    configureSharedRateLimitStore({
      consume: async () => { throw new Error("counter unavailable"); },
      check: async () => false,
    });

    const response = makeResponse();
    const next = vi.fn();
    const limiter = createRateLimiter({ namespace: "write", windowMs: 60_000, max: 10 });
    await limiter(makeRequest() as never, response as never, next as never);

    expect(next).not.toHaveBeenCalled();
    expect(response.getStatus()).toBe(503);
    expect(response.getBody()).toEqual({
      error: "Rate limiting service temporarily unavailable",
    });
  });
});
