import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ get: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
  requireAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));
import router from "./feed";

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.resetAllMocks();
  db.isConfigured.mockReturnValue(true);
});

describe("feed cursor validation before the shared-read release gate", () => {
  it("rejects partial, malformed, injected and cursor-plus-offset requests before querying", async () => {
    const invalid: Array<Record<string, string>> = [
      { cursorId: "a" },
      { cursorCreatedAt: "2026-11-16T12:00:00Z" },
      { cursorCreatedAt: "2026-11-16T12:00:00Z", cursorId: 'bad"),or(true' },
      { cursorCreatedAt: '2026-11-16T12:00:00Z"),bad', cursorId: "a" },
      { cursorCreatedAt: "2026-11-16T12:00:00Z", cursorId: "a", offset: "1" },
    ];

    for (const params of invalid) {
      const response = await fetch(`${base}/api/feed?${new URLSearchParams(params)}`);
      expect(response.status).toBe(400);
    }
    expect(db.get).not.toHaveBeenCalled();
  });

  it("rejects a syntactically valid cursor before reading post content", async () => {
    const params = new URLSearchParams({
      limit: "2",
      cursorCreatedAt: "2026-11-16T12:00:00.123456+00:00",
      cursorId: "post-2",
    });
    const response = await fetch(`${base}/api/feed?${params}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    expect(db.get).not.toHaveBeenCalled();
  });
});
