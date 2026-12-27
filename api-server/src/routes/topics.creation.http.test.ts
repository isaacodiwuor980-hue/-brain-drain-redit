import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ insert: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "firebase-subject" };
    next();
  },
}));
import router from "./topics";

let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = "http://127.0.0.1:" + address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => { vi.clearAllMocks(); db.isConfigured.mockReturnValue(true); });

describe("topic creation authorization", () => {
  it("does not treat authentication alone as permission to create a global topic", async () => {
    const response = await fetch(base + "/api/topics", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "coding", name: "Coding", description: "example" }),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ error: "Topic creation is temporarily unavailable" });
    expect(db.insert).not.toHaveBeenCalled();
  });
});
