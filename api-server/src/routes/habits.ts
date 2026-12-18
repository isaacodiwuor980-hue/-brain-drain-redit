import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { lookupMappedIdentity, requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();

const HabitWriteSchema = z.object({
  id: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/),
  newRoutine: z.string().trim().min(1).max(300),
  anchorHabit: z.string().trim().min(1).max(200),
  timing: z.enum(["before", "after"]),
  reward: z.string().trim().min(1).max(200),
  topic: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
  milestoneId: z.string().max(120).nullable().optional(),
  missionId: z.string().max(120).nullable().optional(),
  completionLog: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(3660),
  targetStreak: z.number().int().min(1).max(365),
}).strict();

interface HabitRow {
  id: string;
  new_routine: string;
  anchor_habit: string;
  timing: "before" | "after";
  reward: string;
  topic: string;
  milestone_id: string | null;
  mission_id: string | null;
  completion_log: string[];
  target_streak: number;
  author_name: string;
  author_id: string;
  status: "private" | "in_review" | "published";
  reviewer_id: string | null;
  published_at: string | null;
  created_at?: string;
  updated_at?: string;
}

function publicHabit(habit: HabitRow) {
  return {
    id: habit.id,
    new_routine: habit.new_routine,
    anchor_habit: habit.anchor_habit,
    timing: habit.timing,
    reward: habit.reward,
    topic: habit.topic,
    target_streak: habit.target_streak,
    author_name: habit.author_name,
    status: "published" as const,
    created_at: habit.created_at,
  };
}

function privateHabit(habit: HabitRow) {
  return {
    id: habit.id,
    newRoutine: habit.new_routine,
    anchorHabit: habit.anchor_habit,
    timing: habit.timing,
    reward: habit.reward,
    topic: habit.topic,
    milestoneId: habit.milestone_id,
    missionId: habit.mission_id,
    completionLog: habit.completion_log,
    targetStreak: habit.target_streak,
    authorName: habit.author_name,
    status: habit.status,
    createdAt: habit.created_at ? Date.parse(habit.created_at) : Date.now(),
    updatedAt: habit.updated_at ? Date.parse(habit.updated_at) : undefined,
  };
}

async function mappedOwner(subject: string): Promise<string | null> {
  const owner = await lookupMappedIdentity(subject);
  return owner?.toLowerCase() ?? null;
}

function requireSharedHabits(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedHabits || !config.features.sharedHabitsEnabled) {
    res.status(404).json({ error: "Shared habits are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_habits_v1")(req, res, next);
}

router.get("/v1/habits", requireSharedHabits, optionalAuth, async (req, res) => {
  if (!supabase.isConfigured()) {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit storage unavailable" });
    return;
  }
  const rawLimit = req.query.limit;
  const limit = rawLimit === undefined ? 20 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    res.status(400).json({ error: "Invalid limit" });
    return;
  }
  const filters: Record<string, string> = { status: "eq.published" };
  if (typeof req.query.topic === "string") {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(req.query.topic)) {
      res.status(400).json({ error: "Invalid topic" });
      return;
    }
    filters.topic = "eq." + req.query.topic;
  }
  try {
    const rows = await supabase.get<HabitRow>("habits", {
      select: "id,new_routine,anchor_habit,timing,reward,topic,target_streak,author_name,status,created_at",
      filters,
      order: { column: "published_at", ascending: false },
      limit,
    });
    res.json({ habits: rows.filter((row) => row.status === "published").map(publicHabit), source: "supabase" });
  } catch {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit storage unavailable" });
  }
});

router.get("/v1/habits/search", requireSharedHabits, optionalAuth, async (req, res) => {
  const query = String(req.query.q ?? "").trim();
  if (!query || query.length > 120) {
    res.status(400).json({ error: "Invalid search query" });
    return;
  }
  const rawLimit = req.query.limit;
  const limit = rawLimit === undefined ? 20 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    res.status(400).json({ error: "Invalid limit" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit search unavailable" });
    return;
  }
  try {
    const rows = await supabase.get<HabitRow>("habits", {
      select: "id,new_routine,anchor_habit,timing,reward,topic,target_streak,author_name,status,created_at",
      // F4 (same class): plain-text FTS so user input is parsed as plain
      // terms rather than to_tsquery syntax. The operand is passed verbatim —
      // PostgREST does not unquote simple-operator operands (issue #1943), so
      // wrapping it in quotes would search for literal `"` characters.
      filters: { status: "eq.published", new_routine: "plfts." + query },
      order: { column: "published_at", ascending: false },
      limit,
    });
    const published = rows.filter((row) => row.status === "published").map(publicHabit);
    res.json({ query, results: published, resultCount: published.length, source: "supabase" });
  } catch {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit search unavailable" });
  }
});

// Private owner data remains readable while shared Habit discovery is paused.
router.get("/v1/habits/mine", requireAuth, requireMappedIdentity, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Habit storage unavailable" });
    return;
  }
  try {
    const rows = await supabase.get<HabitRow>("habits", {
      select: "id,new_routine,anchor_habit,timing,reward,topic,milestone_id,mission_id,completion_log,target_streak,author_name,author_id,status,reviewer_id,published_at,created_at,updated_at",
      filters: { author_id: `eq.${req.mappedUserId}` },
      order: { column: "updated_at", ascending: false },
      limit: 101,
    });
    if (rows.length > 100) {
      res.status(503).json({ error: "Your habit list needs pagination", code: "HABITS_PAGE_LIMIT" });
      return;
    }
    res.json({ habits: rows.map(privateHabit), source: "supabase" });
  } catch {
    res.status(503).json({ error: "Habit storage unavailable" });
  }
});

