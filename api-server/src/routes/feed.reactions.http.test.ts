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
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    const uid = req.headers.authorization?.replace("Bearer ", "");
    if (uid) req.auth = { uid } as express.Request["auth"];
    next();
  },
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

async function get(path: string, user?: string) {
  const response = await fetch(`${base}${path}`, {
    headers: user ? { authorization: `Bearer ${user}` } : {},
  });
  return { response, body: await response.json() };
}

describe("feed reaction privacy while shared reads are disabled", () => {
  it("returns no post, vote, repost or voter data to any caller", async () => {
    for (const user of ["alice", "bob", undefined]) {
      const { response, body } = await get("/api/feed?topic=reaction-privacy", user);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(body).toEqual({
        error: "Shared feed is disabled",
        code: "FEATURE_DISABLED",
      });
      expect(JSON.stringify(body)).not.toContain("alice");
      expect(JSON.stringify(body)).not.toContain("bob");
    }
    expect(db.get).not.toHaveBeenCalled();
  });

  it("blocks Following before accessing an identity graph or feed reactions", async () => {
    for (const user of ["alice", "bob", undefined]) {
      const { response, body } = await get("/api/feed?mode=following&topic=following-privacy", user);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(body).toMatchObject({ code: "FEATURE_DISABLED" });
    }
    expect(db.get).not.toHaveBeenCalled();
  });

  it("does not contact the upstream data source or expose its errors", async () => {
    db.get.mockRejectedValueOnce(new Error("private upstream details"));
    const { response, body } = await get("/api/feed?topic=upstream-error", "alice");
    expect(response.status).toBe(404);
    expect(body).toEqual({
      error: "Shared feed is disabled",
      code: "FEATURE_DISABLED",
    });
    expect(JSON.stringify(body)).not.toContain("private upstream details");
    expect(db.get).not.toHaveBeenCalled();
  });
});
