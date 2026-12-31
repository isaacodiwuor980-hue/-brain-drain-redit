import express, { Router, type IRouter, type Request, type Response } from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { config } from "../lib/config";
import { filterBlockedAuthorRows } from "../lib/content-authorization";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { requireAuth, optionalAuth } from "../middleware/auth";
import { requireMappedIdentity, lookupMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
const BUCKET = "stories-media";
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const MAX_STORIES = 100;
const SIGNED_URL_SECONDS = 300;
const ALLOWED_MEDIA = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["application/pdf", "pdf"],
]);

/**
 * Verify the uploaded bytes match the declared media type. Content-Type is
 * client-controlled, so never persist an upload based on the header alone.
 */
export function hasValidStoryMediaSignature(bytes: Buffer, mimeType: string): boolean {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return false;
  switch (mimeType) {
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png":
      return bytes.length >= 8 &&
        bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/webp":
      return bytes.length >= 12 &&
        bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP";
    case "image/gif":
      return bytes.length >= 6 &&
        (bytes.toString("ascii", 0, 6) === "GIF87a" || bytes.toString("ascii", 0, 6) === "GIF89a");
    case "video/mp4":
      return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
    case "video/webm":
      return bytes.length >= 4 &&
        bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "application/pdf":
      return bytes.length >= 5 && bytes.toString("ascii", 0, 5) === "%PDF-";
    default:
      return false;
  }
}

const StoryAttachmentSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["image", "video", "file", "html", "link", "text"]),
  url: z.string().max(2048),
  name: z.string().max(160).optional(),
  mimeType: z.string().max(100).optional(),
  sizeBytes: z.number().int().nonnegative().max(MAX_MEDIA_BYTES).optional(),
  html: z.string().max(10_000).optional(),
  createdAt: z.number().int().nonnegative().optional(),
}).strict();

const CreateStorySchema = z.object({
  id: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/),
  type: z.enum(["note", "media"]),
  content: z.string().max(10_000).default(""),
  attachments: z.array(StoryAttachmentSchema).max(10).default([]),
  brainId: z.string().max(120).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict().refine((value) => value.content.trim().length > 0 || value.attachments.length > 0, {
  message: "A Story needs text or at least one attachment.",
});

type StoryAttachment = z.infer<typeof StoryAttachmentSchema>;
const SafeId = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);

function sendUnavailable(res: Response, status = 503) {
  res.status(status).json({ error: "Stories service unavailable", code: "STORIES_SERVICE_UNAVAILABLE" });
}

function postgresErrorCode(error: unknown): string | null {
  const { code } = parseSupabaseErrorBody(error);
  return code === "" ? null : code;
}

