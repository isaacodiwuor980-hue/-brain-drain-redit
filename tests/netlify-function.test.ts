import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Request as ExpressRequest, Response as ExpressResponse, NextFunction } from "express";

const rateLimitWarn = vi.hoisted(() => vi.fn(() => false));
vi.mock("../api-server/src/lib/rate-limit", () => ({
  createRateLimiter: () => (_req: ExpressRequest, _res: ExpressResponse, next: NextFunction) => next(),
  createInMemoryLimiter: () => (_req: ExpressRequest, _res: ExpressResponse, next: NextFunction) => next(),
  checkRateLimitStore: vi.fn(async () => false),
  warnIfRateLimitStoreMissing: rateLimitWarn,
}));

import { config as functionConfig, handler, toGatewayV2Event } from "../netlify/functions/api.mts";

type NetlifyGlobals = typeof globalThis & {
  Netlify?: { env: { get(name: string): string | undefined } };
};

const globals = globalThis as NetlifyGlobals;
const previousNetlify = globals.Netlify;
const previousNodeEnv = process.env.NODE_ENV;
const previousBodyLimit = process.env.BODY_LIMIT;
const previousCorsOrigin = process.env.CORS_ORIGIN;
const previousTrustProxy = process.env.TRUST_PROXY;
const runtimeValues: Record<string, string> = { BODY_LIMIT: "32b", CORS_ORIGIN: "" };
const context = { ip: "203.0.113.45", requestId: "test-netlify-request-id" };

beforeAll(() => {
  globals.Netlify = { env: { get: (name: string) => runtimeValues[name] } };
});

afterAll(() => {
  if (previousNetlify) globals.Netlify = previousNetlify;
  else delete globals.Netlify;
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  if (previousBodyLimit === undefined) delete process.env.BODY_LIMIT;
  else process.env.BODY_LIMIT = previousBodyLimit;
  if (previousCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
  else process.env.CORS_ORIGIN = previousCorsOrigin;
  if (previousTrustProxy === undefined) delete process.env.TRUST_PROXY;
  else process.env.TRUST_PROXY = previousTrustProxy;
});

describe("Netlify Express API Function adapter", () => {
  it("claims only the same-site API paths", () => {
    expect(functionConfig.path).toEqual(["/api", "/api/*"]);
  });

  it("preserves /api and serves the existing health route", async () => {
    const response = await handler(new Request("https://mindspool.example/api/healthz?probe=1"), context);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("x-health")).toBe("ok");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(process.env.NODE_ENV).toBe("production");
    expect(process.env.TRUST_PROXY).toBe("false");
    expect(rateLimitWarn).toHaveBeenCalled();
  });

  it("uses trusted Netlify IP and not client-supplied forwarding headers", async () => {
    const request = new Request("https://mindspool.example/api/feed", {
      headers: { "x-forwarded-for": "198.51.100.222" },
    });
    const event = await toGatewayV2Event(request, context);
    expect(event.requestContext.http.sourceIp).toBe("203.0.113.45");
    expect(event.headers["x-forwarded-for"]).toBe("198.51.100.222");
    expect(event.headers["x-nf-request-id"]).toBe("test-netlify-request-id");
  });

  it("returns a safe JSON 503 when trusted client IP context is unavailable", async () => {
    const response = await handler(
      new Request("https://mindspool.example/api/healthz"),
      { ip: "" },
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: "Trusted request context is unavailable." });
  });

  it("gates non-health API calls during maintenance mode with no-store and Retry-After", async () => {
    runtimeValues.MAINTENANCE_MODE = "true";
    try {
      const blocked = await handler(new Request("https://mindspool.example/api/does-not-exist"), context);
      expect(blocked.status).toBe(503);
      expect(blocked.headers.get("cache-control")).toBe("no-store");
      expect(blocked.headers.get("retry-after")).toBe("60");
      expect(await blocked.json()).toEqual({ error: "Maintenance in progress." });

      const health = await handler(new Request("https://mindspool.example/api/healthz"), context);
      expect(health.status).toBe(200);
    } finally {
      delete runtimeValues.MAINTENANCE_MODE;
      delete process.env.MAINTENANCE_MODE;
    }
  });

  it("returns JSON 404 for unknown API paths, never the SPA index", async () => {
    const response = await handler(new Request("https://mindspool.example/api/does-not-exist"), context);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({error: "API route not found", code: "API_ROUTE_NOT_FOUND"});
  });

  it("preserves HTTP method handling", async () => {
    const response = await handler(
      new Request("https://mindspool.example/api/healthz", { method: "POST" }),
      context,
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("maps malformed JSON to a controlled 400 response", async () => {
    const response = await handler(
      new Request("https://mindspool.example/api/posts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
      context,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({error: "Malformed JSON body."});
  });

  it("enforces the Express request-body limit", async () => {
    const response = await handler(
      new Request("https://mindspool.example/api/posts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "x".repeat(80),
      }),
      context,
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({error: "Payload too large."});
  });
});
