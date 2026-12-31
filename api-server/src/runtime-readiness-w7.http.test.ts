import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";

vi.mock("./lib/config", () => ({
  config: {
    nodeEnv: "test",
    isProduction: false,
    trustProxy: "true",
    corsOrigins: ["https://app.brainbuilder.example", "https://*.preview.brainbuilder.example"],
    bodyLimit: "16kb",
    rateLimit: { windowMs: 60_000, max: 60 },
    redis: { url: "" },
    frameAncestors: ["'self'"],
    supabase: {
      url: "",
      publishableKey: "",
      serviceRoleKey: "",
      isConfigured: false,
      isAuthConfigured: false,
    },
    features: {
      tsrgSnapshotCandidatesEnabled: false,
      sharedCommunitiesEnabled: false,
      sharedCircleInvitationsEnabled: false,
      sharedCircleEventsEnabled: false,
    },
  },
}));

vi.mock("./routes/index", async () => {
  const { Router } = await import("express");
  const router = Router();
  router.get("/healthz", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ status: "ok" });
  });
  router.get("/ready", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ status: "ready", checks: { server: "ok", auth: "skipped", supabase: "skipped", redis: "skipped" } });
  });
  router.post("/csp-report", (_req, res) => {
    res.status(204).end();
  });
  router.post("/posts", (req, res) => {
    res.json({ received: req.body });
  });
  router.get("/communities", (_req, res) => {
    res.json({ items: [] });
  });
  return { default: router };
});

import app from "./app";

let server: Server;
let base: string;

beforeAll(async () => {
  const host = express();
  host.use(app);
  await new Promise<void>((resolve, reject) => {
    server = host.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Server failed to bind ephemeral port");
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe("W7 runtime readiness & HTTP boundary contracts", () => {
  it("serves /api/healthz and /api/ready with no-store and hardened security headers", async () => {
    for (const path of ["/api/healthz", "/api/ready"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-dns-prefetch-control")).toBe("off");
      expect(res.headers.get("x-powered-by")).toBeNull();
    }
  });

  it("deterministically maps malformed JSON (400) and oversized bodies (413) instead of 500", async () => {
    const badJson = await fetch(`${base}/api/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.1" },
      body: "{bad json",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: "Malformed JSON body." });

    const oversized = await fetch(`${base}/api/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.2" },
      body: JSON.stringify({ content: "x".repeat(32_000) }),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: "Payload too large." });
  });

  it("enforces exact/wildcard CORS allowlists without throwing 500 on denied origins", async () => {
    const allowedExact = await fetch(`${base}/api/healthz`, {
      headers: { Origin: "https://app.brainbuilder.example" },
    });
    expect(allowedExact.status).toBe(200);
    expect(allowedExact.headers.get("access-control-allow-origin")).toBe("https://app.brainbuilder.example");

    const allowedWildcard = await fetch(`${base}/api/healthz`, {
      headers: { Origin: "https://pr-42.preview.brainbuilder.example" },
    });
    expect(allowedWildcard.status).toBe(200);
    expect(allowedWildcard.headers.get("access-control-allow-origin")).toBe("https://pr-42.preview.brainbuilder.example");

    const deniedOrigin = await fetch(`${base}/api/healthz`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(deniedOrigin.status).toBe(200);
    expect(deniedOrigin.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("keeps /api/csp-report operational on its own bounded limiter", async () => {
    const res = await fetch(`${base}/api/csp-report`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.5" },
      body: JSON.stringify({ "csp-report": { "violated-directive": "script-src" } }),
    });
    expect(res.status).toBe(204);
  });
});
