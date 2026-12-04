import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { createFirestoreDocument, queryFirestoreCollection, FirestoreRestError } from "../lib/firestore-rest";
import { extractBearerToken } from "../lib/firebase-auth";
import { requireAuth, optionalAuth } from "../middleware/auth";
import { isFeedCursor, isFeedCursorTimestamp, type FeedCursor } from "../../../lib/feed-cursor";
import { config } from "../lib/config";

const router: IRouter = Router();
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const POST_TYPES = ["post", "question", "answer", "note"] as const;

const CreatePostSchema = z.object({
  id: z.string().min(1).max(120).regex(SAFE_ID),
  topicId: z.string().trim().min(1).max(80),
  content: z.string().trim().min(1).max(10_000),
  audience: z.literal("public"),
  title: z.string().trim().max(200).optional(),
  questionDetails: z.string().max(10_000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  postType: z.enum(POST_TYPES).default("post"),
  event: z.object({
    title: z.string().max(200),
    startsAt: z.number().int().positive(),
    endsAt: z.number().int().positive().optional(),
    location: z.string().max(200).optional(),
  }).strict().optional(),
  mediaUrls: z.array(z.string().url().max(2000).refine((value) => value.startsWith("https://"))).max(10).optional(),
  brainId: z.string().regex(SAFE_ID).optional(),
  createdAt: z.number().int().positive().optional(),
}).strict();

const FeedQuerySchema = z.object({
  mode: z.enum(["foryou", "following"]).default("foryou"),
  topic: z.string().trim().min(1).max(80).regex(SAFE_ID).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(500).default(0),
  cursorCreatedAt: z.string().refine(isFeedCursorTimestamp).optional(),
  cursorId: z.string().regex(SAFE_ID).optional(),
}).refine((value) =>
  (value.cursorCreatedAt === undefined) === (value.cursorId === undefined)
  && (value.cursorId === undefined || value.offset === 0)
);

interface FirestorePost extends Record<string, unknown> {
  authorId: string;
  authorName: string;
  userId: string;
  topicId: string;
  content: string;
  createdAt: number;
  isPublic: boolean;
  postType: string;
  tags: string[];
  mediaUrls: string[];
  commentCount: number;
  reactions: Record<string, number>;
}

function tokenFrom(req: Request): string | undefined {
  return req.auth ? extractBearerToken(req.headers.authorization) ?? undefined : undefined;
}

function safePost(id: string, data: Record<string, unknown>) {
  if (
    data.isPublic !== true || typeof data.authorId !== "string"
    || typeof data.authorName !== "string" || typeof data.topicId !== "string"
    || typeof data.content !== "string" || typeof data.createdAt !== "number"
  ) return null;
  const postType = POST_TYPES.includes(data.postType as typeof POST_TYPES[number]) ? data.postType : "post";
  return {
    id,
    userId: data.authorId,
    authorName: data.authorName,
    topicId: data.topicId,
    topicName: data.topicId,
    content: data.content,
    title: typeof data.title === "string" ? data.title : undefined,
    questionDetails: typeof data.questionDetails === "string" ? data.questionDetails : undefined,
    tags: Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === "string") : [],
    postType,
    event: data.event ?? undefined,
    mediaUrls: Array.isArray(data.mediaUrls) ? data.mediaUrls.filter((url): url is string => typeof url === "string") : [],
    reactions: { repost: 0 },
    commentCount: Number.isSafeInteger(data.commentCount) && Number(data.commentCount) >= 0 ? Number(data.commentCount) : 0,
    repostCount: 0,
    createdAt: data.createdAt,
    isSolved: data.isSolved === true,
  };
}

function mapError(res: Response, error: unknown, message: string) {
  if (error instanceof FirestoreRestError) {
    const status = error.status === 0 ? 503
      : error.status === 401 || error.status === 403 || error.status === 404 || error.status === 409 || error.status === 429
        ? error.status
        : error.status >= 500 ? 502 : 400;
    res.status(status).json({ error: message });
    return;
  }
  res.status(502).json({ error: message });
}