router.get("/v1/habits/:id", optionalAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const id = String(req.params.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
    res.status(400).json({ error: "Invalid habit id" });
    return;
  }
  // Anonymous callers cannot inspect public Habit detail while the
  // source-owned release interlock is closed.
  if (!req.auth?.uid && (!CONTENT_RELEASE_GATES.sharedHabits || !config.features.sharedHabitsEnabled)) {
    res.status(404).json({ error: "Shared habits are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Habit storage unavailable" });
    return;
  }

  try {
    // Resolve private owner detail first, using both the requested ID and the
    // mapped owner UUID in the service-role query. This never scans a private
    // record belonging to another user.
    if (req.auth?.uid) {
      let owner: string | null;
      try {
        owner = await mappedOwner(req.auth.uid);
      } catch {
        res.status(503).json({ error: "Identity service unavailable" });
        return;
      }
      if (!owner) {
        res.status(403).json({ error: "Not authorized to view this habit" });
        return;
      }
      const ownedRows = await supabase.get<HabitRow>("habits", {
        select: "id,new_routine,anchor_habit,timing,reward,topic,milestone_id,mission_id,completion_log,target_streak,author_name,author_id,status,reviewer_id,published_at,created_at,updated_at",
        filters: { id: "eq." + id, author_id: "eq." + owner },
        limit: 1,
      });
      const owned = ownedRows[0];
      if (owned && owned.author_id?.toLowerCase() !== owner) {
        res.status(403).json({ error: "Not authorized to view this habit" });
        return;
      }
      if (owned && owned.status !== "published") {
        res.json({
          id: owned.id,
          new_routine: owned.new_routine,
          anchor_habit: owned.anchor_habit,
          timing: owned.timing,
          reward: owned.reward,
          topic: owned.topic,
          milestone_id: owned.milestone_id,
          mission_id: owned.mission_id,
          completion_log: owned.completion_log,
          target_streak: owned.target_streak,
          author_name: owned.author_name,
          status: owned.status,
          created_at: owned.created_at,
          updated_at: owned.updated_at,
        });
        return;
      }
    }

    // Public published records are not queried while the source-owned,
    // environment and database gates are closed.
    if (!CONTENT_RELEASE_GATES.sharedHabits || !config.features.sharedHabitsEnabled) {
      res.status(404).json({ error: "Shared habits are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.shared_habits_v1" },
    });
    if (flag?.enabled !== true) {
      res.status(404).json({ error: "Shared habits are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    const rows = await supabase.get<HabitRow>("habits", {
      select: "id,new_routine,anchor_habit,timing,reward,topic,target_streak,author_name,status,created_at",
      filters: { id: "eq." + id, status: "eq.published" },
      limit: 1,
    });
    const published = rows[0];
    if (!published || published.status !== "published") {
      res.status(404).json({ error: "Habit not found" });
      return;
    }
    res.json(publicHabit(published));
  } catch {
    res.status(503).json({ error: "Habit storage unavailable" });
  }
});

router.put("/v1/habits", requireAuth, requireMappedIdentity, requireSharedHabits, async (req, res) => {
  const parsed = HabitWriteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid private habit", details: parsed.error.flatten() });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Habit storage unavailable" });
    return;
  }
  try {
    await supabase.rpc("save_private_habit_v1", {
      p_habit_id: parsed.data.id,
      p_author_id: req.mappedUserId!,
      p_new_routine: parsed.data.newRoutine,
      p_anchor_habit: parsed.data.anchorHabit,
      p_timing: parsed.data.timing,
      p_reward: parsed.data.reward,
      p_topic: parsed.data.topic,
      p_milestone_id: parsed.data.milestoneId ?? null,
      p_mission_id: parsed.data.missionId ?? null,
      p_completion_log: parsed.data.completionLog,
      p_target_streak: parsed.data.targetStreak,
      p_author_name: req.auth?.displayName?.trim().slice(0, 80) || "Member",
    });
    const habit = await supabase.getOne<HabitRow>("habits", {
      select: "id,new_routine,anchor_habit,timing,reward,topic,milestone_id,mission_id,completion_log,target_streak,author_name,author_id,status,reviewer_id,published_at,created_at,updated_at",
      filters: { id: `eq.${parsed.data.id}`, author_id: `eq.${req.mappedUserId}` },
    });
    if (!habit || habit.status !== "private") {
      res.status(502).json({ error: "Private habit write could not be confirmed" });
      return;
    }
    res.set("Cache-Control", "no-store").json({ habit: privateHabit(habit), source: "supabase" });
  } catch {
    res.status(502).json({ error: "Could not save private habit" });
  }
});

// Private Habit erasure remains available while shared Habit publication is off.
router.delete("/v1/habits/:id", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
    res.status(400).json({ error: "Invalid habit id" });
    return;
  }
  try {
    const deleted = await supabase.rpc<boolean>("delete_private_habit_v1", {
      p_habit_id: id,
      p_author_id: req.mappedUserId!,
    });
    if (deleted !== true) {
      res.status(404).json({ error: "Private habit not found", code: "HABIT_NOT_FOUND" });
      return;
    }
    res.status(204).end();
  } catch {
    res.status(502).json({ error: "Could not delete private habit" });
  }
});

export default router;
