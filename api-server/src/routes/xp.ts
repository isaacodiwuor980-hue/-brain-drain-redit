/**
 * Leaderboard only. There is deliberately no endpoint that awards XP: the
 * database writes it when a post or Brain is saved, so nobody can claim it.
 * A ranking is only ever what the ledger says.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

function requireXpGate(flagName: "xp_leaderboard_v1") {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("Cache-Control", "no-store");
    if (!CONTENT_RELEASE_GATES.xpLedger || !config.features.xpLedgerEnabled) {
      res.status(404).json({ error: "XP and leaderboards are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    void requireServerFeature(flagName)(req, res, next);
  };
}

const WINDOWS = ["daily", "weekly", "all_time"] as const;

interface LeadboardRow {
  entries?: Array<{ owner_id?: unknown; score?: unknown; rank?: unknown }>;
  window?: string;
  since?: string;
}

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

      // Names are a nicety: if they can't be read, the ranking still stands.
      const names = new Map<string, string>();
      const ids = entries.map((e) => e.ownerId).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
      if (ids.length) {
        try {
          const profiles = await supabase.get<{ id: string; display_name: string | null }>("profiles", {
            select: "id,display_name",
            filters: { id: `in.(${ids.map((id) => `"${id}"`).join(",")})` },
            limit: ids.length,
          });
          for (const p of profiles) if (p.display_name) names.set(p.id, p.display_name);
        } catch {
          // Entries are shown without names.
        }
      }

      res.json({
        window,
        entries: entries.map((e) =>
          names.has(e.ownerId) ? { ...e, displayName: names.get(e.ownerId) } : e),
      });
    } catch {
      res.status(503).json({ error: "Leaderboard is unavailable", code: "XP_UNAVAILABLE" });
    }
  },
);

export default router;