router.post("/posts", requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = CreatePostSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid post" }); return; }
  const user = req.auth;
  const token = tokenFrom(req);
  if (!user?.uid || !token) { res.status(401).json({ error: "Authentication required" }); return; }
  if (user.uid.length > 128 || !SAFE_ID.test(parsed.data.id)) { res.status(400).json({ error: "Invalid post identity" }); return; }

  const input = parsed.data;
  if (input.brainId) { res.status(503).json({ error: "Brain attachments are not available on the Firebase publishing path yet." }); return; }
  const authorName = (user.displayName || user.email?.split("@")[0] || "Member").trim().slice(0, 80) || "Member";
  const data: FirestorePost = {
    authorId: user.uid,
    authorName,
    userId: user.uid,
    topicId: input.topicId,
    content: input.content,
    createdAt: Date.now(),
    isPublic: true,
    postType: input.postType,
    tags: input.tags ?? [],
    mediaUrls: input.mediaUrls ?? [],
    commentCount: 0,
    reactions: {},
    ...(input.title ? { title: input.title } : {}),
    ...(input.questionDetails ? { questionDetails: input.questionDetails } : {}),
    ...(input.event ? { event: input.event } : {}),
  };

  try {
    const created = await createFirestoreDocument<FirestorePost>("posts", input.id, data, token);
    const post = safePost(created.id, created.data);
    if (!post) { res.status(502).json({ error: "Invalid post response" }); return; }
    res.status(201).json({ post });
  } catch (error) {
    mapError(res, error, "Could not publish post");
  }
});

router.get("/feed/following-v2", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({ error: "Following feed is unavailable until the follow graph is migrated to Firebase." });
});

router.get("/feed", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, optionalAuth, async (req, res) => {
  const parsed = FeedQuerySchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid feed query" }); return; }
  const { mode, topic, limit, offset, cursorId, cursorCreatedAt } = parsed.data;
  if (mode === "following") {
    res.status(503).json({ error: "Following feed is unavailable until the follow graph is migrated to Firebase." });
    return;
  }

  // Local-only / isolated Docker mode deliberately exercises the app without
  // external Firebase credentials. Production never silently falls back.
  if (config.localOnly) {
    res.json({ posts: [], hasMore: false, nextCursor: null, source: "local-only" });
    return;
  }

  const cursor: FeedCursor | null = cursorId && cursorCreatedAt ? { id: cursorId, createdAt: cursorCreatedAt } : null;
  const orderBy = [
    { field: { fieldPath: "createdAt" }, direction: "DESCENDING" },
    { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
  ];
  const filters: Record<string, unknown>[] = [
    { fieldFilter: { field: { fieldPath: "isPublic" }, op: "EQUAL", value: { booleanValue: true } } },
  ];
  if (topic) filters.push({ fieldFilter: { field: { fieldPath: "topicId" }, op: "EQUAL", value: { stringValue: topic } } });
  const where = filters.length === 1
    ? filters[0]
    : { compositeFilter: { op: "AND", filters } };
  const structuredQuery: Record<string, unknown> = {
    where,
    orderBy,
    limit: limit + 1,
    ...(offset > 0 ? { offset } : {}),
    ...(cursor ? {
      startAt: {
        before: false,
        values: [
          { integerValue: String(Date.parse(cursor.createdAt)) },
          { referenceValue: `projects/${config.firebase.projectId}/databases/${config.firebase.firestoreDatabaseId}/documents/posts/${cursor.id}` },
        ],
      },
    } : {}),
  };

  try {
    const rows = await queryFirestoreCollection<FirestorePost>("posts", structuredQuery, tokenFrom(req));
    const posts = rows.map((row) => safePost(row.id, row.data)).filter((post): post is NonNullable<typeof post> => post !== null);
    const page = posts.slice(0, limit);
    const hasMore = posts.length > limit;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? { id: last.id, createdAt: new Date(last.createdAt).toISOString() } : null;
    if (hasMore && !isFeedCursor(nextCursor)) throw new FirestoreRestError(502, "Invalid feed cursor");
    res.json({ posts: page, hasMore, nextCursor, source: "firebase" });
  } catch (error) {
    mapError(res, error, "Feed data source unavailable");
  }
});

export default router;
