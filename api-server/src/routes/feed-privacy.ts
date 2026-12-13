import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { supabase } from "../lib/supabase";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";

const router: IRouter = Router();
const input = z.object({ enabled: z.boolean() }).strict();
const requireEnableFlag = requireServerFeature("feed_interest_tracking_v2");

interface PreferenceRow {
  enabled: boolean;
}

/** A missing table/function is a safe no-op only while source approval is off
 * and no preference row exists. Other database failures remain fail-closed. */
function isMissingSchemaObject(error: unknown): boolean {
  return !!error && typeof error === "object" &&
    "status" in error && (error as { status?: unknown }).status === 404;
}

async function readPreference(userId: string): Promise<PreferenceRow | null> {
  try {
    return await supabase.getOne<PreferenceRow>("feed_personalization_preferences", {
      select: "enabled",
      filters: { user_id: `eq.${userId}` },
    });
  } catch (error) {
    if (!CONTENT_RELEASE_GATES.feedInterestTracking && isMissingSchemaObject(error)) return null;
    throw error;
  }
}

async function hasNoStoredPreference(userId: string): Promise<boolean> {
  try {
    return (await supabase.getOne<PreferenceRow>("feed_personalization_preferences", {
      select: "enabled",
      filters: { user_id: `eq.${userId}` },
    })) === null;
  } catch (error) {
    if (isMissingSchemaObject(error)) return true;
    throw error;
  }
}

async function clearPreference(userId: string, enabled: boolean): Promise<void> {
  try {
    await supabase.rpc("feed_set_personalization", { p_uid: userId, p_enabled: enabled });
  } catch (error) {
    // In the Supabase Auth-only deployment, this proposal's tables/RPC may not
    // have been installed yet. An opt-out is still idempotently successful when
    // collection is source-disabled and there is provably no stored preference.
    if (
      !CONTENT_RELEASE_GATES.feedInterestTracking &&
      isMissingSchemaObject(error) &&
      await hasNoStoredPreference(userId)
    ) return;
    throw error;
  }
}

// These controls affect ONLY the proposed interest tables, not existing
// analytics, browser caches, the old feed, backups or other derived data.
// Never use them to claim that site-wide tracking has been turned off/cleared.
router.use("/feed-privacy", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Privacy-Scope", "proposed-feed-interests-only");
  next();
}, requireAuth, requireMappedIdentity);

router.get("/feed-privacy", async (req, res) => {
  try {
    const row = await readPreference(req.mappedUserId!);
    if (row && typeof row.enabled !== "boolean") throw new Error("Invalid preference");
    res.json({ enabled: row?.enabled ?? false, scope: "proposed-feed-interests-only" });
  } catch {
    res.status(503).json({ error: "Privacy service unavailable" });
  }
});

router.put("/feed-privacy", (req, res, next) => {
  const parsed = input.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid preference" }); return; }
  // Turning off must remain possible when the kill switch is off. Enabling
  // always requires the server-side flag; requests cannot supply identity.
  if (parsed.data.enabled) {
    if (!CONTENT_RELEASE_GATES.feedInterestTracking) {
      res.status(404).json({ error: "Feed interest collection is disabled", code: "FEATURE_DISABLED" });
      return;
    }
    void requireEnableFlag(req, res, next);
    return;
  }
  next();
}, async (req, res) => {
  const parsed = input.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid preference" }); return; }
  try {
    await clearPreference(req.mappedUserId!, parsed.data.enabled);
    res.status(204).end();
  } catch {
    res.status(503).json({ error: "Privacy service unavailable" });
  }
});

router.delete("/feed-privacy", async (req, res) => {
  try {
    await clearPreference(req.mappedUserId!, false);
    res.status(204).end();
  } catch {
    res.status(503).json({ error: "Privacy service unavailable" });
  }
});

export default router;
