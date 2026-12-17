import { describe, expect, it, vi } from "vitest";
import { createWorkerRateLimitStore } from "./rate-limit-store";

const HASH_SECRET = "test-only-secret-with-at-least-thirty-two-characters";

describe("Cloudflare sharded shared rate-limit store", () => {
  it("HMACs the IP and namespace before sending a counter key to a Durable Object", async () => {
    const calls: Array<{ id: string; url: string; body: Record<string, unknown> }> = [];
    const namespace = {
      idFromName: vi.fn((name: string) => name),
      get: vi.fn((id: unknown) => ({
        fetch: vi.fn(async (url: string, init?: RequestInit) => {
          const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
          calls.push({ id: String(id), url, body });
          return Response.json({ count: 1, resetAtEpochSec: 1_800_000_000 });
        }),
      })),
    };

    const store = createWorkerRateLimitStore(namespace, HASH_SECRET);
    const result = await store.consume({
      key: "203.0.113.17",
      namespace: "read",
      windowMs: 60_000,
      max: 300,
    });

    expect(result).toEqual({ count: 1, resetAtEpochSec: 1_800_000_000 });
    expect(calls).toHaveLength(1);
    expect(calls[0].id).toMatch(/^mindspool-rate-limiter:[a-f0-9]{2}$/);
    expect(calls[0].body.key).toMatch(/^[a-f0-9]{64}$/);
    expect(String(calls[0].body.key)).not.toContain("203.0.113.17");
    expect(calls[0].url).toBe("https://rate-limit.internal/consume");
  });

  it("uses the health endpoint to verify the selected counter binding", async () => {
    const fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const namespace = {
      idFromName: vi.fn((name: string) => name),
      get: vi.fn((_id: unknown) => ({ fetch })),
    };

    const store = createWorkerRateLimitStore(namespace, HASH_SECRET);
    await expect(store.check()).resolves.toBe(true);
    expect(namespace.idFromName).toHaveBeenCalledWith("mindspool-rate-limiter:health");
    expect(fetch).toHaveBeenCalledWith("https://rate-limit.internal/healthz");
  });

  it("rejects a missing or weak hashing secret", () => {
    const namespace = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response("ok") }),
    };
    expect(() => createWorkerRateLimitStore(namespace, "short")).toThrow(
      "RATE_LIMIT_HASH_SECRET must contain at least 32 characters.",
    );
  });
});
