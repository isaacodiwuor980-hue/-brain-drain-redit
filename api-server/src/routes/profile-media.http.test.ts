import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  url: "https://staging.example.supabase.co",
  key: "service-role-test-key",
  isConfigured: true,
  mappedId: "00000000-0000-4000-8000-000000000001",
}));
vi.mock("../lib/config", () => ({
  config: {
    supabase: {
      get url() { return state.url; },
      get serviceRoleKey() { return state.key; },
      get isConfigured() { return state.isConfigured; },
    },
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.headers.authorization) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: "00000000-0000-4000-8000-000000000001" } as express.Request["auth"];
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request & { mappedUserId?: string }, _res: express.Response, next: express.NextFunction) {
    req.mappedUserId = state.mappedId;
    next();
  },
}));
import router from "./profile-media";

let server: Server;
let base: string;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const authHeaders = { authorization: "Bearer verified-supabase-token", "content-type": "image/png" };
const appFetch = globalThis.fetch.bind(globalThis);

beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  state.url = "https://staging.example.supabase.co";
  state.key = "service-role-test-key";
  state.isConfigured = true;
  state.mappedId = "00000000-0000-4000-8000-000000000001";
});
afterEach(() => vi.unstubAllGlobals());

describe("Supabase profile-media upload", () => {
  it("writes only to the server-mapped UUID path and returns the public object URL", async () => {
    const upstream = vi.fn().mockResolvedValue(new Response(JSON.stringify({ Key: "profile-media/object" }), { status: 200 }));
    vi.stubGlobal("fetch", upstream);

    const response = await appFetch(`${base}/api/me/profile-image/avatar`, {
      method: "POST",
      headers: authHeaders,
      body: png,
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      url: "https://staging.example.supabase.co/storage/v1/object/public/profile-media/00000000-0000-4000-8000-000000000001/profile/avatar",
      kind: "avatar",
    });
    const [url, request] = upstream.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://staging.example.supabase.co/storage/v1/object/profile-media/00000000-0000-4000-8000-000000000001/profile/avatar");
    expect(request.method).toBe("POST");
    expect((request.headers as Record<string, string>).Authorization).toBe("Bearer service-role-test-key");
    expect((request.headers as Record<string, string>)["x-upsert"]).toBe("true");
    expect((request.headers as Record<string, string>)["Cache-Control"]).toBe("no-cache");
    expect(request.body).toBeInstanceOf(Blob);
  });

  it("does not accept a client-selected owner path", async () => {
    const upstream = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const response = await appFetch(`${base}/api/me/profile-image/cover?userId=someone-else`, {
      method: "POST",
      headers: authHeaders,
      body: png,
    });
    expect(response.status).toBe(201);
    expect(upstream.mock.calls[0][0]).toContain("/00000000-0000-4000-8000-000000000001/profile/cover");
    expect(upstream.mock.calls[0][0]).not.toContain("someone-else");
  });

  it("rejects unsupported and spoofed image content before storage access", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const spoofed = new TextEncoder().encode("not a png");
    const response = await appFetch(`${base}/api/me/profile-image/avatar`, {
      method: "POST",
      headers: authHeaders,
      body: spoofed,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Image content does not match its declared file type" });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects an invalid image kind and unauthenticated requests", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const invalid = await appFetch(`${base}/api/me/profile-image/other`, {
      method: "POST", headers: authHeaders, body: png,
    });
    expect(invalid.status).toBe(400);
    const unauthenticated = await appFetch(`${base}/api/me/profile-image/avatar`, {
      method: "POST", headers: { "content-type": "image/png" }, body: png,
    });
    expect(unauthenticated.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("fails closed when storage is not configured or upstream rejects the upload", async () => {
    state.isConfigured = false;
    const unavailable = await appFetch(`${base}/api/me/profile-image/avatar`, {
      method: "POST", headers: authHeaders, body: png,
    });
    expect(unavailable.status).toBe(503);

    state.isConfigured = true;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("sensitive storage detail", { status: 500 })));
    const rejected = await appFetch(`${base}/api/me/profile-image/avatar`, {
      method: "POST", headers: authHeaders, body: png,
    });
    expect(rejected.status).toBe(502);
    expect(await rejected.json()).toEqual({ error: "Profile image upload could not be confirmed" });
    expect(JSON.stringify(await rejected.text().catch(() => ""))).not.toContain("sensitive storage detail");
  });

  it("accepts image content-type headers with MIME parameters or uppercase casing", async () => {
    const upstream = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const response = await appFetch(`${base}/api/me/profile-image/avatar`, {
      method: "POST",
      headers: { authorization: "Bearer verified-supabase-token", "content-type": "IMAGE/PNG; charset=binary" },
      body: png,
    });
    expect(response.status).toBe(201);
  });
});
