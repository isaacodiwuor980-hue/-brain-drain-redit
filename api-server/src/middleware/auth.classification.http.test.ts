import { describe, expect, it, vi } from "vitest";
import express from "express";

vi.mock("../lib/config", () => ({ config: { firebase: { projectId: "synthetic-project" } } }));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

const nativeFetch = globalThis.fetch;
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

async function request(kid: string): Promise<Response> {
  // Firebase key caches are intentionally module-scoped in production. Each
  // classification test gets a fresh verifier so its JWKS fixture is isolated.
  vi.resetModules();
  const { requireAuth } = await import("./auth");
  const app = express();
  app.get("/private", requireAuth, (_req, res) => res.sendStatus(204));

  const server = await new Promise<import("node:http").Server>((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("No test server port");
  }

  try {
    const token = `${part({ alg: "RS256", kid })}.${part({})}.AA`;
    return await nativeFetch(`http://127.0.0.1:${address.port}/private`, {
      headers: { authorization: `Bearer ${token}` },
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

describe("Firebase authentication error classification", () => {
  it("treats an unknown attacker-controlled key ID as invalid authentication, not an upstream outage", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ keys: [] }), { status: 200 }),
    ));
    expect((await request("synthetic-network")).status).toBe(401);
  });

  it("keeps a genuine upstream failure retryable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("socket closed")));
    expect((await request("synthetic-other")).status).toBe(502);
  });
});
