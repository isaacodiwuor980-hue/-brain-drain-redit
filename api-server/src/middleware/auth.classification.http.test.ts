import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

vi.mock("../lib/config", () => ({
  config: { supabase: { url: "https://auth.test.supabase.co", publishableKey: "test-publishable-key", timeoutMs: 1000, isAuthConfigured: true } },
}));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
import { requireAuth } from "./auth";

let server: Server, base: string;
const nativeFetch = globalThis.fetch;
const token = "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9.eyJhdXRoX3RpbWUiOjE3MzAwMDAwMDB9.signature";
const userId = "00000000-0000-4000-8000-000000000001";
beforeAll(async () => {
  const app = express();
  app.get("/private", requireAuth, (req, res) => res.status(200).json({ userId: req.auth?.uid }));
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
async function request() {
  return nativeFetch(`${base}/private`, { headers: { authorization: `Bearer ${token}` } });
}
describe("Supabase access token validation", () => {
  it("accepts only a user returned by the Supabase Auth user endpoint", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: userId, email: "member@example.test", email_confirmed_at: "2026-12-04T00:00:00Z", user_metadata: { display_name: "Member" },
    }), { status: 200, headers: { "content-type": "application/json" } })));
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId });
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("https://auth.test.supabase.co/auth/v1/user", expect.objectContaining({
      headers: expect.objectContaining({ apikey: "test-publishable-key", Authorization: `Bearer ${token}` }),
    }));
  });
  it("rejects invalid and expired access tokens", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "invalid token" }), { status: 401 })));
    expect((await request()).status).toBe(401);
  });
  it("treats an Auth service outage as retryable instead of invalidating the session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    expect((await request()).status).toBe(503);
  });
});