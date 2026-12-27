import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const fixture = vi.hoisted(() => ({ get: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: fixture,
  SupabaseError: class extends Error { status = 502; body?: unknown; },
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
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  fixture.isConfigured.mockReturnValue(true);
});

describe("shared feed freshness release gate", () => {
  it("never serves stale or fresh post bodies while privacy approval is closed", async () => {
    const first = await fetch(`${base}/api/feed?topic=freshness-regression`);
    expect(first.status).toBe(404);
    expect(await first.json()).toEqual({
      error: "Shared feed is disabled",
      code: "FEATURE_DISABLED",
    });
    expect(first.headers.get("cache-control")).toBe("no-store");

    // A deletion or cache-state change cannot alter the closed-gate response.
    const second = await fetch(`${base}/api/feed?topic=freshness-regression`);
    expect(second.status).toBe(404);
    expect(await second.json()).toEqual({
      error: "Shared feed is disabled",
      code: "FEATURE_DISABLED",
    });
    expect(fixture.get).not.toHaveBeenCalled();
  });

  it("validates cursor pairs before reaching the shared-read gate", async () => {
    const response = await fetch(
      `${base}/api/feed?cursorCreatedAt=2026-12-08T09%3A00%3A00.000Z`,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid feed query" });
    expect(fixture.get).not.toHaveBeenCalled();
  });
});
