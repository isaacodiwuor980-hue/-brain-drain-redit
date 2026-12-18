import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ get: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("../middleware/auth", () => ({
  requireAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));

import expertsRouter from "./experts";
import searchRouter from "./search";

let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use("/api", expertsRouter);
  app.use("/api", searchRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});
beforeEach(() => { vi.clearAllMocks(); db.isConfigured.mockReturnValue(true); db.get.mockResolvedValue([]); });

function lastFilters(table: string): Record<string, string> | undefined {
  const calls = db.get.mock.calls.filter(([name]) => name === table);
  return calls.at(-1)?.[1]?.filters;
}

describe("PostgREST filter escaping at the call sites", () => {
  it("quotes expertise so commas cannot alter the filter", async () => {
    const res = await fetch(`${base}/api/experts?expertise=${encodeURIComponent("Rust,is_public.eq.true")}`);
    expect(res.status).toBe(200);
    const filters = lastFilters("experts");
    expect(filters?.expertise).toBe('ilike."Rust,is_public.eq.true"');
    expect(filters?.is_public).toBe("eq.true");
  });

  it("quotes a plain expertise term", async () => {
    await fetch(`${base}/api/experts?expertise=React`);
    expect(lastFilters("experts")?.expertise).toBe('ilike."React"');
  });

  it("escapes quotes and backslashes in expertise", async () => {
    await fetch(`${base}/api/experts?expertise=${encodeURIComponent('a"b\\c')}`);
    expect(lastFilters("experts")?.expertise).toBe('ilike."a\\"b\\\\c"');
  });

  it("uses plain-text FTS with a quoted operand", async () => {
    const res = await fetch(`${base}/api/v1/search/skills?q=${encodeURIComponent("a & b | c")}`);
    expect(res.status).toBe(200);
    const filters = lastFilters("skills");
    expect(filters?.status).toBe("eq.published");
    expect(filters?.title).toBe('plfts."a & b | c"');
  });

  it("quotes rule-filter operands", async () => {
    await fetch(`${base}/api/v1/search/skills?q=example&domain=${encodeURIComponent("a,b")}&part=${encodeURIComponent("c.d")}`);
    const filters = lastFilters("skills");
    expect(filters?.domain).toBe('eq."A,B"');
    expect(filters?.part).toBe('eq."C.D"');
  });

  it("does not add a keyword filter in rule_only mode", async () => {
    await fetch(`${base}/api/v1/search/skills?q=example&layers=rule_only`);
    expect(lastFilters("skills")?.title).toBeUndefined();
  });
});
