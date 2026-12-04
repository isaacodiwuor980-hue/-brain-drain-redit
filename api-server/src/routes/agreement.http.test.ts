import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn(), remove: vi.fn() }));
vi.mock("../lib/firestore-rest", () => ({
  getFirestoreDocument: store.get,
  createFirestoreDocument: store.create,
  deleteFirestoreDocument: store.remove,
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
    if (req.headers.authorization !== "Bearer verified-token") {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.auth = { uid: "verified-user", displayName: "Verified User", email: "user@example.test" };
    next();
  },
}));

import { FirestoreRestError } from "../lib/firestore-rest";
import router from "./agreement";

let server: Server;
let baseUrl = "";
const postData = { isPublic: true, topicId: "circle-1" };
const commentData = { isDeleted: false, isConfidential: false };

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

function missingDocument() {
  return new FirestoreRestError(404, "not found");
}
function pathUrl(kind: "post" | "comment" = "post") {
  return kind === "post"
    ? `${baseUrl}/api/posts/post-1/agreement`
    : `${baseUrl}/api/posts/post-1/comments/comment-1/agreement`;
}
beforeEach(() => {
  vi.resetAllMocks();
  store.get.mockImplementation(async (path: string) => {
    if (path === "posts/post-1") return { id: "post-1", data: postData };
    if (path === "posts/post-1/comments/comment-1") return { id: "comment-1", data: commentData };
    throw missingDocument();
  });
  store.create.mockImplementation(async (collection: string, id: string, data: Record<string, unknown>) => ({ id, data }));
  store.remove.mockResolvedValue(undefined);
});

describe("Firebase weighted agreement routes", () => {
  it("stores a Life agreement with the trusted user and topic and the server-derived weight", async () => {
    const response = await fetch(pathUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ direction: "agree", tier: "life" }),
    });
    expect(response.status).toBe(201);
    const [collectionPath, documentId, saved, token] = store.create.mock.calls[0];
    expect(collectionPath).toBe("posts/post-1/reactions");
    expect(documentId).toBe("verified-user");
    expect(saved).toMatchObject({
      userId: "verified-user",
      targetType: "post",
      targetId: "post-1",
      postId: "post-1",
      topicId: "circle-1",
      direction: "agree",
      tier: "life",
      weight: 4,
    });
    expect(token).toBe("verified-token");
  });

  it("rejects changing an existing position until it is removed", async () => {
    store.get.mockImplementation(async (path: string) => {
      if (path === "posts/post-1") return { id: "post-1", data: postData };
      if (path.endsWith("/verified-user")) return {
        id: "verified-user",
        data: {
          userId: "verified-user", targetType: "post", targetId: "post-1",
          postId: "post-1", topicId: "circle-1", direction: "agree",
          tier: "house", weight: 3, createdAt: 100,
        },
      };
      throw missingDocument();
    });
    const response = await fetch(pathUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ direction: "disagree", tier: "life" }),
    });
    expect(response.status).toBe(409);
    expect(store.create).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("treats the same selection as idempotent without writing another vote", async () => {
    store.get.mockImplementation(async (path: string) => {
      if (path === "posts/post-1") return { id: "post-1", data: postData };
      if (path.endsWith("/verified-user")) return {
        id: "verified-user",
        data: {
          userId: "verified-user", targetType: "post", targetId: "post-1",
          postId: "post-1", topicId: "circle-1", direction: "agree",
          tier: "house", weight: 3, createdAt: 100,
        },
      };
      throw missingDocument();
    });
    const response = await fetch(pathUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ direction: "agree", tier: "house" }),
    });
    expect(response.status).toBe(200);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("returns only the caller's own selection and no aggregate fields", async () => {
    store.get.mockImplementation(async (path: string) => {
      if (path === "posts/post-1") return { id: "post-1", data: postData };
      if (path.endsWith("/verified-user")) return {
        id: "verified-user",
        data: {
          userId: "verified-user", targetType: "post", targetId: "post-1",
          postId: "post-1", topicId: "circle-1", direction: "disagree",
          tier: "lunch", weight: 2, createdAt: 100,
        },
      };
      throw missingDocument();
    });
    const response = await fetch(pathUrl(), { headers: { authorization: "Bearer verified-token" } });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.reaction).toMatchObject({ direction: "disagree", tier: "lunch", weight: 2 });
    expect(body).not.toHaveProperty("counts");
    expect(body).not.toHaveProperty("voters");
  });

  it("removes the existing position only as a separate operation", async () => {
    store.get.mockImplementation(async (path: string) => {
      if (path === "posts/post-1") return { id: "post-1", data: postData };
      if (path.endsWith("/verified-user")) return {
        id: "verified-user",
        data: {
          userId: "verified-user", targetType: "post", targetId: "post-1",
          postId: "post-1", topicId: "circle-1", direction: "agree",
          tier: "mouth", weight: 1, createdAt: 100,
        },
      };
      throw missingDocument();
    });
    const response = await fetch(pathUrl(), { method: "DELETE", headers: { authorization: "Bearer verified-token" } });
    expect(response.status).toBe(200);
    expect(store.remove).toHaveBeenCalledWith("posts/post-1/reactions/verified-user", "verified-token");
  });

  it("supports the same private selection path for comments", async () => {
    const response = await fetch(pathUrl("comment"), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ direction: "disagree", tier: "house" }),
    });
    expect(response.status).toBe(201);
    expect(store.create.mock.calls[0][0]).toBe("posts/post-1/comments/comment-1/reactions");
    expect(store.create.mock.calls[0][2]).toMatchObject({
      targetType: "comment",
      targetId: "comment-1",
      direction: "disagree",
      tier: "house",
      weight: 3,
    });
  });

  it("rejects unrecognized tiers and client-supplied user IDs", async () => {
    const invalidTier = await fetch(pathUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ direction: "agree", tier: "extreme" }),
    });
    const spoofedUser = await fetch(pathUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-token" },
      body: JSON.stringify({ direction: "agree", tier: "life", userId: "attacker" }),
    });
    expect(invalidTier.status).toBe(400);
    expect(spoofedUser.status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });
});