async function requireSharedStories(_req: Request, res: Response, next: () => void) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedStories) {
    res.status(404).json({ error: "Shared Stories are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!config.features.sharedStoriesEnabled) {
    res.status(404).json({ error: "Shared Stories are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    sendUnavailable(res);
    return;
  }
  try {
    const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.shared_stories_v1" },
    });
    if (flag?.enabled !== true) {
      res.status(404).json({ error: "Shared Stories are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  } catch {
    res.status(503).json({ error: "Stories feature status unavailable", code: "FEATURE_STATUS_UNAVAILABLE" });
  }
}

function storageHeaders(extra: Record<string, string> = {}) {
  return {
    apikey: config.supabase.serviceRoleKey,
    Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
    ...extra,
  };
}

export async function storageRequest(
  path: string,
  init: RequestInit,
  timeoutMs = 8_000,
): Promise<globalThis.Response> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new RangeError("Invalid Storage request timeout");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let activeResponse: globalThis.Response | null = null;
  try {
    const response = await fetch(
      `${config.supabase.url.replace(/\/+$/, "")}/storage/v1/${path.replace(/^\/+/, "")}`,
      { ...init, signal: controller.signal },
    );
    activeResponse = response;

    // Keep the deadline active through response-body consumption. Fetch only
    // resolving its headers does not mean the Storage request has completed.
    const body = await new Promise<ArrayBuffer>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        controller.signal.removeEventListener("abort", onAbort);
        callback();
      };
      const onAbort = () => {
        void activeResponse?.body?.cancel?.().catch(() => undefined);
        finish(() => reject(
          Object.assign(new Error("Storage request timed out"), { name: "AbortError" }),
        ));
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      if (controller.signal.aborted) {
        onAbort();
        return;
      }
      try {
        void response.arrayBuffer().then(
          (value) => finish(() => resolve(value)),
          (error: unknown) => finish(() => reject(error)),
        );
      } catch (error) {
        finish(() => reject(error));
      }
    });

    // Return a buffered response so callers can parse JSON after the timeout
    // is cleared without leaving an unread upstream response stream.
    return new Response(
      response.status === 204 || response.status === 205 ? null : body,
      {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      },
    );
  } finally {
    clearTimeout(timer);
  }
}

function safeObjectPath(ownerId: string, path: string): boolean {
  if (!path.startsWith(`${ownerId}/`) || path.length > 240) return false;
  const remainder = path.slice(ownerId.length + 1);
  return /^[0-9a-f-]{36}\.(jpg|png|webp|gif|mp4|webm|pdf)$/i.test(remainder);
}

async function signMediaPaths(paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths)];
  if (!unique.length) return new Map();
  const response = await storageRequest(`object/sign/${BUCKET}`, {
    method: "POST",
    headers: storageHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ expiresIn: SIGNED_URL_SECONDS, paths: unique }),
  });
  if (!response.ok) throw new Error("Could not create Story media URLs");
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error("Invalid Story media signing response");
  const result = new Map<string, string>();
  for (const item of payload) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.path !== "string") continue;
    const url = row.signedURL ?? row.signedUrl;
    if (typeof url !== "string") continue;
    const absolute = url.startsWith("http")
      ? url
      : `${config.supabase.url.replace(/\/+$/, "")}${url.startsWith("/storage/v1/") ? url : `/storage/v1${url.startsWith("/") ? url : `/${url}`}`}`;
    result.set(row.path, absolute);
  }
  if (result.size !== unique.length) throw new Error("Incomplete Story media signing result");
  return result;
}

async function deleteMediaPaths(paths: string[]) {
  const unique = [...new Set(paths)];
  if (!unique.length) return;
  const response = await storageRequest(`object/${BUCKET}`, {
    method: "DELETE",
    headers: storageHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ prefixes: unique }),
  });
  if (!response.ok) throw new Error("Could not delete Story media objects");
}

