/**
 * Server-authoritative XP and leaderboard.
 *
 * Two rules this route exists to enforce:
 *   1. The client never sends an amount. It sends an action name and an
 *      idempotency key; the amount is looked up server-side, so a tampered
 *      payload cannot inflate a score.
 *   2. A ranking is only ever what the ledger says. There is no fallback, no
 *      sample table and no "demo" mode — an empty ledger returns an empty board.
 *
 * Both endpoints stay behind server feature flags (`xp_ledger_v1`,
 * `xp_leaderboard_v1`) because the proposal that creates the tables has not been
 * applied.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

function requireXpGate(flagName: "xp_ledger_v1" | "xp_leaderboard_v1") {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("Cache-Control", "no-store");
    if (!CONTENT_RELEASE_GATES.xpLedger || !config.features.xpLedgerEnabled) {
      res.status(404).json({ error: "XP and leaderboards are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    void requireServerFeature(flagName)(req, res, next);
  };
}

const ACTION = /^[a-z][a-z0-9_]{0,63}$/;
const WINDOWS = ["daily", "weekly", "all_time"] as const;

const AwardSchema = z
  .object({
    action: z.string().regex(ACTION),
    idempotencyKey: z.string().min(8).max(200),
  })
  .strict();

interface AwardRow {
  owner_id: string;
  action: string;
  amount: number;
  awarded_at: string;
  total: number;
  replayed?: boolean;
}

interface LeadboardRow {
  entries?: Array<{ owner_id?: unknown; score?: unknown; rank?: unknown }>;
  window?: string;
  since?: string;
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof SupabaseError)) return null;
  if (typeof error.body !== "string") return null;
  try {
    const parsed = JSON.parse(error.body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

router.post("/xp/events", requireXpGate("xp_ledger_v1"), requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = AwardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid XP event",
      code: "XP_EVENT_INVALID",
      details: parsed.error.flatten(),
    });
    return;
  }
  const ownerId = req.auth?.uid;
  if (!ownerId) {
    res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
    return;
  }

  try {
    const result = await supabase.rpc<AwardRow>("award_xp_v1", {
      p_owner: ownerId,
      p_action: parsed.data.action,
      p_idempotency_key: parsed.data.idempotencyKey,
    });

    if (
      !result ||
      result.owner_id !== ownerId ||
      typeof result.amount !== "number" ||
      result.amount <= 0 ||
      typeof result.total !== "number"
    ) {
      res
        .status(503)
        .json({ error: "XP award could not be confirmed", code: "XP_WRITE_UNCONFIRMED" });
      return;
    }

    res.status(result.replayed === true ? 200 : 201).json({
      action: result.action,
      amount: result.amount,
      total: result.total,
      awardedAt: result.awarded_at,
      replayed: result.replayed === true,
    });
  } catch (error) {
    const code = errorCode(error);
    if (code === "22023") {
      res.status(400).json({ error: "Unknown XP action", code: "XP_ACTION_UNKNOWN" });
      return;
    }
    if (code === "42501") {
      res.status(403).json({ error: "Account cannot earn XP", code: "XP_OWNER_INELIGIBLE" });
      return;
    }
    res.status(503).json({ error: "XP is unavailable", code: "XP_UNAVAILABLE" });
  }
});

router.get(
  "/xp/leaderboard",
  requireXpGate("xp_leaderboard_v1"),
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const window = typeof req.query.window === "string" ? req.query.window : "weekly";
    if (!WINDOWS.includes(window as (typeof WINDOWS)[number])) {
      res.status(400).json({ error: "Invalid window", code: "XP_WINDOW_INVALID" });
      return;
    }

    try {
      const board = await supabase.rpc<LeadboardRow | null>("leaderboard_v1", {
        p_window: window,
        p_limit: 20,
      });
      const raw = Array.isArray(board?.entries) ? board!.entries : [];
      // Anything the view did not shape is dropped, never guessed at.
      const entries = raw
        .filter(
          (row) =>
            row &&
            typeof row.owner_id === "string" &&
            typeof row.score === "number" &&
            typeof row.rank === "number",
        )
        .map((row) => ({
          ownerId: row.owner_id as string,
          score: row.score as number,
          rank: row.rank as number,
        }));

      res.json({ window, entries });
    } catch {
      res.status(503).json({ error: "Leaderboard is unavailable", code: "XP_UNAVAILABLE" });
    }
  },
);

export default router;
