import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ get: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class extends Error { status = 500; body?: unknown; },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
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
  db.isConfigured.mockReturnValue(true);
});

describe("shared feed privacy release gate", () => {
  it("blocks For You before reading posts, linked brains or reactions", async () => {
    const response = await fetch(`${base}/api/feed?topic=visibility-a`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Shared feed is disabled",
      code: "FEATURE_DISABLED",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(db.get).not.toHaveBeenCalled();
  });

  it("blocks Following before reading the follow graph or linked content", async () => {
    const response = await fetch(`${base}/api/feed?mode=following&topic=visibility-b`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Shared feed is disabled",
      code: "FEATURE_DISABLED",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(db.get).not.toHaveBeenCalled();
  });

  it("validates topic slugs before reaching the shared-read gate", async () => {
    const response = await fetch(`${base}/api/feed?topic=unsafe%2Cor%28id.not.is.null%29`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid feed query" });
    expect(db.get).not.toHaveBeenCalled();
  });
});