function publicLink(input: string): string | null {
  try {
    const url = new URL(input.trim());
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

async function mappedViewer(req: Request): Promise<string | null> {
  const subject = req.auth?.uid;
  if (!subject) return null;
  return lookupMappedIdentity(subject);
}

router.post(
  "/stories/media",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedStories,
  requireAuth,
  requireMappedIdentity,
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm", "application/pdf"],
    limit: MAX_MEDIA_BYTES,
  }),
  async (req, res) => {
    const mimeType = req.header("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const extension = ALLOWED_MEDIA.get(mimeType);
    const body = req.body;
    if (!extension || !Buffer.isBuffer(body) || body.length < 1 || body.length > MAX_MEDIA_BYTES || !hasValidStoryMediaSignature(body, mimeType)) {
      res.status(400).json({ error: "Choose a valid JPG, PNG, WebP, GIF, MP4, WebM or PDF file up to 10 MB.", code: "INVALID_STORY_MEDIA" });
      return;
    }

    const ownerId = req.mappedUserId!;
    const objectPath = `${ownerId}/${randomUUID()}.${extension}`;
    // Register the object before Storage upload so a process crash or an
    // abandoned composer cannot create an untracked orphan object.
    // The hourly outbox worker only sweeps registry entries older than 24h.
    try {
      await supabase.insert("story_media_upload_registry", {
        owner_id: ownerId,
        object_path: objectPath,
      });
    } catch {
      sendUnavailable(res);
      return;
    }

    // Copy into an ArrayBuffer-backed Uint8Array. Node Buffer's pooled
    // ArrayBufferLike type is not a Fetch BodyInit under TS 5.9.
    const uploadBody = Uint8Array.from(body);
    try {
      const response = await storageRequest(`object/${BUCKET}/${objectPath}`, {
        method: "POST",
        headers: storageHeaders({
          "Content-Type": mimeType,
          "Cache-Control": "3600",
          "x-upsert": "false",
        }),
        body: uploadBody,
      });
      if (!response.ok) {
        res.status(503).json({ error: "Story media upload failed", code: "STORY_MEDIA_UPLOAD_FAILED" });
        return;
      }
      res.status(201).json({ path: objectPath, mimeType, sizeBytes: body.length });
    } catch {
      sendUnavailable(res);
    }
  },
);

// Owner-scoped unpublished media removal remains available during the shared
// Story shutdown. It only queues an owner-checked outbox deletion.
router.delete(
  "/stories/media",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const paths = z.array(z.string().max(240)).min(1).max(10).safeParse(req.body?.paths);
    if (!paths.success || paths.data.some((path) => !safeObjectPath(req.mappedUserId!, path))) {
      res.status(400).json({ error: "Invalid Story media path", code: "INVALID_STORY_MEDIA_PATH" });
      return;
    }
    try {
      const queued = await supabase.rpc<unknown>("queue_unpublished_story_media_delete_v1", {
        p_owner_id: req.mappedUserId!,
        p_object_paths: paths.data,
      });
      const queuedRecord = queued && typeof queued === "object" && !Array.isArray(queued)
        ? queued as Record<string, unknown>
        : null;
      const queuedPaths = queuedRecord?.paths;
      if (
        !queuedRecord ||
        queuedRecord.queued !== paths.data.length ||
        !Array.isArray(queuedPaths) ||
        queuedPaths.length !== paths.data.length ||
        !queuedPaths.every((path: unknown) => typeof path === "string" && paths.data.includes(path))
      ) {
        sendUnavailable(res);
        return;
      }
      // Deletion is asynchronous and durable. Never remove a Storage object
      // directly from this route: a caller may have attached it to a Story.
      res.status(202).json({ queued: paths.data.length, deleted: 0 });
    } catch (error) {
      const code = postgresErrorCode(error);
      if (code === "23514") {
        res.status(409).json({
          error: "This media is already attached to a published Story and cannot be deleted separately.",
          code: "STORY_MEDIA_ALREADY_PUBLISHED",
        });
        return;
      }
      if (code === "P0002") {
        res.status(404).json({ error: "This unpublished Story upload is no longer available.", code: "STORY_MEDIA_UPLOAD_NOT_FOUND" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid Story media deletion request.", code: "INVALID_STORY_MEDIA_PATH" });
        return;
      }
      sendUnavailable(res);
    }
  },
);

router.post(
  "/internal/stories/cleanup",
  async (req, res) => {
    const secret = config.stories.cleanupSecret;
    const supplied = req.header("x-story-cleanup-secret") ?? "";
    // A scheduler secret is a bearer credential. Fail closed on short
    // values so a typo or human-readable phrase cannot protect destructive
    // Storage cleanup. Generate at least 32 random bytes.
    if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
      res.status(503).json({ error: "Story cleanup is not securely configured", code: "STORY_CLEANUP_NOT_CONFIGURED" });
      return;
    }
    const expectedBytes = Buffer.from(secret, "utf8");
    const suppliedBytes = Buffer.from(supplied, "utf8");
    if (expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
      res.status(401).json({ error: "Unauthorized", code: "UNAUTHORIZED" });
      return;
    }
    if (!supabase.isConfigured()) {
      sendUnavailable(res);
      return;
    }

    const now = new Date().toISOString();
    try {
      const expired = await supabase.rpc<Record<string, unknown>>(
        "enqueue_expired_story_media_cleanup_v1",
        { p_now: now, p_limit: 100 },
      );
      const orphans = await supabase.rpc<Record<string, unknown>>(
        "enqueue_orphan_story_media_cleanup_v1",
        {
          p_now: now,
          // Do not sweep an in-progress composer. Abandoned uploads older
          // than 24 hours are safe candidates for orphan cleanup.
          p_min_age_seconds: 86_400,
          p_limit: 100,
        },
      );
      if (!expired || typeof expired.processed !== "number" ||
          typeof expired.deletedStories !== "number" ||
          typeof expired.queuedMedia !== "number" ||
          typeof expired.skippedInvalidStories !== "number" ||
          typeof expired.hasMore !== "boolean" ||
          !orphans || typeof orphans.queuedMedia !== "number" ||
          typeof orphans.attachedUploadsCleared !== "number" ||
          typeof orphans.skippedInvalidUploads !== "number" ||
          typeof orphans.hasMore !== "boolean") {
        sendUnavailable(res);
        return;
      }

      // Claim a bounded set of jobs with five-minute leases. If this worker
      // crashes, another run may reclaim them after the lease expires.
      const claim = await supabase.rpc<Record<string, unknown>>(
        "claim_story_media_cleanup_jobs_v1",
        { p_now: now, p_limit: 100 },
      );
      if (!claim || !Array.isArray(claim.jobs) || typeof claim.hasMore !== "boolean") {
        sendUnavailable(res);
        return;
      }

      let deletedMedia = 0;
      let failedMedia = 0;
      let completedJobs = 0;
      const jobs = claim.jobs as Array<{
        job_id: string;
        story_id: string;
        owner_id: string;
        object_path: string;
        attempts: number;
        claim_token: string;
      }>;

      const validJobs: typeof jobs = [];
      for (const job of jobs) {
        const validJobId = typeof job.job_id === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(job.job_id);
        const validClaimToken = typeof job.claim_token === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(job.claim_token);
        if (!validJobId || !validClaimToken || !safeObjectPath(job.owner_id, job.object_path)) {
          if (validJobId && validClaimToken) {
            await supabase.rpc("fail_story_media_cleanup_job_v1", {
              p_job_id: job.job_id,
              p_claim_token: job.claim_token,
              p_error_code: "INVALID_OBJECT_PATH",
            }).catch(() => undefined);
          }
          failedMedia += 1;
          continue;
        }
        validJobs.push(job);
      }

      // The claim RPC leases at most 100 rows for five minutes. Delete the
      // validated object paths in one Storage request instead of issuing up
      // to 100 sequential network round trips that could outlive the lease.
      if (validJobs.length > 0) {
        let storageDeleteFailed = false;
        try {
          await deleteMediaPaths(validJobs.map((job) => job.object_path));
        } catch {
          storageDeleteFailed = true;
          await Promise.all(validJobs.map((job) =>
            supabase.rpc("fail_story_media_cleanup_job_v1", {
              p_job_id: job.job_id,
              p_claim_token: job.claim_token,
              p_error_code: "STORAGE_DELETE_FAILED",
            }).catch(() => undefined),
          ));
          failedMedia += validJobs.length;
        }

        if (!storageDeleteFailed) {
          for (const job of validJobs) {
            try {
              const completed = await supabase.rpc<boolean>("complete_story_media_cleanup_job_v1", {
                p_job_id: job.job_id,
                p_claim_token: job.claim_token,
              });
              if (completed !== true) throw new Error("Story cleanup lease completion was not confirmed");
              deletedMedia += 1;
              completedJobs += 1;
            } catch {
              await supabase.rpc("fail_story_media_cleanup_job_v1", {
                p_job_id: job.job_id,
                p_claim_token: job.claim_token,
                p_error_code: "STORAGE_DELETE_FAILED",
              }).catch(() => undefined);
              failedMedia += 1;
            }
          }
        }
      }

      res.json({
        processed: expired.processed,
        deletedStories: expired.deletedStories,
        queuedMedia: expired.queuedMedia,
        queuedOrphanMedia: orphans.queuedMedia,
        attachedUploadsCleared: orphans.attachedUploadsCleared,
        skippedInvalidStories: expired.skippedInvalidStories,
        skippedInvalidUploads: orphans.skippedInvalidUploads,
        claimedJobs: jobs.length,
        completedJobs,
        deletedMedia,
        failedMedia,
        hasMore: expired.hasMore || orphans.hasMore || claim.hasMore,
      });
    } catch {
      sendUnavailable(res);
    }
  },
);

router.get(
  "/stories",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedStories,
  optionalAuth,
  async (req, res) => {
    try {
      const now = new Date().toISOString();
      const rows = await supabase.get<{
        id: string;
        user_id: string;
        author_name: string;
        author_avatar: string | null;
        story_type: "note" | "media";
        content: string;
        attachments: StoryAttachment[];
        brain_id: string | null;
        created_at: string;
        expires_at: string;
        visibility: string;
      }>("stories", {
        select: "id,user_id,author_name,author_avatar,story_type,content,attachments,brain_id,created_at,expires_at,visibility",
        filters: { visibility: "eq.public", expires_at: `gt.${now}` },
        order: { column: "created_at", ascending: false },
        limit: MAX_STORIES,
      });

      // Do not trust the upstream filter alone. Missing visibility, malformed
      // dates, private rows, expired rows, and blocked authors are omitted.
      const publicRows = rows.filter((row) =>
        row.visibility === "public" &&
        typeof row.expires_at === "string" &&
        Number.isFinite(Date.parse(row.expires_at)) &&
        Date.parse(row.expires_at) > Date.parse(now));

      const viewerId = req.auth?.uid ? await mappedViewer(req) : null;
      if (req.auth?.uid && !viewerId) {
        sendUnavailable(res);
        return;
      }

      // One Story with a bad stored path is left out; it used to take every
      // Story down with it.
      const visibleRows = (await filterBlockedAuthorRows(viewerId, publicRows)).filter((row) =>
        (row.attachments ?? []).every((attachment) =>
          !["image", "video", "file"].includes(attachment.kind) || safeObjectPath(row.user_id, attachment.url)));
      const ids = visibleRows.map((row) => row.id);
      let viewed = new Set<string>();
      if (viewerId && ids.length) {
        const viewRows = await supabase.get<{ story_id: string }>("story_views", {
          select: "story_id",
          filters: { viewer_id: `eq.${viewerId}`, story_id: `in.(${ids.map((id) => `"${id}"`).join(",")})` },
          limit: ids.length,
        });
        viewed = new Set(viewRows.map((row) => row.story_id));
      }

      // Brain privacy can change after a Story was published. Re-check the
      // current public state before returning any Brain reference. If this
      // optional lookup is unavailable, fail closed by omitting all Brain IDs
      // while keeping the public Story content readable.
      const brainIds = [...new Set(visibleRows
        .map((row) => row.brain_id)
        .filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(id)))];
      let publicBrainIds = new Set<string>();
      if (brainIds.length) {
        try {
          const publicBrains = await supabase.get<{ id: string; is_public: boolean }>("brains", {
            select: "id,is_public",
            filters: { id: `in.(${brainIds.map((id) => `"${id}"`).join(",")})` },
            limit: brainIds.length,
          });
          publicBrainIds = new Set(publicBrains
            .filter((brain) => brain.is_public === true)
            .map((brain) => brain.id));
        } catch {
          // Private or missing Brain references are not disclosed on lookup failure.
          publicBrainIds.clear();
        }
      }

      const mediaPaths: string[] = [];
      for (const row of visibleRows) {
        for (const attachment of row.attachments ?? []) {
          if (["image", "video", "file"].includes(attachment.kind)) {
            mediaPaths.push(attachment.url);
          }
        }
      }
      const signed = await signMediaPaths(mediaPaths);
      const stories = visibleRows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        authorName: row.author_name,
        authorAvatar: row.author_avatar ?? undefined,
        type: row.story_type,
        content: row.content,
        attachments: (row.attachments ?? []).map((attachment) => ({
          ...attachment,
          url: ["image", "video", "file"].includes(attachment.kind)
            ? signed.get(attachment.url)!
            : attachment.url,
        })),
        brainId: row.brain_id && publicBrainIds.has(row.brain_id) ? row.brain_id : undefined,
        createdAt: new Date(row.created_at).getTime(),
        expiresAt: new Date(row.expires_at).getTime(),
        isViewed: viewed.has(row.id),
        isOwn: Boolean(viewerId && viewerId === row.user_id),
        deliveryState: "shared" as const,
      }));
      res.json({ stories, source: "supabase" });
    } catch {
      sendUnavailable(res);
    }
  },
);

