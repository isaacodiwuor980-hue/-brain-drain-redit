import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();

const TopicQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

interface TopicRow {
  id: string;
  name: string;
  description: string;
  category: string | null;
  follower_count: number;
  order: number;
}

/** Public topic catalogue. */
router.get("/topics", async (req, res) => {
  const parsed = TopicQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Topics unavailable" });
    return;
  }
  try {
    const rows = await supabase.get<TopicRow>("topics", {
      order: { column: "order", ascending: true },
      limit: parsed.data.limit,
    });
    res.json({
      topics: rows.map((topic) => ({
        id: topic.id,
        name: topic.name,
        description: topic.description,
        category: topic.category,
        followerCount: topic.follower_count,
        order: topic.order,
      })),
      source: "supabase",
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      res.status(502).json({ error: "Topics unavailable" });
      return;
    }
    throw error;
  }
});

/**
 * Topic creation is paused until a verified server-side owner/moderator model
 * exists. Authentication alone is not authorization for a global catalogue
 * write through the service-role client. Existing topics remain readable.
 */
router.post("/topics", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({ error: "Topic creation is temporarily unavailable" });
});

const FollowTopicSchema = z.object({
  topicId: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
});

/** Topic follows are retired; existing topic metadata and follow rows are retained. */
router.post("/topics/follow", requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.legacyTopicDiscovery) {
    res.status(404).json({ error: "Topic following is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  res.status(404).json({ error: "Topic following is disabled", code: "FEATURE_DISABLED" });
});

/** Legacy handler retained only for isolated tests. */
router.post("/topics/follow-legacy-fixture", requireAuth, requireMappedIdentity, async (req, res) => {
  const parsed = FollowTopicSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Topics not configured" });
    return;
  }
  try {
    await supabase.insert(
      "topic_followers",
      { topic_id: parsed.data.topicId, user_id: req.mappedUserId! },
      "resolution=merge-duplicates",
    );
    res.status(204).end();
  } catch (error) {
    if (error instanceof SupabaseError) {
      res.status(502).json({ error: "Could not follow topic" });
      return;
    }
    throw error;
  }
});

export default router;
