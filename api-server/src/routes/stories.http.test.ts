import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn() }));
vi.mock("../lib/firestore-rest", () => ({
  createFirestoreDocument: store.create,
  queryFirestoreCollection: store.query,
  FirestoreRestError: class FirestoreRestError extends Error {
    constructor(public status: number, message: string) { super(message); }
  },
}));
vi.mock("../lib/firebase-auth", () => ({
  extractBearerToken(value?: string) {
    return value?.startsWith("Bearer ") ? value.slice(7) : null;
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const token = req.headers.authorization?.replace("Bearer ", "");
    if (!token) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: "verified-user", displayName: "Verified Author", email: "verified@example.test", photoURL: "https://images.example/avatar.png" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (req.headers.authorization === "Bearer verified-token") {
      req.auth = { uid: "verified-user", displayName: "Verified Author", email: "verified@example.test" };
    }
    next();
  },
}));

import router from "./stories";

let server: Server;
let baseUrl = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.resetAllMocks();
  store.query.mockResolvedValue([]);
  store.create.mockImplementation(async (_collection: string, id: string, data: Record<string, unknown>) => ({ id, data }));
});

describe("Firebase Stories routes", () => {
  it("lists public unexpired Stories with the indexed expiry filter", async () => {
    const response = await fetch(`${baseUrl}/api/stories`);
    expect(response.status).toBe(200);
    expect(store.query).toHaveBeenCalledTimes(1);
    const [collection, query, token] = store.query.mock.calls[0];
    expect(collection).toBe("stories");
    expect(query.where.compositeFilter.filters).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldFilter: expect.objectContaining({ field: { fieldPath: "isPublic" }, op: "EQUAL" }) }),
      expect.objectContaining({ fieldFilter: expect.objectContaining({ field: { fieldPath: "expiresAt" }, op: "GREATER_THAN" }) }),
    ]));
    expect(query.orderBy[0].field.fieldPath).toBe("expiresAt");
    expect(token).toBeUndefined();
  });

  it("publishes a Story with identity from Firebase Auth and a 24-hour expiry", async () => {
    const before = Date.now();
    const response = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ id: "story-1", type: "note", content: "A public Story", attachments: [] }),
    });
    expect(response.status).toBe(201);
    const [, , saved, token] = store.create.mock.calls[0];
    expect(saved).toMatchObject({
      authorId: "verified-user",
      userId: "verified-user",
      authorName: "Verified Author",
      authorAvatar: "https://images.example/avatar.png",
      isPublic: true,
      type: "note",
      content: "A public Story",
    });
    expect(saved.createdAt).toBeGreaterThanOrEqual(before);
    expect(saved.expiresAt - saved.createdAt).toBe(24 * 60 * 60 * 1000);
    expect(token).toBe("verified-token");
  });

  it("rejects a Story media URL belonging to another user or another Story", async () => {
    const response = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({
        id: "story-1", type: "note", content: "Cross-owner URL",
        attachments: [{
          id: "image-1", kind: "image",
          url: "https://firebasestorage.googleapis.com/v0/b/test/o/stories%2Fother-user%2Fstory-1%2Fimage-1?alt=media&token=test",
          createdAt: Date.now(),
        }],
      }),
    });
    expect(response.status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("rejects arbitrary public media URLs and non-HTTPS links", async () => {
    const media = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({
        id: "story-2", type: "note", content: "",
        attachments: [{ id: "image-2", kind: "image", url: "https://cdn.example/image.png", createdAt: Date.now() }],
      }),
    });
    expect(media.status).toBe(400);
    const link = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({
        id: "story-3", type: "note", content: "",
        attachments: [{ id: "link-3", kind: "link", url: "http://unsafe.example/", createdAt: Date.now() }],
      }),
    });
    expect(link.status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("rejects client-selected authorship fields", async () => {
    const response = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ id: "story-4", type: "note", content: "", attachments: [], authorId: "attacker" }),
    });
    expect(response.status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });
});
