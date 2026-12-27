import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * F3 / F4 regression: user-supplied terms must reach PostgREST as literal
 * values, never as raw filter syntax — and must not be "escaped" in ways that
 * change what they match.
 *
 * PostgREST passes top-level simple-operator operands (eq./ilike./plfts.)
 * verbatim to PostgreSQL (its parser is `pSingleVal = many anyChar` and does
 * NOT strip surrounding double quotes — PostgREST issue #1943 is still open).
 * So:
 *   - `ilike.` operands escape SQL LIKE wildcards (`\`, `%`, `_`) and
 *     PostgREST's `*`→`%` alias instead of being wrapped in quotes;
 *   - `eq.` operands are sent as-is (trimmed/control-stripped), never quoted;
 *   - `plfts.` uses plain-text FTS with the raw term, so `&`/`|` are plain
 *     terms rather than to_tsquery syntax.
 * Injection is prevented by construction: the operator prefix is a server
 * constant and URLSearchParams percent-encodes `&`, `=`, `,`, `.`.
 */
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
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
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
  it("keeps a comma in the expertise term inside the one value on GET /api/experts", async () => {
    const res = await fetch(`${base}/api/experts?expertise=${encodeURIComponent("Rust,is_public.eq.true")}`);
    expect(res.status).toBe(200);
    const filters = lastFilters("experts");
    // No quoting: the value must compare literally. The comma cannot add a
    // filter because it stays inside the single URLSearchParams value. The
    // `_` in `is_public` is a SQL LIKE wildcard, so it is escaped too.
    expect(filters?.expertise).toBe("ilike.Rust,is\\_public.eq.true");
    expect(filters?.is_public).toBe("eq.true");
  });

  it("matches a plain expertise term literally instead of searching for quotes", async () => {
    await fetch(`${base}/api/experts?expertise=React`);
    // `ilike."React"` would search for literal double-quote characters and
    // never match the stored expertise value "React".
    expect(lastFilters("experts")?.expertise).toBe("ilike.React");
  });

  it("escapes LIKE wildcards in the expertise term on /api/experts", async () => {
    await fetch(`${base}/api/experts?expertise=${encodeURIComponent("100%_*")}`);
    expect(lastFilters("experts")?.expertise).toBe("ilike.100\\%\\_\\*");
  });

  it("passes an embedded quote or backslash through as literal search text", async () => {
    await fetch(`${base}/api/experts?expertise=${encodeURIComponent('a"b\\c')}`);
    // Backslash is a SQL LIKE escape character, so it must be doubled; the
    // double quote is ordinary text and is not stripped or matched as syntax.
    expect(lastFilters("experts")?.expertise).toBe('ilike.a"b\\\\c');
  });

  it("uses plain-text FTS with the raw term on /api/v1/search/skills", async () => {
    const res = await fetch(`${base}/api/v1/search/skills?q=${encodeURIComponent("a & b | c")}`);
    expect(res.status).toBe(200);
    const filters = lastFilters("skills");
    expect(filters?.status).toBe("eq.published");
    // `plfts` (plainto_tsquery) already treats `&`/`|` as plain terms; quotes
    // would be kept as literal characters by PostgREST (no unquoting).
    expect(filters?.title).toBe("plfts.a & b | c");
  });

  it("passes rule-filter operands literally on /api/v1/search/skills", async () => {
    await fetch(`${base}/api/v1/search/skills?q=example&domain=${encodeURIComponent("a,b")}&part=${encodeURIComponent("c.d")}`);
    const filters = lastFilters("skills");
    expect(filters?.domain).toBe("eq.A,B");
    expect(filters?.part).toBe("eq.C.D");
  });

  it("trims and strips control characters from an eq rule filter", async () => {
    await fetch(`${base}/api/v1/search/skills?q=example&make=${encodeURIComponent("  bosch\u0000n ") }`);
    expect(lastFilters("skills")?.make).toBe("eq.BOSCHN");
  });

  it("does not add a keyword filter in rule_only mode", async () => {
    await fetch(`${base}/api/v1/search/skills?q=example&layers=rule_only`);
    expect(lastFilters("skills")?.title).toBeUndefined();
  });
});
