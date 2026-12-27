import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const db = vi.hoisted(() => ({ get: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({ supabase: db }));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
import router from "./search";
let server: Server, base: string;
beforeAll(async () => { const app = express(); app.use("/api", router); await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); }); const addr = server.address(); if (!addr || typeof addr === "string") throw new Error("No port"); base = `http://127.0.0.1:${addr.port}`; });
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); });
beforeEach(() => { vi.clearAllMocks(); db.isConfigured.mockReturnValue(true); });
const row = (id: string, status: string) => ({ id, status, title: id, domain: "EXAMPLE", make: null, model: null, year: null, part: null, version: "1", author_name: "Example", author_years_experience: null, source_brain_id: null });
describe("public skill search privacy with database mocks", () => {
  it.each(["rule_only", "rule_keyword", "all"])("requests only published records in %s mode and excludes non-published results", async (layers) => {
    // Deliberately return rows that violate the requested filter as defense-in-depth.
    db.get.mockResolvedValue([row("public", "published"), row("secret", "private"), row("review", "in_review")]);
    const res = await fetch(`${base}/api/v1/search/skills?q=example&layers=${layers}`);
    expect(res.status).toBe(200); const body = await res.json();
    expect(db.get).toHaveBeenCalledWith("skills", expect.objectContaining({ filters: expect.objectContaining({ status: "eq.published" }) }));
    expect(body.results.map((item: { recordId: string }) => item.recordId)).toEqual(["public"]);
    expect(JSON.stringify(body)).not.toContain("secret"); expect(JSON.stringify(body)).not.toContain("review");
  });
});

it("does not advise applying an unreviewed migration when search storage fails", async () => {
  db.get.mockRejectedValueOnce(new Error("upstream outage"));
  const res = await fetch(`${base}/api/v1/search/skills?q=example`);
  expect(res.status).toBe(503);
  expect(res.headers.get("cache-control")).toContain("no-store");
  const body = await res.json();
  expect(body.error).toBe("Skill search is temporarily unavailable.");
  expect(JSON.stringify(body)).not.toContain("0002_search.sql");
});

it("reports unconfigured search storage instead of a successful empty result", async () => {
  db.isConfigured.mockReturnValue(false);
  const res = await fetch(`${base}/api/v1/search/skills?q=example`);
  expect(res.status).toBe(503); expect(res.headers.get("cache-control")).toContain("no-store");
  expect((await res.json()).error).toBe("Skill search is temporarily unavailable.");
  expect(db.get).not.toHaveBeenCalled();
});

it("does not expose an unverified source brain identifier from published results", async () => {
  db.get.mockResolvedValueOnce([{...row("public", "published"), source_brain_id:"private-brain"}]);
  const res=await fetch(`${base}/api/v1/search/skills?q=example`);
  expect(res.status).toBe(200); expect(JSON.stringify(await res.json())).not.toContain("private-brain");
});
