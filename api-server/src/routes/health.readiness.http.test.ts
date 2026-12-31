const nativeFetch = globalThis.fetch;
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const state = vi.hoisted(() => ({ production: true, authConfigured: true, supabaseConfigured: true, redisUrl: "redis://redis", rateLimitStoreConfigured: false, checkRedis: vi.fn(), get: vi.fn(), fetch: vi.fn() }));
vi.mock("../lib/config", () => ({
  config: {
    get isProduction() { return state.production; },
    get supabase() { return { isAuthConfigured: state.authConfigured, isConfigured: state.supabaseConfigured, url: "https://project.supabase.co", publishableKey: "sb_publishable_test" }; },
    get redis() { return { url: state.redisUrl }; },
  },
}));
vi.mock("../lib/supabase", () => ({ supabase: { get: state.get } }));
vi.mock("../lib/rate-limit", () => ({ checkRateLimitStore: state.checkRedis, hasConfiguredRateLimitStore: () => Boolean(state.redisUrl) || state.rateLimitStoreConfigured }));
import router from "./health";
let server: Server, base: string;
beforeAll(async () => { const app = express(); app.use("/api", router); await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); }); const addr = server.address(); if (!addr || typeof addr === "string") throw new Error("No address"); base = `http://127.0.0.1:${addr.port}`; });
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", state.fetch); state.production = true; state.authConfigured = true; state.supabaseConfigured = true; state.redisUrl = "redis://redis"; state.rateLimitStoreConfigured = false; state.checkRedis.mockResolvedValue(true); state.get.mockResolvedValue([]); state.fetch.mockResolvedValue(new Response("{}", { status: 200 })); });
describe("production readiness with Supabase Auth only", () => {
  it("fails closed when Supabase Auth is not configured", async () => { state.authConfigured = false; const r = await nativeFetch(base + "/api/ready"); expect(r.status).toBe(503); expect(await r.json()).toMatchObject({ status: "not-ready", checks: { auth: "fail" } }); });
  it("fails closed when the Supabase Auth endpoint is unreachable", async () => { state.fetch.mockRejectedValueOnce(new Error("network")); const r = await nativeFetch(base + "/api/ready"); expect(r.status).toBe(503); expect(await r.json()).toMatchObject({ checks: { auth: "fail" } }); });
  it("fails closed when the application database is not configured", async () => { state.supabaseConfigured = false; const r = await nativeFetch(base + "/api/ready"); expect(r.status).toBe(503); expect(await r.json()).toMatchObject({ checks: { supabase: "fail" } }); expect(state.get).not.toHaveBeenCalled(); });
  it("reports ready only after Auth, Postgres and Redis checks pass", async () => { const r = await nativeFetch(base + "/api/ready"); expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ status: "ready", checks: { server: "ok", auth: "ok", supabase: "ok", redis: "ok" } }); expect(state.get).toHaveBeenCalledWith("topics", expect.objectContaining({ limit: 1, signal: expect.any(AbortSignal) })); });
  it("allows development to skip unconfigured cloud dependencies", async () => { state.production = false; state.authConfigured = false; state.supabaseConfigured = false; state.redisUrl = ""; const r = await nativeFetch(base + "/api/ready"); expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ checks: { auth: "skipped", supabase: "skipped", redis: "skipped" } }); });
  it("accepts a Worker shared counter when Redis is not configured", async () => { state.redisUrl = ""; state.rateLimitStoreConfigured = true; const r = await nativeFetch(base + "/api/ready"); expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ status: "ready", checks: { redis: "ok" } }); expect(state.checkRedis).toHaveBeenCalledOnce(); });
  it("keeps liveness independent from cloud dependencies", async () => { state.authConfigured = false; state.supabaseConfigured = false; state.redisUrl = ""; const r = await nativeFetch(base + "/api/healthz"); expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ status: "ok" }); expect(state.get).not.toHaveBeenCalled(); expect(state.fetch).not.toHaveBeenCalled(); });
});