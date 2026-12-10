/**
 * Supabase-backed mentorship API.
 *
 * Reads are scoped to the verified Supabase Auth UUID.
 * Mutations use the atomic versioned lifecycle RPCs introduced by migration
 * 0058. Source-owned release approval, deployment configuration and the
 * database flag must all permit a mutation.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();
const UUID = z.string().uuid();
const RequestSchema = z.object({
  expertId: UUID,
  topicId: z.string().trim().min(1).max(80).optional(),
  goal: z.string().trim().max(2000).optional(),
  endsAt: z.string().datetime().optional(),
  operationId: UUID,
}).strict();
const TransitionSchema = z.object({
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  operationId: UUID,
  notes: z.string().max(2000).optional(),
}).strict();
const ActionSchema = z.enum(["accept", "start", "decline", "complete", "cancel"]);

interface MentorRow {
  id: string;
  expert_id: string;
  mentor_user_id: string;
  mentee_user_id: string;
  topic_id: string | null;
  status: "requested" | "accepted" | "active" | "completed" | "declined" | "cancelled";
  goal: string | null;
  started_at: string | null;
  ends_at: string | null;
  completed_at: string | null;
  completion_notes: string | null;
  created_at: string;
  revision: number;
  replayed?: boolean;
}

const BASE_SELECT = "id,expert_id,mentor_user_id,mentee_user_id,topic_id,status,goal,started_at,ends_at,completed_at,completion_notes,created_at";

async function mentorshipSelect(): Promise<string> {
  // Migration 0058 adds revision. Before its database flag exists/enables,
  // keep participant reads compatible with the pre-0058 schema. A true flag
  // is seeded by that same migration and proves the revision column was added.
  const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
    select: "enabled",
    filters: { name: "eq.mentorship_v1" },
  });
  return flag?.enabled === true ? BASE_SELECT + ",revision" : BASE_SELECT;
}

function withLegacyRevision(row: MentorRow): MentorRow {
  return { ...row, revision: Number.isSafeInteger(row.revision) && row.revision >= 0 ? row.revision : 0 };
}

function serialize(row: MentorRow) {
  return {
    id: row.id,
    expertId: row.expert_id,
    mentorUserId: row.mentor_user_id,
    menteeUserId: row.mentee_user_id,
    topicId: row.topic_id,
    status: row.status,
    goal: row.goal,
    startedAt: row.started_at,
    endsAt: row.ends_at,
    completedAt: row.completed_at,
    completionNotes: row.completion_notes,
    createdAt: row.created_at,
    revision: row.revision,
    replayed: row.replayed === true,
  };
}

function parseMentorRow(value: unknown): MentorRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" || !UUID.safeParse(row.id).success ||
    typeof row.expert_id !== "string" || !UUID.safeParse(row.expert_id).success ||
    typeof row.mentor_user_id !== "string" || !UUID.safeParse(row.mentor_user_id).success ||
    typeof row.mentee_user_id !== "string" || !UUID.safeParse(row.mentee_user_id).success ||
    !["requested", "accepted", "active", "completed", "declined", "cancelled"].includes(String(row.status)) ||
    typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 0 ||
    typeof row.created_at !== "string" ||
    !(row.topic_id === null || typeof row.topic_id === "string") ||
    !(row.goal === null || typeof row.goal === "string") ||
    !(row.started_at === null || typeof row.started_at === "string") ||
    !(row.ends_at === null || typeof row.ends_at === "string") ||
    !(row.completed_at === null || typeof row.completed_at === "string") ||
    !(row.completion_notes === null || typeof row.completion_notes === "string") ||
    (row.replayed !== undefined && typeof row.replayed !== "boolean")
  ) return null;
  return row as unknown as MentorRow;
}

function databaseErrorCode(error: unknown): { code: string; message: string } {
  if (!(error instanceof SupabaseError)) return { code: "", message: "" };
  if (typeof error.body !== "string") return { code: "", message: "" };
  try {
    const parsed = JSON.parse(error.body) as Record<string, unknown>;
    return {
      code: typeof parsed.code === "string" ? parsed.code : "",
      message: typeof parsed.message === "string" ? parsed.message : "",
    };
  } catch {
    return { code: "", message: "" };
  }
}

function handleMutationFailure(res: Response, error: unknown) {
  const { code } = databaseErrorCode(error);
  if (code === "40001") {
    res.status(409).json({ error: "Mentorship changed in another session. Refresh and retry.", code: "MENTORSHIP_REVISION_CONFLICT" });
    return;
  }
  if (code === "23514") {
    res.status(409).json({ error: "This mentorship transition is not allowed from its current state.", code: "MENTORSHIP_TRANSITION_CONFLICT" });
    return;
  }
  if (code === "23505") {
    res.status(409).json({ error: "An open mentorship already exists or this operation ID was already used.", code: "MENTORSHIP_OPERATION_CONFLICT" });
    return;
  }
  if (code === "42501") {
    res.status(403).json({ error: "You are not authorized to change this mentorship.", code: "MENTORSHIP_FORBIDDEN" });
    return;
  }
  if (code === "P0002") {
    res.status(404).json({ error: "Mentorship or verified expert unavailable.", code: "MENTORSHIP_UNAVAILABLE" });
    return;
  }
  if (code === "22023" || code === "23503") {
    res.status(400).json({ error: "Invalid mentorship request or topic.", code: "INVALID_MENTORSHIP_REQUEST" });
    return;
  }
  res.status(503).json({ error: "Mentorship service temporarily unavailable.", code: "MENTORSHIP_SERVICE_UNAVAILABLE" });
}

function requireMentorshipMutations(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.mentorship || !config.features.mentorshipEnabled) {
    res.status(404).json({ error: "Mentorship changes are disabled.", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("mentorship_v1")(req, res, next);
}

router.use(
  "/mentors",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
);

/** Return only the mapped caller's records as mentee. */
router.get("/mentors/me/mentee", async (req, res) => {
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Mentorship service unavailable." });
    return;
  }
  try {
    const rows = await supabase.get<MentorRow>("mentors", {
      select: await mentorshipSelect(),
      filters: { mentee_user_id: `eq.${req.mappedUserId!}` },
      order: { column: "created_at", ascending: false },
      limit: 101,
    });
    if (rows.length > 100 || rows.some(row =>
      typeof row.mentee_user_id !== "string" ||
      row.mentee_user_id.toLowerCase() !== req.mappedUserId!.toLowerCase()
    )) {
      res.status(503).json({ error: "Mentorship list unavailable." });
      return;
    }
    const serialized = rows.map(row => parseMentorRow(withLegacyRevision(row)));
    if (serialized.some(row => row === null)) {
      res.status(503).json({ error: "Mentorship list unavailable." });
      return;
    }
    res.json({ mentorships: serialized.map(row => serialize(row!)), source: "supabase" });
  } catch {
    res.status(503).json({ error: "Mentorship list unavailable." });
  }
});

