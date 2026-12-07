import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  production: true,
  projectId: "firebase-project",
  webApiKey: "test-public-web-api-key",
  supabaseConfigured: true,
  redisUrl: "redis://redis",
  checkRedis: vi.fn(),
  get: vi.fn(),
}));
vi.mock("../lib/config", () => ({
  config: {
    get isProduction() { return state.production; },
    get nodeEnv() { return state.production ? "production" : "development"; },
    get firebase() { return { projectId: state.projectId, webApiKey: state.webApiKey }; },
    get supabase() { return { isConfigured: state.supabaseConfigured }; },
    get redis() { return { url: state.redisUrl }; },
  },
}));
vi.mock("../lib/supabase", () => ({ supabase: { get: state.get } }));
vi.mock("../lib/rate-limit", () => ({ checkRateLimitStore: state.checkRedis }));

import router from "./health";

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  base = "http://127.0.0.1:" + address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.production = true;
  state.projectId = "firebase-project";
  state.webApiKey = "test-public-web-api-key";
  state.supabaseConfigured = true;
  state.redisUrl = "redis://redis";
  state.checkRedis.mockResolvedValue(true);
  state.get.mockResolvedValue([]);
});

describe("production readiness gates", () => {
  it("does not report production ready when Firebase auth is misconfigured", async () => {
    state.projectId = "";
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "not-ready",
      checks: { firebase: "fail" },
    });
  });

  it("does not report production ready when the Firebase Web API key is missing", async () => {
    state.webApiKey = "";
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "not-ready",
      checks: { firebase: "fail" },
    });
  });

  it("does not report production ready when Supabase is unconfigured", async () => {
    state.supabaseConfigured = false;
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "not-ready",
      checks: { firebase: "ok", supabase: "fail", identityMap: "fail" },
    });
    expect(state.get).not.toHaveBeenCalled();
  });

  it("requires the identity map table to be reachable in production", async () => {
    state.get.mockImplementation(async (table: string) => {
      if (table === "user_identity_map") throw new Error("missing relation");
      return [];
    });
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "not-ready",
      checks: { firebase: "ok", supabase: "ok", identityMap: "fail" },
    });
  });

  it("reports ready only after Firebase, Supabase and identity-map checks pass", async () => {
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "ready",
      checks: { server: "ok", firebase: "ok", supabase: "ok", identityMap: "ok", redis: "ok" },
    });
    expect(state.get).toHaveBeenNthCalledWith(1, "topics", expect.objectContaining({ limit: 1 }));
    expect(state.get).toHaveBeenNthCalledWith(2, "user_identity_map", expect.objectContaining({
      select: "firebase_subject",
      limit: 1,
    }));
  });

  it("allows a development local-only server to skip cloud dependencies", async () => {
    state.production = false;
    state.projectId = "";
    state.supabaseConfigured = false;
    state.redisUrl = "";
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "ready",
      checks: { firebase: "skipped", supabase: "skipped", identityMap: "skipped", redis: "skipped" },
    });
  });


  it("does not report production ready when shared Redis is missing", async () => {
    state.redisUrl = "";
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "not-ready",
      checks: { redis: "fail" },
    });
    expect(state.checkRedis).not.toHaveBeenCalled();
  });

  it("does not report production ready when Redis cannot be reached", async () => {
    state.checkRedis.mockResolvedValue(false);
    const response = await fetch(base + "/api/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "not-ready",
      checks: { redis: "fail" },
    });
  });

  it("keeps liveness independent from cloud dependencies without exposing deployment diagnostics", async () => {
    state.projectId = "";
    state.supabaseConfigured = false;
    state.redisUrl = "";
    const response = await fetch(base + "/api/healthz");
    const body = await response.json() as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-health")).toBe("ok");
    expect(body).toMatchObject({ status: "ok" });
    expect(body).not.toHaveProperty("supabase");
    expect(body).not.toHaveProperty("env");
    expect(state.get).not.toHaveBeenCalled();
  });
});
