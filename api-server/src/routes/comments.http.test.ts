import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("../lib/firestore-rest", () => ({
  createFirestoreDocument: store.create,
  listFirestoreSubcollection: store.list,
  patchFirestoreDocument: store.patch,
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

import router from "./comments";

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
  store.list.mockResolvedValue([]);
  store.create.mockImplementation(async (_collection: string, id: string, data: Record<string, unknown>) => ({ id, data }));
  store.patch.mockImplementation(async (_path: string, changes: Record<string, unknown>) => ({ id: "comment-1", data: {
    postId: "post-1", parentId: null, authorId: "verified-user", authorName: "Verified Author",
    content: "Hello", createdAt: 1, reactions: {}, isConfidential: false, isDeleted: false,
    sourceLinks: 0, ...changes,
  } }));
});

describe("Firebase comment routes", () => {
  it("lets anonymous visitors read comments on a public post without attaching an account token", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    expect(response.status).toBe(200);
    expect(store.list).toHaveBeenCalledWith("posts/post-1", "comments", undefined, 500);
  });

  it("creates a comment with identity and display name from verified Firebase claims", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ id: "comment-1", content: "A shared reply", parentId: null }),
    });
    expect(response.status).toBe(201);
    const [, , saved, token] = store.create.mock.calls[0];
    expect(saved).toMatchObject({
      authorId: "verified-user",
      authorName: "Verified Author",
      postId: "post-1",
      isConfidential: false,
    });
    expect(token).toBe("verified-token");
  });

  it("rejects client-supplied authorship or confidential fields", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ id: "comment-2", content: "Unsafe", parentId: null, authorId: "attacker" }),
    });
    expect(response.status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("updates only through the authenticated Firestore document path", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments/comment-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ content: "Edited" }),
    });
    expect(response.status).toBe(200);
    expect(store.patch).toHaveBeenCalledWith("posts/post-1/comments/comment-1", {
      content: "Edited", editedAt: expect.any(Number),
    }, "verified-token");
  });
});
