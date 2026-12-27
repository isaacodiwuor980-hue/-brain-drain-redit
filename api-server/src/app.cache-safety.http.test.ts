import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
vi.mock("./lib/config", () => ({ config: { trustProxy: "true", corsOrigins: [], bodyLimit: "256kb", rateLimit: { windowMs: 60000, max: 60 }, redis: { url: "" }, frameAncestors: ["'self'"], nodeEnv: "test" } }));
vi.mock("./routes/index", async () => {
  const { Router } = await import("express");
  const router = Router(); router.get("/feed", (_req, res) => res.json({ posts: [] }));
  router.post("/feed/snapshots/candidates-v1", (_req, res) => res.json({ ok: true }));
  router.get("/search", (_req, res) => res.json({ results: [] }));
  router.get("/discover/search-users", (_req, res) => res.json({ results: [] }));
  router.post("/posts", (_req, res) => res.json({ saved: true }));
  router.patch("/me/profile", (_req, res) => res.json({ saved: true }));
  router.post("/me/profile-image/:kind", (_req, res) => res.json({ uploaded: true }));
  router.post("/stories/media", (_req, res) => res.json({ uploaded: true }));
  return { default: router };
});
import app from "./app";
let server: Server, base: string;
beforeAll(async () => {
  // Mirror the production server: it sets a full document CSP before
  // mounting the API app. The API middleware must not replace that policy.
  const host = express();
  const siteCsp = "default-src 'self'; script-src 'self' https://apis.google.com; frame-src 'self' https://accounts.google.com";
  host.use((_req, res, next) => { res.setHeader("Content-Security-Policy", siteCsp); next(); });
  host.use(app);
  await new Promise<void>((resolve, reject) => { server = host.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); });
it("preserves the full site CSP when the API middleware is mounted inside the production host", async () => {
  const response = await fetch(base + "/api/feed");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-security-policy")).toBe(
    "default-src 'self'; script-src 'self' https://apis.google.com; frame-src 'self' https://accounts.google.com",
  );
});

describe("personalized feed browser-cache safety", () => {
  it.each(["foryou", "following"])("sends no-store for %s", async (mode) => {
    const res = await fetch(`${base}/api/feed?mode=${mode}`);
    expect(res.status).toBe(200); expect(res.headers.get("cache-control")).toBe("no-store");
  });
});


it("counts each search request once against the general read budget", async () => {
  for (let i = 0; i < 150; i++) {
    const response = await fetch(`${base}/api/search`);
    expect(response.status).toBe(200);
  }
});


it("applies the stricter auth budget to public people search", async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 21; index += 1) {
    const response = await fetch(`${base}/api/discover/search-users?q=alice`, {
      headers: { "x-forwarded-for": "203.0.113.20" },
    });
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
  expect(statuses[20]).toBe(429);
});

it("applies the stricter auth budget to post writes", async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 21; index += 1) {
    const response = await fetch(`${base}/api/posts`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.10" } });
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
  expect(statuses[20]).toBe(429);
});

it("applies one tighter media budget across profile-image and Story uploads", async () => {
  const first = await fetch(`${base}/api/me/profile-image/avatar`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.11" } });
  const second = await fetch(`${base}/api/me/profile-image/avatar`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.11" } });
  const third = await fetch(`${base}/api/me/profile-image/avatar`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.11" } });
  const fourth = await fetch(`${base}/api/stories/media`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.11" } });
  const fifth = await fetch(`${base}/api/stories/media`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.11" } });
  const sixth = await fetch(`${base}/api/me/profile-image/avatar`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.11" } });

  expect([first.status, second.status, third.status, fourth.status, fifth.status]).toEqual([200, 200, 200, 200, 200]);
  expect(first.headers.get("x-ratelimit-limit")).toBe("5");
  expect(sixth.status).toBe(429);
});

it("applies the auth budget to account profile edits without changing public read limits", async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 21; index += 1) {
    const response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.12",
      },
      body: JSON.stringify({ displayName: "Test" }),
    });
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
  expect(statuses[20]).toBe(429);
});

it("applies the auth-tier budget to persisted snapshot requests before route auth", async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 21; index += 1) {
    const response = await fetch(`${base}/api/feed/snapshots/candidates-v1`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.15",
      },
      body: JSON.stringify({}),
    });
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
  expect(statuses[20]).toBe(429);
});

it("uses the auth budget only for Following feed requests", async () => {
  const publicFeed = await fetch(`${base}/api/feed?mode=foryou`, {
    headers: { "x-forwarded-for": "203.0.113.13" },
  });
  expect(publicFeed.status).toBe(200);

  const statuses: number[] = [];
  for (let index = 0; index < 21; index += 1) {
    const response = await fetch(`${base}/api/feed?mode=following`, {
      headers: { "x-forwarded-for": "203.0.113.14" },
    });
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
  expect(statuses[20]).toBe(429);
});

it("always returns Cache-Control: no-store on malformed JSON API payloads", async () => {
  const response = await fetch(`${base}/api/posts`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.19",
    },
    body: "{",
  });
  expect(response.status).toBe(400);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ error: "Malformed JSON body." });
});
