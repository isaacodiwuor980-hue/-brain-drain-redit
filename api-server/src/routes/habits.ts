/**
 * Habit catalogue API.
 *
 * Habit ownership is stored in Supabase UUID space. Firebase subjects must
 * always be resolved through the server-controlled identity map before they
 * are used for ownership checks or writes. Public projections contain only
 * published fields. Publishing and destructive writes remain fail-closed
 * until the habits table contract and moderation lifecycle are verified.
 */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { lookupMappedIdentity, requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();

const HabitRowSchema = z.object({
  id: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/),
  new_routine: z.string().min(1).max(2000),
  anchor_habit: z.string().min(1).max(500),
  timing: z.enum(["before", "after"]),
  reward: z.string().min(1).max(500),
  topic: z.string().min(1).max(80),
  milestone_id: z.string().max(120).nullable().optional(),
  mission_id: z.string().max(120).nullable().optional(),
  completion_log: z.array(z.string().max(100)).max(365).default([]),
  target_streak: z.number().int().min(1).max(365).default(7),
  author_name: z.string().max(80).default("Anonymous"),
  status: z.enum(["private", "in_review", "published"]),
  reviewer_id: z.string().uuid().nullable().optional(),
  published_at: z.string().datetime().nullable().optional(),
});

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

async function mappedOwner(subject: string): Promise<string | null> {
  const owner = await lookupMappedIdentity(subject);
  return owner?.toLowerCase() ?? null;
}

router.get("/v1/habits", optionalAuth, async (req, res) => {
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

router.get("/v1/habits/search", optionalAuth, async (req, res) => {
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
      filters: { status: "eq.published", new_routine: "fts." + query },
      order: { column: "published_at", ascending: false },
      limit,
    });
    const published = rows.filter((row) => row.status === "published").map(publicHabit);
    res.json({ query, results: published, resultCount: published.length, source: "supabase" });
  } catch {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit search unavailable" });
  }
});

router.get("/v1/habits/:id", optionalAuth, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
    res.status(400).json({ error: "Invalid habit id" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit storage unavailable" });
    return;
  }
  try {
    const rows = await supabase.get<HabitRow>("habits", {
      select: "id,new_routine,anchor_habit,timing,reward,topic,milestone_id,mission_id,completion_log,target_streak,author_name,author_id,status,reviewer_id,published_at,created_at,updated_at",
      filters: { id: "eq." + id },
      limit: 1,
    });
    const habit = rows[0];
    if (!habit) {
      res.status(404).json({ error: "Habit not found" });
      return;
    }
    if (habit.status === "published") {
      res.json(publicHabit(habit));
      return;
    }
    if (!req.auth) {
      res.status(403).json({ error: "Not authorized to view this habit" });
      return;
    }
    let owner: string | null;
    try {
      owner = await mappedOwner(req.auth.uid);
    } catch {
      res.status(503).json({ error: "Identity service unavailable" });
      return;
    }
    if (!owner || owner !== habit.author_id?.toLowerCase()) {
      res.status(403).json({ error: "Not authorized to view this habit" });
      return;
    }
    res.set("Cache-Control", "no-store").json({
      id: habit.id,
      new_routine: habit.new_routine,
      anchor_habit: habit.anchor_habit,
      timing: habit.timing,
      reward: habit.reward,
      topic: habit.topic,
      milestone_id: habit.milestone_id,
      mission_id: habit.mission_id,
      completion_log: habit.completion_log,
      target_streak: habit.target_streak,
      author_name: habit.author_name,
      status: habit.status,
      created_at: habit.created_at,
      updated_at: habit.updated_at,
    });
  } catch {
    res.set("Cache-Control", "no-store").status(503).json({ error: "Habit storage unavailable" });
  }
});

/**
 * Writes remain paused until the exact deployed habits table, ownership column,
 * moderation flow and retention constraints are reconciled. A client cannot
 * self-assign reviewer_id or publish a habit by changing the request payload.
 */
router.put("/v1/habits", requireAuth, requireMappedIdentity, (_req, res) => {
  res.set("Cache-Control", "no-store").status(503).json({ error: "Habit publishing is temporarily unavailable" });
});

router.delete("/v1/habits/:id", requireAuth, requireMappedIdentity, (_req, res) => {
  res.set("Cache-Control", "no-store").status(503).json({ error: "Habit deletion is temporarily unavailable" });
});

export default router;
