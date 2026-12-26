import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { CIRCLE_RELEASE_GATES } from "../lib/circle-release-gates";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";
import {
  CircleIdSchema,
  UuidSchema,
  databaseErrorCode,
  fingerprintPayload,
  readIdempotencyKey,
  requireSharedCircles,
} from "../lib/circle-route-helpers";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const CreateChatChannelSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,64}$/),
  title: z.string().trim().min(2).max(80),
  topic: z.string().max(240).default(""),
  maxParticipants: z.number().int().min(2).max(50).default(50),
}).strict();

const ChatMessageSchema = z.object({
  id: UuidSchema,
  content: z.string().trim().min(1).max(5000),
}).strict();

const SearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(160),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const EvaluateBadgeSchema = z.object({
  badgeKey: z.enum(["rising_contributor", "visual_storyteller", "group_expert"]),
}).strict();

function requireCirclePlatform(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.chatSearchBadges || !config.features.sharedCirclePlatformEnabled) {
    res.status(404).json({ error: "Circle platform features are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_community_platform_v1")(_req, res, next);
}

function handlePlatformError(error: unknown, res: Response, fallback: string) {
  const code = databaseErrorCode(error);
  if (code === "42501") {
    res.status(403).json({ error: "Circle membership or capability required.", code: "CIRCLE_PLATFORM_FORBIDDEN" });
    return;
  }
  if (code === "23505") {
    res.status(409).json({ error: "Duplicate request or message ID conflict.", code: "CONFLICT" });
    return;
  }
  if (code === "P0002") {
    res.status(404).json({ error: "Circle channel not found.", code: "NOT_FOUND" });
    return;
  }
  if (code === "22023") {
    res.status(400).json({ error: "Invalid Circle platform request.", code: "INVALID_PLATFORM_INPUT" });
    return;
  }
  res.status(503).json({ error: fallback, code: "CIRCLE_PLATFORM_UNAVAILABLE" });
}

router.post("/communities/:id/chat-channels", requireSharedCircles, requireCirclePlatform, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = CreateChatChannelSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle chat channel" });
    return;
  }
  try {
    const channelId = await supabase.rpc<string>("create_community_chat_channel_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_slug: body.data.slug,
      p_title: body.data.title,
      p_topic: body.data.topic,
      p_max_participants: body.data.maxParticipants,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, ...body.data }),
    });
    res.status(201).json({ channelId, maxParticipants: body.data.maxParticipants, source: "supabase" });
  } catch (error) {
    handlePlatformError(error, res, "Failed to create Circle chat channel");
  }
});

router.post("/communities/:id/chat-channels/:channelId/join", requireSharedCircles, requireCirclePlatform, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const channelId = UuidSchema.safeParse(req.params.channelId);
  if (!id.success || !channelId.success) {
    res.status(400).json({ error: "Invalid chat channel join request" });
    return;
  }
  try {
    const status = await supabase.rpc<string>("join_community_chat_channel_v1", {
      p_community_id: id.data,
      p_channel_id: channelId.data,
      p_actor_id: req.mappedUserId!,
    });
    if (status === "not_found") {
      res.status(404).json({ error: "Chat channel not found", code: "NOT_FOUND" });
      return;
    }
    if (status === "channel_full") {
      res.status(409).json({ error: "Circle sub-channel has reached its 50-member cap", code: "CHANNEL_FULL" });
      return;
    }
    res.json({ channelId: channelId.data, status, source: "supabase" });
  } catch (error) {
    handlePlatformError(error, res, "Failed to join Circle chat channel");
  }
});

router.post("/communities/:id/chat-channels/:channelId/messages", requireSharedCircles, requireCirclePlatform, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const channelId = UuidSchema.safeParse(req.params.channelId);
  const body = ChatMessageSchema.safeParse(req.body);
  if (!id.success || !channelId.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle chat message" });
    return;
  }
  try {
    const createdAt = await supabase.rpc<string>("post_community_chat_message_v1", {
      p_community_id: id.data,
      p_channel_id: channelId.data,
      p_actor_id: req.mappedUserId!,
      p_message_id: body.data.id,
      p_content: body.data.content,
    });
    res.status(201).json({
      message: { id: body.data.id, channelId: channelId.data, content: body.data.content, createdAt },
      source: "supabase",
    });
  } catch (error) {
    handlePlatformError(error, res, "Failed to send Circle chat message");
  }
});

router.get("/communities/:id/search", requireSharedCircles, requireCirclePlatform, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const query = SearchQuerySchema.safeParse(req.query);
  if (!id.success || !query.success) {
    res.status(400).json({ error: "Invalid Circle search query" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      item_id: string;
      item_kind: string;
      title: string;
      snippet: string;
      created_at: string;
    }>>("search_community_content_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_query: query.data.q,
      p_limit: query.data.limit,
    });
    res.json({
      communityId: id.data,
      results: (Array.isArray(rows) ? rows : []).map((row) => ({
        id: row.item_id,
        kind: row.item_kind,
        title: row.title,
        snippet: row.snippet,
        createdAt: row.created_at,
      })),
      source: "supabase",
    });
  } catch (error) {
    handlePlatformError(error, res, "Failed to search Circle content");
  }
});

router.post("/communities/:id/badges/evaluate", requireSharedCircles, requireCirclePlatform, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = EvaluateBadgeSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid badge evaluation request" });
    return;
  }
  try {
    const awarded = await supabase.rpc<boolean>("evaluate_and_award_community_badge_v1", {
      p_community_id: id.data,
      p_user_id: req.mappedUserId!,
      p_badge_key: body.data.badgeKey,
    });
    res.json({
      communityId: id.data,
      badgeKey: body.data.badgeKey,
      awarded: Boolean(awarded),
      source: "supabase",
    });
  } catch (error) {
    handlePlatformError(error, res, "Failed to evaluate Circle badge");
  }
});

export default router;
