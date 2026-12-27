import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";

// Production mode with NO Redis: every limiter-covered /api route must fail
// closed (503, the deliberate unavailability contract) EXCEPT CSP violation
// telemetry — which is the E7 evidence loop and must keep working exactly
// when the app is degraded (deep-debug 2026-12-18).
vi.mock("../lib/config", () => ({
  config: {
    trustProxy: "false",
    corsOrigins: [],
    bodyLimit: "256kb",
    rateLimit: { windowMs: 60000, max: 60 },
    redis: { url: "" },
    frameAncestors: ["'self'"],
    nodeEnv: "production",
    isProduction: true,
  },
}));
// The app's pino-http middleware is loaded via a real CJS require (Cloudflare
// runtime support), so logger mocking cannot intercept it — use the real
// pino-backed logger module, as the other api-server tests do.
vi.mock("../lib/sentry", () => ({
  initSentry: vi.fn(),
  captureException: vi.fn(),
  sentryRequestHandler: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  sentryErrorHandler: () => (_err: unknown, _req: unknown, _res: unknown, next: () => void) =>
    next(),
}));
vi.mock("../routes/index", async () => {
  const { Router } = await import("express");
  const cspReport = (await import("./csp-report")).default;
  const router = Router();
  router.use(cspReport);
  router.post("/feed", (_req, res) => res.json({ posts: [] }));
  return { default: router };
});
import app from "../app";

let server: Server, base: string;
beforeAll(async () => {
  const host = express();
  host.use(app);
  await new Promise<void>((resolve, reject) => {
    server = host.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe("CSP telemetry survives the no-Redis fail-closed limiter", () => {
  it("accepts valid violation reports (204) in production without Redis", async () => {
    const res = await fetch(`${base}/api/csp-report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        "csp-report": { "document-uri": "https://x/", "violated-directive": "style-src" },
      }),
    });
    expect(res.status).toBe(204);
  });

  it("keeps every other /api route fail-closed (503)", async () => {
    const res = await fetch(`${base}/api/feed`, { method: "POST" });
    expect(res.status).toBe(503);
  });

  it("still rejects wrong methods on the telemetry endpoint (405)", async () => {
    const res = await fetch(`${base}/api/csp-report`, { method: "GET" });
    expect(res.status).toBe(405);
  });
});
