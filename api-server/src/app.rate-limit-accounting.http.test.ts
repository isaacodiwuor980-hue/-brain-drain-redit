import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { RateLimitNamespace, SharedRateLimitStore } from "./lib/rate-limit";

const consumeCalls: Array<{ key: string; namespace: RateLimitNamespace; windowMs: number; max: number }> = [];

vi.mock("./lib/config", () => ({
  config: {
    trustProxy: "true",
    corsOrigins: [],
    bodyLimit: "256kb",
    rateLimit: { windowMs: 60_000, max: 60 },
    redis: { url: "" },
    frameAncestors: ["'self'"],
    nodeEnv: "production",
    isProduction: true,
  },
}));

vi.mock("./routes/index", async () => {
  const { Router } = await import("express");
  const router = Router();
  router.get("/search", (_req, res) => res.json({ results: [] }));
  router.get("/communities", (_req, res) => res.json({ communities: [] }));
  router.post("/stories/media", (_req, res) => res.json({ uploaded: true }));
  router.get("/feed", (_req, res) => res.json({ posts: [] }));
  return { default: router };
});

let server: Server;
let base: string;
let configureSharedRateLimitStoreFn: (store: SharedRateLimitStore | null) => void;

beforeAll(async () => {
  const rateLimit = await import("./lib/rate-limit");
  configureSharedRateLimitStoreFn = rateLimit.configureSharedRateLimitStore;
  rateLimit.configureSharedRateLimitStore({
    async consume(input) {
      consumeCalls.push(input);
      return { count: 1, resetAtEpochSec: Math.ceil((Date.now() + input.windowMs) / 1000) };
    },
    async check() {
      return true;
    },
  });

  const { default: app } = await import("./app");
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  configureSharedRateLimitStoreFn?.(null);
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

beforeEach(() => {
  consumeCalls.length = 0;
});

describe("shared rate-limit store call accounting", () => {
  it("consumes once for public search reads", async () => {
    const res = await fetch(`${base}/api/search?q=mindspool`, {
      headers: { "x-forwarded-for": "203.0.113.50" },
    });
    expect(res.status).toBe(200);
    expect(consumeCalls.map((call) => call.namespace)).toEqual(["read"]);
  });

  it("consumes auth + read tiers for Circle endpoints", async () => {
    const res = await fetch(`${base}/api/communities`, {
      headers: { "x-forwarded-for": "203.0.113.51" },
    });
    expect(res.status).toBe(200);
    expect(consumeCalls.map((call) => call.namespace)).toEqual(["auth", "read"]);
  });

  it("consumes auth + read + media tiers for Story media uploads and exposes media headers", async () => {
    const res = await fetch(`${base}/api/stories/media`, {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.52" },
    });
    expect(res.status).toBe(200);
    expect(consumeCalls.map((call) => call.namespace)).toEqual(["auth", "read", "media"]);
    expect(res.headers.get("x-ratelimit-limit")).toBe("5");
  });

  it("consumes read for For You feed and read + auth for Following feed", async () => {
    const forYou = await fetch(`${base}/api/feed?mode=foryou`, {
      headers: { "x-forwarded-for": "203.0.113.53" },
    });
    expect(forYou.status).toBe(200);
    expect(consumeCalls.map((call) => call.namespace)).toEqual(["read"]);

    consumeCalls.length = 0;
    const following = await fetch(`${base}/api/feed?mode=following`, {
      headers: { "x-forwarded-for": "203.0.113.54" },
    });
    expect(following.status).toBe(200);
    expect(consumeCalls.map((call) => call.namespace)).toEqual(["read", "auth"]);
  });
});
