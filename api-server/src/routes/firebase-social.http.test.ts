import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({
  create: vi.fn(),
  query: vi.fn(),
}));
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
    req.auth = { uid: "verified-user", displayName: "Verified Author", email: "verified@example.test" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (req.headers.authorization === "Bearer verified-token") {
      req.auth = { uid: "verified-user", displayName: "Verified Author", email: "verified@example.test" };
    }
    next();
  },
}));

import router from "./firebase-social";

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
  store.create.mockImplementation(async (_collection: string, id: string, data: Record<string, unknown>) => ({ id, data }));
  store.query.mockResolvedValue([]);
});

describe("Firebase social routes", () => {
  it("creates a public Firestore post using the verified Firebase identity", async () => {
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({
        id: "post-1", topicId: "circle-1", content: "A useful post",
        title: "A title", audience: "public", postType: "question",
      }),
    });
    expect(response.status).toBe(201);
    const [, , saved] = store.create.mock.calls[0];
    expect(saved).toMatchObject({
      authorId: "verified-user",
      userId: "verified-user",
      authorName: "Verified Author",
      isPublic: true,
      topicId: "circle-1",
    });
    expect(saved.authorName).not.toBe("client-selected-author");
  });

  it("rejects a client-selected author field before Firestore writes", async () => {
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({
        id: "post-2", topicId: "circle-1", content: "A post",
        audience: "public", authorId: "attacker",
      }),
    });
    expect(response.status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("serves public posts with an explicit public-only query and no anonymous bearer token", async () => {
    store.query.mockResolvedValueOnce([
      { id: "public-1", data: {
        isPublic: true, authorId: "author-1", authorName: "Author",
        topicId: "circle-1", content: "Visible", createdAt: 100, postType: "post",
      } },
      { id: "hidden-1", data: {
        isPublic: false, authorId: "author-2", authorName: "Private",
        topicId: "circle-1", content: "Hidden", createdAt: 99, postType: "post",
      } },
    ]);
    const response = await fetch(`${baseUrl}/api/feed?limit=20`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.posts.map((post: { id: string }) => post.id)).toEqual(["public-1"]);
    expect(body.source).toBe("firebase");
    expect(store.query.mock.calls[0][0]).toBe("posts");
    expect(store.query.mock.calls[0][1].where.fieldFilter).toMatchObject({
      field: { fieldPath: "isPublic" }, op: "EQUAL", value: { booleanValue: true },
    });
    expect(store.query.mock.calls[0][2]).toBeUndefined();
  });

  it("uses topic filters and the verified token only for a verified session", async () => {
    const response = await fetch(`${baseUrl}/api/feed?topic=circle-1`, {
      headers: { authorization: "Bearer verified-token" },
    });
    expect(response.status).toBe(200);
    expect(store.query.mock.calls[0][2]).toBe("verified-token");
    expect(store.query.mock.calls[0][1].where.compositeFilter.op).toBe("AND");
  });

  it("keeps Following unavailable until Firebase follow ownership is implemented", async () => {
    const response = await fetch(`${baseUrl}/api/feed?mode=following`);
    expect(response.status).toBe(503);
    expect(store.query).not.toHaveBeenCalled();
  });
});