router.post(
  "/stories",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedStories,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const parsed = CreateStorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid Story", code: "INVALID_STORY" });
      return;
    }
    const input = parsed.data;
    const ownerId = req.mappedUserId!;

    const paths: string[] = [];
    const attachments: StoryAttachment[] = [];
    for (const attachment of input.attachments) {
      if (["image", "video", "file"].includes(attachment.kind)) {
        if (!safeObjectPath(ownerId, attachment.url)) {
          res.status(400).json({ error: "Story media must be uploaded by the active account first.", code: "STORY_MEDIA_OWNERSHIP_REQUIRED" });
          return;
        }
        paths.push(attachment.url);
        attachments.push(attachment);
      } else if (attachment.kind === "link") {
        const safe = publicLink(attachment.url);
        if (!safe) {
          res.status(400).json({ error: "Invalid Story link.", code: "INVALID_STORY_LINK" });
          return;
        }
        attachments.push({ ...attachment, url: safe });
      } else {
        if (attachment.url.startsWith("data:") || attachment.url.startsWith("javascript:")) {
          res.status(400).json({ error: "Inline active content is not supported in shared Stories.", code: "INVALID_STORY_ATTACHMENT" });
          return;
        }
        attachments.push(attachment);
      }
    }

    let brainId: string | null = null;
    if (input.brainId) {
      try {
        const brain = await supabase.getOne<{ id: string }>("brains", {
          select: "id",
          filters: { id: `eq.${input.brainId}`, is_public: "eq.true" },
        });
        if (!brain) {
          res.status(403).json({ error: "Only public Brains can be attached to a shared Story.", code: "BRAIN_NOT_PUBLIC" });
          return;
        }
        brainId = brain.id;
      } catch {
        sendUnavailable(res);
        return;
      }
    }

    try {
      const profile = await supabase.getOne<{ display_name: string | null; avatar_url: string | null }>("profiles", {
        select: "display_name,avatar_url",
        filters: { id: `eq.${ownerId}` },
      });
      const authorName = (profile?.display_name?.trim() || "Member").slice(0, 80);

      // Story insertion and upload-registry consumption must be one database
      // transaction. A separate REST insert can race the orphan sweeper and
      // publish a Story whose media has already been queued for deletion.
      const saved = await supabase.rpc<Record<string, unknown>>(
        "create_shared_story_with_registered_uploads_v1",
        {
          p_story_id: input.id,
          p_owner_id: ownerId,
          p_author_name: authorName,
          p_author_avatar: profile?.avatar_url ?? null,
          p_story_type: input.type,
          p_content: input.content,
          p_attachments: attachments,
          p_brain_id: brainId,
        },
      );

      const createdAt = typeof saved?.created_at === "string" ? Date.parse(saved.created_at) : NaN;
      const expiresAt = typeof saved?.expires_at === "string" ? Date.parse(saved.expires_at) : NaN;
      const persistedAttachments = Array.isArray(saved?.attachments)
        ? saved.attachments as StoryAttachment[]
        : null;
      if (
        !saved ||
        saved.id !== input.id ||
        saved.user_id !== ownerId ||
        typeof saved.author_name !== "string" ||
        typeof saved.story_type !== "string" ||
        (saved.story_type !== "note" && saved.story_type !== "media") ||
        typeof saved.content !== "string" ||
        !persistedAttachments ||
        !Number.isFinite(createdAt) ||
        !Number.isFinite(expiresAt) ||
        typeof saved.replayed !== "boolean"
      ) {
        sendUnavailable(res);
        return;
      }

      const signed = await signMediaPaths(paths);
      const response = {
        id: saved.id,
        userId: ownerId,
        authorName: saved.author_name,
        authorAvatar: typeof saved.author_avatar === "string" ? saved.author_avatar : undefined,
        type: saved.story_type,
        content: saved.content,
        attachments: persistedAttachments.map((attachment) => ({
          ...attachment,
          url: signed.get(attachment.url) ?? attachment.url,
        })),
        brainId: typeof saved.brain_id === "string" ? saved.brain_id : undefined,
        createdAt,
        expiresAt,
        isViewed: false,
        isOwn: true,
        deliveryState: "shared" as const,
      };
      res.status(saved.replayed ? 200 : 201).json({ story: response });
    } catch (error) {
      const code = postgresErrorCode(error);
      if (code === "23514") {
        res.status(409).json({
          error: "One or more Story uploads are no longer available. Upload them again before publishing.",
          code: "STORY_MEDIA_UPLOAD_EXPIRED",
        });
        return;
      }
      if (code === "23505") {
        res.status(409).json({ error: "This Story ID is already used by another publication.", code: "STORY_ID_CONFLICT" });
        return;
      }
      if (code === "40001") {
        res.status(409).json({ error: "Story publication changed concurrently. Refresh and retry.", code: "STORY_PUBLICATION_CONFLICT" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid Story publication.", code: "INVALID_STORY" });
        return;
      }
      // A committed Story may still need a refresh if signing its media URLs
      // fails. The stable ID and replay-safe RPC prevent duplicate publication.
      sendUnavailable(res);
    }
  },
);