/** Return only the mapped caller's records as mentor. */
router.get("/mentors/me/mentor", async (req, res) => {
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Mentorship service unavailable." });
    return;
  }
  try {
    const rows = await supabase.get<MentorRow>("mentors", {
      select: await mentorshipSelect(),
      filters: { mentor_user_id: `eq.${req.mappedUserId!}` },
      order: { column: "created_at", ascending: false },
      limit: 101,
    });
    if (rows.length > 100 || rows.some(row =>
      typeof row.mentor_user_id !== "string" ||
      row.mentor_user_id.toLowerCase() !== req.mappedUserId!.toLowerCase()
    )) {
      res.status(503).json({ error: "Mentorship list unavailable." });
      return;
    }
    const serialized = rows.map(row => parseMentorRow(withLegacyRevision(row)));
    if (serialized.some(row => row === null)) {
      res.status(503).json({ error: "Mentorship list unavailable." });
      return;
    }
    res.json({ mentorships: serialized.map(row => serialize(row!)), source: "supabase" });
  } catch {
    res.status(503).json({ error: "Mentorship list unavailable." });
  }
});

/** Create a request using the verified mapped Supabase UUID and atomic RPC. */
router.post("/mentors", requireMentorshipMutations, async (req, res) => {
  const parsed = RequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid mentorship request.", code: "INVALID_MENTORSHIP_REQUEST" });
    return;
  }
  try {
    const input = parsed.data;
    const result = await supabase.rpc<unknown>("create_mentorship_request_v1", {
      p_mentee_user_id: req.mappedUserId,
      p_expert_id: input.expertId,
      p_topic_id: input.topicId ?? null,
      p_goal: input.goal ?? null,
      p_ends_at: input.endsAt ?? null,
      p_operation_id: input.operationId,
    });
    const row = parseMentorRow(result);
    if (!row || row.mentee_user_id.toLowerCase() !== req.mappedUserId!.toLowerCase() ||
        row.status !== "requested" || row.revision !== 0) {
      res.status(503).json({ error: "Mentorship request could not be confirmed." });
      return;
    }
    res.status(row.replayed ? 200 : 201).json({ ok: true, mentorship: serialize(row) });
  } catch (error) {
    handleMutationFailure(res, error);
  }
});

/** State changes are atomic and use a client-stored revision + operation ID. */
router.post("/mentors/:id/:action", requireMentorshipMutations, async (req, res) => {
  const id = UUID.safeParse(req.params.id);
  const action = ActionSchema.safeParse(req.params.action);
  const parsed = TransitionSchema.safeParse(req.body);
  if (!id.success || !action.success || !parsed.success ||
      (action.data !== "complete" && parsed.data.notes !== undefined)) {
    res.status(400).json({ error: "Invalid mentorship transition.", code: "INVALID_MENTORSHIP_TRANSITION" });
    return;
  }
  try {
    const result = await supabase.rpc<unknown>("transition_mentorship_v1", {
      p_actor_id: req.mappedUserId,
      p_mentorship_id: id.data,
      p_action: action.data,
      p_expected_revision: parsed.data.expectedRevision,
      p_operation_id: parsed.data.operationId,
      p_completion_notes: parsed.data.notes ?? null,
    });
    const row = parseMentorRow(result);
    if (!row || row.id.toLowerCase() !== id.data.toLowerCase() ||
        ![row.mentor_user_id, row.mentee_user_id].some(userId => userId.toLowerCase() === req.mappedUserId!.toLowerCase())) {
      res.status(503).json({ error: "Mentorship transition could not be confirmed." });
      return;
    }
    res.json({ ok: true, mentorship: serialize(row) });
  } catch (error) {
    handleMutationFailure(res, error);
  }
});

export default router;
