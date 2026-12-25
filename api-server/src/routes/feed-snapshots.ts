/**
 * Persisted chronological candidate snapshots.
 *
 * This is transport/integration scaffolding, NOT the completed TSRG ranker:
 * the current source intentionally puts all eligible candidates in one
 * internal bucket, preserves the SQL's chronological order, and advertises
 * that mode in the response. Rising velocity, exposure-qualified fairness,
 * Discovery eligibility and their evidence are not fabricated here.
 *
 * Both a source-owned release interlock and a runtime flag default to off.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { config } from "../lib/config";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { supabase } from "../lib/supabase";
import {
  signTsrgSnapshotCursor,
  TsrgSnapshotCursorError,
  verifyTsrgSnapshotCursor,
} from "../lib/tsrg-snapshot-cursor";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();
const MAX_CANDIDATES = 200;
const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
const SCORER_VERSION = "chronological_candidate_snapshot_v1";
const ALLOCATOR_VERSION = "single_bucket_top_transport_v1";

const RequestSchema = z.object({
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(2048).optional(),
}).strict();

// Candidate rows are reduced to identifiers; unexpected database fields are stripped.
const CandidateSchema = z.object({
  id: z.string().min(1).max(120),
});

const CandidateListSchema = z.array(CandidateSchema).max(MAX_CANDIDATES);
const ExistingSnapshotSchema = z.string().uuid().nullable();

// This is the exact public projection returned by read_tsrg_feed_snapshot_page_v1.
// Strict objects prevent a future RPC projection change from leaking internal fields.
const SnapshotPageSchema = z.object({
  snapshotId: z.string().uuid(),
  expiresAt: z.string().datetime({ offset: true }),
  items: z.array(z.object({
    position: z.number().int().min(0).max(MAX_CANDIDATES - 1),
    bucket: z.enum(["top", "rising", "fairness", "discovery"]),
    id: z.string().min(1).max(120),
    userId: z.string().uuid(),
    topicId: z.string().min(1),
    content: z.string(),
    tags: z.array(z.string()).nullable(),
    postType: z.string(),
    event: z.unknown(),
    mediaUrls: z.array(z.string()).nullable(),
    brainId: z.string().min(1).nullable(),
    repostCount: z.number().int().nonnegative(),
    createdAt: z.string().datetime({ offset: true }),
    commentCount: z.number().int().nonnegative(),
    topicName: z.string().nullable(),
    authorDisplayName: z.string().nullable(),
    authorAvatarUrl: z.string().nullable(),
  }).strict()).max(MAX_CANDIDATES),
  nextPosition: z.number().int().min(-1).max(MAX_CANDIDATES - 1),
  hasMore: z.boolean(),
}).strict().superRefine((page, context) => {
  if (page.items.some((item, index) =>
    (index > 0 && page.items[index - 1].position >= item.position) ||
    item.position > page.nextPosition
  )) {
    context.addIssue({
      code: "custom",
      message: "Snapshot items must be strictly ordered before the scan cursor",
    });
  }
  if (page.hasMore && (page.nextPosition < 0 || page.nextPosition >= MAX_CANDIDATES - 1)) {
    context.addIssue({
      code: "custom",
      message: "Snapshot continuation cursor is outside the candidate window",
    });
  }
});

interface RequestAuth {
  uid: string;
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const record = error as { code?: unknown; body?: unknown };
  if (typeof record.code === "string") return record.code;
  const fromSupabase = parseSupabaseErrorBody(error).code;
  if (fromSupabase) return fromSupabase;
  if (typeof record.body === "string") {
    try {
      const body = JSON.parse(record.body) as { code?: unknown };
      return typeof body.code === "string" ? body.code : "";
    } catch {
      return "";
    }
  }
  if (record.body && typeof record.body === "object" && !Array.isArray(record.body) && "code" in record.body) {
    const code = (record.body as { code?: unknown }).code;
    return typeof code === "string" ? code : "";
  }
  return "";
}

function noStore(_req: Request, res: Response, next: NextFunction): void {
  // Set before authentication so even 401/403 responses are never cacheable.
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Authorization");
  next();
}

function failClosed(_req: Request, res: Response, next: NextFunction): void {
  if (!CONTENT_RELEASE_GATES.tsrgCandidateSnapshots || !config.features.tsrgSnapshotCandidatesEnabled) {
    res.status(404).json({ error: "Persisted candidate snapshots are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Snapshot storage is unavailable", code: "SNAPSHOT_BACKEND_UNAVAILABLE" });
    return;
  }
  if (config.tsrg.cursorSecret.length < 32) {
    res.status(503).json({ error: "Snapshot cursor signing is not configured", code: "SNAPSHOT_CURSOR_UNAVAILABLE" });
    return;
  }
  next();
}

router.post(
  "/feed/snapshots/candidates-v1",
  noStore,
  requireAuth,
  failClosed,
  requireServerFeature("tsrg_snapshot_v1"),
  async (req, res) => {
    const parsed = RequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid snapshot request", code: "SNAPSHOT_REQUEST_INVALID" });
      return;
    }

    const viewerId = (req.auth as RequestAuth | undefined)?.uid;
    if (!viewerId || !z.string().uuid().safeParse(viewerId).success) {
      res.status(401).json({ error: "A verified Supabase Auth session is required", code: "AUTH_REQUIRED" });
      return;
    }

    const secret = config.tsrg.cursorSecret;
    const limit = parsed.data.limit;
    let snapshotId: string;
    let afterPosition = -1;

    try {
      if (parsed.data.cursor) {
        const verified = verifyTsrgSnapshotCursor(parsed.data.cursor, secret, viewerId);
        snapshotId = verified.snapshotId;
        afterPosition = verified.afterPosition;
      } else {
        const idempotencyKey = req.get("Idempotency-Key") ?? "";
        if (!z.string().uuid().safeParse(idempotencyKey).success) {
          res.status(400).json({
            error: "A UUID Idempotency-Key header is required when creating a snapshot",
            code: "IDEMPOTENCY_KEY_REQUIRED",
          });
          return;
        }

        // Resolve retries before recomputing candidates. The original snapshot
        // is the idempotent result even if the live candidate set has changed.
        const existing = await supabase.rpc<unknown>("find_tsrg_feed_snapshot_v1", {
          p_viewer_id: viewerId,
          p_request_id: idempotencyKey,
        });
        const parsedExisting = ExistingSnapshotSchema.safeParse(existing);
        if (!parsedExisting.success) {
          res.status(503).json({ error: "Snapshot lookup returned an invalid response", code: "SNAPSHOT_LOOKUP_UNCONFIRMED" });
          return;
        }

        if (parsedExisting.data) {
          snapshotId = parsedExisting.data;
        } else {
          const candidates = await supabase.rpc<unknown>("get_tsrg_feed_candidates_v1", {
            p_viewer_id: viewerId,
            p_topic_id: null,
            p_after_created_at: null,
            p_after_id: null,
            p_limit: MAX_CANDIDATES,
          });
          const parsedCandidates = CandidateListSchema.safeParse(candidates);
          if (!parsedCandidates.success) {
            res.status(503).json({ error: "Candidate source returned an invalid response", code: "CANDIDATE_SOURCE_INVALID" });
            return;
          }

          const ids = parsedCandidates.data.map((candidate) => candidate.id);
          if (new Set(ids).size !== ids.length) {
            res.status(503).json({ error: "Candidate source returned duplicate IDs", code: "CANDIDATE_SOURCE_INVALID" });
            return;
          }

          // The candidate RPC's order is deterministic chronological order.
          // "top" is only the currently supported transport bucket here, not a
          // claim that the candidate has been scored as high quality/popular.
          const items = ids.map((post_id, position) => ({
            position,
            post_id,
            bucket: "top" as const,
          }));
          const expiresAt = new Date(Date.now() + SNAPSHOT_TTL_MS).toISOString();
          let created: unknown;
          try {
            created = await supabase.rpc<unknown>("create_tsrg_feed_snapshot_v1", {
              p_viewer_id: viewerId,
              p_request_id: idempotencyKey,
              p_scorer_version: SCORER_VERSION,
              p_allocator_version: ALLOCATOR_VERSION,
              p_seed: 0,
              p_expires_at: expiresAt,
              p_items: items,
            });
          } catch (createError) {
            // Another request may have won the same-key race after our first
            // lookup. Recover its committed snapshot rather than making the
            // client abandon an idempotency key whose write already succeeded.
            if (errorCode(createError) !== "23505") throw createError;
            const racedSnapshot = await supabase.rpc<unknown>("find_tsrg_feed_snapshot_v1", {
              p_viewer_id: viewerId,
              p_request_id: idempotencyKey,
            });
            const parsedRacedSnapshot = ExistingSnapshotSchema.safeParse(racedSnapshot);
            if (!parsedRacedSnapshot.success || !parsedRacedSnapshot.data) throw createError;
            snapshotId = parsedRacedSnapshot.data;
            created = snapshotId;
          }
          if (typeof created !== "string" || !z.string().uuid().safeParse(created).success) {
            res.status(503).json({ error: "Snapshot creation could not be confirmed", code: "SNAPSHOT_CREATE_UNCONFIRMED" });
            return;
          }
          snapshotId = created;
        }
      }

      const rawPage = await supabase.rpc<unknown>("read_tsrg_feed_snapshot_page_v1", {
        p_viewer_id: viewerId,
        p_snapshot_id: snapshotId,
        p_after_position: afterPosition,
        p_limit: limit,
      });
      const pageResult = SnapshotPageSchema.safeParse(rawPage);
      if (!pageResult.success || pageResult.data.snapshotId !== snapshotId) {
        res.status(503).json({ error: "Snapshot page could not be confirmed", code: "SNAPSHOT_PAGE_UNCONFIRMED" });
        return;
      }

      const page = pageResult.data;
      const seenItemIds = new Set<string>();
      for (let i = 0; i < page.items.length; i += 1) {
        const item = page.items[i];
        if (
          seenItemIds.has(item.id) ||
          item.position <= afterPosition ||
          item.position > page.nextPosition ||
          (i > 0 && page.items[i - 1].position >= item.position)
        ) {
          res.status(503).json({ error: "Snapshot page ordering is invalid", code: "SNAPSHOT_PAGE_UNCONFIRMED" });
          return;
        }
        seenItemIds.add(item.id);
      }
      if (page.items.length > limit) {
        res.status(503).json({ error: "Snapshot page exceeded requested limit", code: "SNAPSHOT_PAGE_UNCONFIRMED" });
        return;
      }

      let nextCursor: string | null = null;
      if (page.hasMore) {
        if (page.nextPosition < 0 || page.nextPosition <= afterPosition) {
          res.status(503).json({ error: "Snapshot cursor position is invalid", code: "SNAPSHOT_PAGE_UNCONFIRMED" });
          return;
        }
        const expiresAtSec = Math.floor(Date.parse(page.expiresAt) / 1000);
        const nowSec = Math.floor(Date.now() / 1000);
        if (!Number.isSafeInteger(expiresAtSec) || expiresAtSec <= nowSec) {
          res.status(404).json({ error: "Snapshot not found", code: "SNAPSHOT_NOT_FOUND" });
          return;
        }
        nextCursor = signTsrgSnapshotCursor({
          snapshotId: page.snapshotId,
          afterPosition: page.nextPosition,
          expiresAt: expiresAtSec,
        }, secret, viewerId);
      }

      res.status(200).json({
        snapshotId: page.snapshotId,
        expiresAt: page.expiresAt,
        items: page.items,
        nextCursor,
        hasMore: page.hasMore,
        rankingMode: SCORER_VERSION,
        allocatorVersion: ALLOCATOR_VERSION,
      });
    } catch (error) {
      if (error instanceof TsrgSnapshotCursorError) {
        res.status(400).json({ error: "Invalid or expired feed cursor", code: "SNAPSHOT_CURSOR_INVALID" });
        return;
      }

      const code = errorCode(error);
      if (code === "23505") {
        res.status(409).json({ error: "Idempotency key conflicts with an earlier snapshot", code: "SNAPSHOT_IDEMPOTENCY_CONFLICT" });
        return;
      }
      if (code === "P0002" || code === "42501") {
        // Do not reveal whether a post or a snapshot belongs to another user.
        res.status(404).json({ error: "Snapshot not found", code: "SNAPSHOT_NOT_FOUND" });
        return;
      }
      res.status(503).json({ error: "Persisted snapshot storage is unavailable", code: "SNAPSHOT_BACKEND_UNAVAILABLE" });
    }
  },
);

export default router;
