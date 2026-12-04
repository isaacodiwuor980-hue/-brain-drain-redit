import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "zod";
import { createFirestoreDocument, listFirestoreSubcollection, patchFirestoreDocument, FirestoreRestError } from "../lib/firestore-rest";
import { extractBearerToken } from "../lib/firebase-auth";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;

function validPostId(value: string): boolean {
  return SAFE_ID.test(value);
}

function bearerToken(req: Parameters<typeof extractBearerToken>[0] extends never ? never : import("express").Request): string {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw new FirestoreRestError(401, "Authentication required");
  return token;
}

function sendFirestoreError(res: import("express").Response, error: unknown, fallback: string) {
  if (error instanceof FirestoreRestError) {
    const status = error.status === 0 ? 503
      : error.status === 401 || error.status === 403 || error.status === 404 || error.status === 409 || error.status === 429
        ? error.status
        : error.status >= 500 ? 502 : 400;
    res.status(status).json({ error: fallback });
    return;
  }
  res.status(502).json({ error: fallback });
}

const CreateCommentSchema = z.object({
  content: z.string().trim().min(1).max(10_000),
  parentId: z.string().regex(SAFE_ID).nullable(),
}).strict();

const UpdateCommentSchema = z.object({
  content: z.string().trim().min(1).max(10_000).optional(),
  isDeleted: z.boolean().optional(),
}).strict().refine((value) => value.content !== undefined || value.isDeleted !== undefined);

interface CommentDocument extends Record<string, unknown> {
  postId: string;
  parentId: string | null;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: number;
  reactions: Record<string, number>;
  isConfidential: false;
  isDeleted: boolean;
  sourceLinks: number;
  editedAt?: number;
}

function safeComment(id: string, data: Record<string, unknown>) {
  if (
    data.isConfidential === true ||
    typeof data.postId !== "string" ||
    typeof data.authorId !== "string" ||
    typeof data.authorName !== "string" ||
    typeof data.content !== "string" ||
    typeof data.createdAt !== "number" ||
    (data.parentId !== null && typeof data.parentId !== "string")
  ) return null;
  return {
    ...data,
    id,
    postId: data.postId,
    parentId: data.parentId as string | null,
    authorId: data.authorId,
    authorName: data.authorName,
    content: data.content,
    createdAt: data.createdAt,
    localOwnerId: undefined,
    deliveryState: "shared" as const,
    reactions: {},
  };
}

router.get("/posts/:postId/comments", requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const postId = String(req.params.postId ?? "");
  if (!validPostId(postId)) { res.status(400).json({ error: "Invalid post ID" }); return; }
  try {
    const rows = await listFirestoreSubcollection<CommentDocument>(`posts/${postId}`, "comments", bearerToken(req), 500);
    const comments = rows.map((row) => safeComment(row.id, row.data)).filter((row): row is NonNullable<typeof row> => row !== null);
    res.json({ comments, source: "firestore" });
  } catch (error) {
    sendFirestoreError(res, error, "Comments are temporarily unavailable");
  }
});

router.post("/posts/:postId/comments", requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const postId = String(req.params.postId ?? "");
  if (!validPostId(postId)) { res.status(400).json({ error: "Invalid post ID" }); return; }
  const parsed = CreateCommentSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid comment" }); return; }
  const user = req.auth;
  if (!user?.uid) { res.status(401).json({ error: "Authentication required" }); return; }
  const content = parsed.data.content;
  const authorName = (user.displayName || user.email?.split("@")[0] || "Member").trim().slice(0, 80) || "Member";
  const commentId = randomUUID();
  const doc: CommentDocument = {
    postId,
    parentId: parsed.data.parentId,
    authorId: user.uid,
    authorName,
    content,
    createdAt: Date.now(),
    reactions: {},
    isConfidential: false,
    isDeleted: false,
    sourceLinks: (content.match(/https?:\/\/[^\s]+/gi) ?? []).length,
  };
  try {
    const created = await createFirestoreDocument<CommentDocument>(
      `posts/${postId}/comments`, commentId, doc, bearerToken(req),
    );
    const comment = safeComment(created.id, created.data);
    if (!comment) { res.status(502).json({ error: "Invalid comment response" }); return; }
    res.status(201).json({ comment });
  } catch (error) {
    sendFirestoreError(res, error, "Could not publish comment");
  }
});

router.patch("/posts/:postId/comments/:commentId", requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const postId = String(req.params.postId ?? "");
  const commentId = String(req.params.commentId ?? "");
  if (!validPostId(postId) || !validPostId(commentId)) { res.status(400).json({ error: "Invalid comment path" }); return; }
  const parsed = UpdateCommentSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid comment update" }); return; }
  const changes: Record<string, unknown> = {};
  if (parsed.data.content !== undefined) {
    changes.content = parsed.data.content;
    changes.editedAt = Date.now();
  }
  if (parsed.data.isDeleted !== undefined) changes.isDeleted = parsed.data.isDeleted;
  try {
    const updated = await patchFirestoreDocument(
      `posts/${postId}/comments/${commentId}`, changes, bearerToken(req),
    );
    const comment = safeComment(updated.id, updated.data);
    if (!comment) { res.status(502).json({ error: "Invalid comment response" }); return; }
    res.json({ comment });
  } catch (error) {
    sendFirestoreError(res, error, "Could not update comment");
  }
});

export default router;
