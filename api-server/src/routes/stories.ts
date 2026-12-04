import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { createFirestoreDocument, queryFirestoreCollection, FirestoreRestError } from "../lib/firestore-rest";
import { extractBearerToken } from "../lib/firebase-auth";
import { requireAuth, optionalAuth } from "../middleware/auth";

const router: IRouter = Router();
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;

function bearerToken(req: Request): string | undefined {
  return extractBearerToken(req.headers.authorization) ?? undefined;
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

const AttachmentSchema = z.object({
  id: z.string().min(1).max(120).regex(SAFE_ID),
  kind: z.enum(["image", "file", "html", "link", "text", "video"]),
  url: z.string().max(4096),
  name: z.string().max(255).optional(),
  mimeType: z.string().max(100).optional(),
  sizeBytes: z.number().int().nonnegative().max(25 * 1024 * 1024).optional(),
  html: z.string().max(10_000).optional(),
  createdAt: z.number().int().positive(),
}).strict();

const CreateStorySchema = z.object({
  id: z.string().min(1).max(120).regex(SAFE_ID),
  type: z.enum(["note", "media"]),
  content: z.string().max(2_000),
  mediaUrl: z.string().url().max(4096).optional(),
  mediaType: z.enum(["image", "video"]).optional(),
  attachments: z.array(AttachmentSchema).max(10),
}).strict();

interface StoryDocument extends Record<string, unknown> {
  authorId: string;
  userId: string;
  authorName: string;
  authorAvatar?: string;
  type: "note" | "media";
  content: string;
  mediaUrl?: string;
  mediaType?: "image" | "video";
  createdAt: number;
  expiresAt: number;
  isPublic: true;
  attachments: Array<z.infer<typeof AttachmentSchema>>;
}

function isPublicStoryMediaUrl(value: string, ownerId: string, storyId: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "firebasestorage.googleapis.com") return false;
    const objectMarker = "/o/";
    const markerIndex = url.pathname.indexOf(objectMarker);
    if (markerIndex < 0) return false;
    const objectPath = decodeURIComponent(url.pathname.slice(markerIndex + objectMarker.length));
    return objectPath.startsWith(`stories/${ownerId}/${storyId}/`);
  } catch {
    return false;
  }
}

function isSafeStoryLink(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function safeStory(id: string, data: Record<string, unknown>) {
  if (
    data.isPublic !== true ||
    typeof data.authorId !== "string" ||
    typeof data.authorName !== "string" ||
    (data.type !== "note" && data.type !== "media") ||
    typeof data.content !== "string" ||
    typeof data.createdAt !== "number" ||
    typeof data.expiresAt !== "number" ||
    data.expiresAt <= Date.now()
  ) return null;
  if (typeof data.mediaUrl === "string" && !isPublicStoryMediaUrl(data.mediaUrl, data.authorId, id)) return null;
  const attachments = Array.isArray(data.attachments) ? data.attachments.filter((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const attachment = item as Record<string, unknown>;
    return typeof attachment.id === "string"
      && typeof attachment.kind === "string"
      && ["image", "file", "html", "link", "text", "video"].includes(attachment.kind)
      && typeof attachment.url === "string"
      && attachment.url.length <= 4096
      && (attachment.kind === "link"
        ? isSafeStoryLink(attachment.url)
        : ["image", "file", "video"].includes(attachment.kind)
          ? isPublicStoryMediaUrl(attachment.url, data.authorId as string, id)
          : true);
  }) : [];
  return {
    id,
    userId: data.authorId,
    authorName: data.authorName,
    authorAvatar: typeof data.authorAvatar === "string" ? data.authorAvatar : undefined,
    type: data.type,
    content: data.content,
    mediaUrl: typeof data.mediaUrl === "string" ? data.mediaUrl : undefined,
    mediaType: data.mediaType === "video" ? "video" as const : data.mediaType === "image" ? "image" as const : undefined,
    createdAt: data.createdAt,
    expiresAt: data.expiresAt,
    isPublic: true as const,
    attachments,
    deliveryState: "shared" as const,
  };
}

router.get("/stories", optionalAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const now = Date.now();
  const structuredQuery = {
    where: {
      compositeFilter: {
        op: "AND",
        filters: [
          { fieldFilter: { field: { fieldPath: "isPublic" }, op: "EQUAL", value: { booleanValue: true } } },
          { fieldFilter: { field: { fieldPath: "expiresAt" }, op: "GREATER_THAN", value: { integerValue: String(now) } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: "expiresAt" }, direction: "ASCENDING" }],
    limit: 500,
  };
  try {
    const rows = await queryFirestoreCollection<StoryDocument>("stories", structuredQuery, bearerToken(req));
    const stories = rows.map((row) => safeStory(row.id, row.data))
      .filter((story): story is NonNullable<typeof story> => story !== null)
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ stories, source: "firebase" });
  } catch (error) {
    mapError(res, error, "Stories are temporarily unavailable");
  }
});

router.post("/stories", requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = CreateStorySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid story" }); return; }
  const user = req.auth;
  const token = bearerToken(req);
  if (!user?.uid || !token) { res.status(401).json({ error: "Authentication required" }); return; }

  // Only HTTPS links and this Firebase Storage project's own object URLs may
  // be persisted as public media. Other attachment content remains inline text.
  const storageHost = "firebasestorage.googleapis.com";
  for (const attachment of parsed.data.attachments) {
    if (attachment.kind === "link") {
      if (!attachment.url.startsWith("https://")) { res.status(400).json({ error: "Story links must use HTTPS" }); return; }
    } else if (["image", "file", "video"].includes(attachment.kind)) {
      try {
        const url = new URL(attachment.url);
        if (!isPublicStoryMediaUrl(attachment.url, user.uid, parsed.data.id) || url.hostname !== storageHost) {
          res.status(400).json({ error: "Media must use this application's Firebase Storage uploads" }); return;
        }
      } catch {
        res.status(400).json({ error: "Invalid story media URL" }); return;
      }
    }
  }

  if (parsed.data.mediaUrl && !isPublicStoryMediaUrl(parsed.data.mediaUrl, user.uid, parsed.data.id)) {
    res.status(400).json({ error: "Media must be uploaded to this Story's Firebase Storage folder." }); return;
  }
  const now = Date.now();
  const data: StoryDocument = {
    authorId: user.uid,
    userId: user.uid,
    authorName: (user.displayName || user.email?.split("@")[0] || "Member").trim().slice(0, 80) || "Member",
    ...(user.photoURL ? { authorAvatar: user.photoURL.slice(0, 2048) } : {}),
    type: parsed.data.type,
    content: parsed.data.content,
    ...(parsed.data.mediaUrl ? { mediaUrl: parsed.data.mediaUrl } : {}),
    ...(parsed.data.mediaType ? { mediaType: parsed.data.mediaType } : {}),
    createdAt: now,
    expiresAt: now + 24 * 60 * 60 * 1000,
    isPublic: true,
    attachments: parsed.data.attachments,
  };
  try {
    const created = await createFirestoreDocument<StoryDocument>("stories", parsed.data.id, data, token);
    const story = safeStory(created.id, created.data);
    if (!story) { res.status(502).json({ error: "Invalid story response" }); return; }
    res.status(201).json({ story });
  } catch (error) {
    mapError(res, error, "Could not publish story");
  }
});

export default router;