router.post(
  "/stories/:id/view",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedStories,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const id = SafeId.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "Invalid Story ID", code: "INVALID_STORY_ID" });
      return;
    }
    try {
      await supabase.rpc("mark_story_view_v1", {
        p_story_id: id.data,
        p_viewer_id: req.mappedUserId,
      });
      res.json({ storyId: id.data, viewed: true });
    } catch (error) {
      if (error instanceof SupabaseError && error.status === 400) {
        res.status(404).json({ error: "Story unavailable", code: "STORY_UNAVAILABLE" });
        return;
      }
      sendUnavailable(res);
    }
  },
);

// Owner-authorized Story erasure must remain available while shared Story
// publication and reads are disabled. The RPC validates ownership atomically.
router.delete(
  "/stories/:id",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const id = SafeId.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "Invalid Story ID", code: "INVALID_STORY_ID" });
      return;
    }
    try {
      const result = await supabase.rpc<unknown>("delete_story_with_media_cleanup_v1", {
        p_story_id: id.data,
        p_owner_id: req.mappedUserId!,
      });
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        sendUnavailable(res);
        return;
      }
      const payload = result as Record<string, unknown>;
      if (payload.deleted === false) {
        res.status(404).json({ error: "Story not found", code: "STORY_NOT_FOUND" });
        return;
      }
      if (payload.deleted !== true ||
          typeof payload.queuedMedia !== "number" ||
          !Number.isSafeInteger(payload.queuedMedia) ||
          payload.queuedMedia < 0) {
        sendUnavailable(res);
        return;
      }
      // Storage deletion is deliberately handled by the durable outbox worker.
      res.json({ deleted: true, queuedMedia: payload.queuedMedia });
    } catch {
      sendUnavailable(res);
    }
  },
);

export default router;
