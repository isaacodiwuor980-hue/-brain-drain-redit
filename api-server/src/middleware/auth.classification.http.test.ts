import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const state = vi.hoisted(() => ({ projectId: "synthetic-project" }));
vi.mock("../lib/config", () => ({ config: { get firebase() { return { projectId: state.projectId }; } } }));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
import { requireAuth } from "./auth";
let server: Server, base: string;
const nativeFetch = globalThis.fetch;
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
beforeAll(async () => {
  const app = express(); app.get("/private", requireAuth, (_req, res) => res.sendStatus(204));
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => { vi.unstubAllGlobals(); await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); });
beforeEach(() => { state.projectId = "synthetic-project"; vi.unstubAllGlobals(); });
async function request(header: Record<string, unknown>, payload: Record<string, unknown> = {}) {
  const token = `${part(header)}.${part(payload)}.AA`;
  return nativeFetch(`${base}/private`, { headers: { authorization: `Bearer ${token}` } });
}
describe("Firebase authentication error classification", () => {
  it("treats an unknown attacker-controlled key ID as invalid authentication, not an upstream outage", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ keys: [] }), { status: 200 })));
    expect((await request({ alg: "RS256", typ: "JWT", kid: "synthetic-network" })).status).toBe(401);
  });
  it("rejects unsupported algorithms before making a JWKS request", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect((await request({ alg: "HS256", typ: "JWT", kid: "attacker-controlled" })).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects malformed headers before making a JWKS request", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect((await request({ alg: "RS256", typ: "JWT" })).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("reports project misconfiguration without classifying an attacker algorithm as server configuration", async () => {
    state.projectId = "";
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect((await request({ alg: "RS256", typ: "JWT", kid: "valid-shape" })).status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
    state.projectId = "synthetic-project";
    expect((await request({ alg: "HS256", typ: "JWT", kid: "bad-alg" })).status).toBe(401);
  });
  it("keeps a genuine upstream key-service failure retryable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("socket closed")));
    expect((await request({ alg: "RS256", typ: "JWT", kid: "synthetic-other" })).status).toBe(502);
  });
});