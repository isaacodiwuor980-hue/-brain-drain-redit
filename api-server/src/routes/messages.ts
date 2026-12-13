import { createHash } from "node:crypto";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { SupabaseError, supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
const SafeConversationId = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const Username = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_]+$/);
const MessageSchema = z.object({
  id: z.string().uuid().transform((value) => value.toLowerCase()),
  content: z.string().trim().min(1).max(5_000),
}).strict();

interface ConversationRow {
  id: string;
  last_message: string | null;
  last_message_at: string | null;
  is_brain: boolean;
  created_at: string;
}
interface ConversationSummaryRow extends ConversationRow {
  participant_ids: string[];
  created?: boolean;
}
interface ProfileRow {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
}
interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string | null;
  content: string;
  created_at: string;
}

const MESSAGE_HISTORY_PAGE_SIZE = 50;
const MESSAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface MessageCursor {
  createdAt: string;
  id: string;
}

function encodeMessageCursor(row: MessageRow): string {
  const timestamp = new Date(row.created_at);
  if (!Number.isFinite(timestamp.getTime()) || !MESSAGE_ID_PATTERN.test(row.id)) {
    throw new Error("Message row cannot be used as a pagination cursor");
  }
  return Buffer.from(JSON.stringify({
    createdAt: timestamp.toISOString(),
    id: row.id.toLowerCase(),
  }), "utf8").toString("base64url");
}

function decodeMessageCursor(value: string): MessageCursor | null {
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== value) return null;
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (
      typeof row.createdAt !== "string" ||
      typeof row.id !== "string" ||
      !MESSAGE_ID_PATTERN.test(row.id)
    ) return null;
    const timestamp = new Date(row.createdAt);
    if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString() !== row.createdAt) return null;
    return { createdAt: row.createdAt, id: row.id.toLowerCase() };
  } catch {
    return null;
  }
}

function inFilter(values: string[]): string {
  return `in.(${values.map((value) => `"${value}"`).join(",")})`;
}

function unavailable(res: Response) {
  res.status(503).json({ error: "Messaging service temporarily unavailable", code: "MESSAGING_UNAVAILABLE" });
}

function isConversationMembershipDenied(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  return status === 401 || status === 403 || status === 404;
}

async function requireSharedMessaging(_req: Request, res: Response, next: NextFunction): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedMessaging) {
    res.status(404).json({ error: "Shared messaging is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!config.features.sharedMessagingEnabled) {
    res.status(404).json({ error: "Shared messaging is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    unavailable(res);
    return;
  }
  try {
    const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.shared_messaging_v1" },
    });
    if (flag?.enabled !== true) {
      res.status(404).json({ error: "Shared messaging is disabled", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  } catch {
    res.status(503).json({ error: "Messaging feature status unavailable", code: "FEATURE_STATUS_UNAVAILABLE" });
  }
}

function mapMessage(row: MessageRow, profile: ProfileRow | undefined, viewerId: string) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id === viewerId ? "me" : (profile?.username ?? "member"),
    senderName: profile?.display_name?.trim() || profile?.username || "Member",
    isOwn: row.sender_id === viewerId,
    content: row.content,
    createdAt: Date.parse(row.created_at),
  };
}

async function mapConversationPayloads(rows: ConversationSummaryRow[], viewerId: string) {
  if (rows.some((row) =>
    !row || !SafeConversationId.safeParse(row.id).success ||
    typeof row.created_at !== "string" || !Number.isFinite(Date.parse(row.created_at)) ||
    !(row.last_message === null || typeof row.last_message === "string") ||
    !(row.last_message_at === null || (typeof row.last_message_at === "string" && Number.isFinite(Date.parse(row.last_message_at)))) ||
    typeof row.is_brain !== "boolean" ||
    !Array.isArray(row.participant_ids) || row.participant_ids.length < 2 ||
    row.participant_ids.length > 20 ||
    new Set(row.participant_ids).size !== row.participant_ids.length ||
    !row.participant_ids.includes(viewerId) ||
    row.participant_ids.some((id) => !MESSAGE_ID_PATTERN.test(id))
  )) {
    throw new Error("Conversation summary could not be verified");
  }

  const ids = [...new Set(rows.flatMap((row) => row.participant_ids))];
  const profiles = ids.length ? await supabase.get<ProfileRow>("profiles", {
    select: "id,username,display_name,avatar_url",
    filters: { id: inFilter(ids) },
    limit: ids.length,
  }) : [];
  const allowedIds = new Set(ids);
  const byId = new Map(profiles.filter((profile) => allowedIds.has(profile.id)).map((profile) => [profile.id, profile]));

  return rows.map((row) => ({
    id: row.id,
    participantIds: row.participant_ids.map((id) =>
      id === viewerId ? "me" : (byId.get(id)?.username ?? "member")),
    lastMessage: row.last_message ?? "",
    lastMessageAt: row.last_message_at ? Date.parse(row.last_message_at) : Date.parse(row.created_at),
    unreadCount: 0,
    isBrain: row.is_brain,
    isShared: true,
  }));
}

function databaseErrorCode(error: unknown): string {
  if (!(error instanceof SupabaseError) || typeof error.body !== "string") return "";
  try {
    const body = JSON.parse(error.body) as { code?: unknown };
    return typeof body.code === "string" ? body.code : "";
  } catch {
    return "";
  }
}

// Return only conversations where the mapped user is a verified participant.
// The maximum is explicit; never silently claim a truncated list is complete.
router.get(
  "/conversations",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedMessaging,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    try {
      const rows = await supabase.rpc<ConversationSummaryRow[]>("list_conversations_for_member_v1", {
        p_viewer_id: req.mappedUserId,
        p_limit: 200,
      });
      if (!Array.isArray(rows) || rows.length > 201) {
        unavailable(res);
        return;
      }
      if (rows.length > 200) {
        res.status(503).json({ error: "Conversation list exceeds the current supported page size", code: "MESSAGING_PAGE_LIMIT" });
        return;
      }
      const mapped = await mapConversationPayloads(rows, req.mappedUserId!);
      res.json({ conversations: mapped, source: "supabase" });
    } catch {
      unavailable(res);
    }
  },
);

// Direct-message creation is limited to existing social relationships to
// reduce unsolicited contact until invitation/consent controls are built.
router.post(
  "/conversations",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedMessaging,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const parsed = z.object({ recipientUsername: Username }).strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter a valid username", code: "INVALID_RECIPIENT" });
      return;
    }
    try {
      const recipient = await supabase.getOne<ProfileRow>("profiles", {
        select: "id,username,display_name,avatar_url",
        filters: { username: `eq.${parsed.data.recipientUsername.toLowerCase()}` },
      });
      if (!recipient) {
        res.status(404).json({ error: "User not found", code: "RECIPIENT_NOT_FOUND" });
        return;
      }
      if (recipient.id === req.mappedUserId) {
        res.status(400).json({ error: "You cannot start a conversation with yourself", code: "SELF_CONVERSATION" });
        return;
      }

      const orderedIds = [req.mappedUserId!, recipient.id].sort();
      const digest = createHash("sha256").update(orderedIds.join(":")).digest("hex").slice(0, 40);
      const conversationId = `dm-${digest}`;
      const conversation = await supabase.rpc<ConversationSummaryRow>("create_direct_conversation_v1", {
        p_creator_id: req.mappedUserId,
        p_recipient_id: recipient.id,
        p_conversation_id: conversationId,
      });
      const mapped = await mapConversationPayloads([conversation], req.mappedUserId!);
      res.status(200).json({ conversation: mapped[0], source: "supabase" });
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === "42501") {
        res.status(403).json({ error: "You can message users who follow you or whom you follow", code: "FOLLOW_RELATIONSHIP_REQUIRED" });
        return;
      }
      if (code === "23505") {
        res.status(409).json({ error: "Conversation membership is inconsistent", code: "CONVERSATION_CONFLICT" });
        return;
      }
      if (code === "P0002") {
        res.status(404).json({ error: "User or conversation participant unavailable", code: "RECIPIENT_NOT_FOUND" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid conversation request", code: "INVALID_CONVERSATION_REQUEST" });
        return;
      }
      if (error instanceof SupabaseError && error.status === 409) {
        res.status(409).json({ error: "Conversation could not be created", code: "CONVERSATION_CONFLICT" });
        return;
      }
      unavailable(res);
    }
  },
);

// Message history is visible only to a participant. A stable keyset cursor
// pages older messages without offset drift as new messages arrive.
router.get(
  "/conversations/:conversationId/messages",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedMessaging,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const id = SafeConversationId.safeParse(req.params.conversationId);
    if (!id.success) {
      res.status(400).json({ error: "Invalid conversation ID" });
      return;
    }
    const rawCursor = req.query.before;
    if (rawCursor !== undefined && typeof rawCursor !== "string") {
      res.status(400).json({ error: "Invalid message cursor", code: "INVALID_MESSAGE_CURSOR" });
      return;
    }
    const cursor = typeof rawCursor === "string" ? decodeMessageCursor(rawCursor) : null;
    if (rawCursor !== undefined && !cursor) {
      res.status(400).json({ error: "Invalid message cursor", code: "INVALID_MESSAGE_CURSOR" });
      return;
    }

    try {
      // Authorization and page retrieval happen in one database transaction.
      // The RPC locks the mapped caller's membership row while it reads, so a
      // concurrent membership revocation cannot race a separate service-role
      // messages SELECT.
      const rows = await supabase.rpc<MessageRow[]>("read_conversation_messages_v1", {
        p_conversation_id: id.data,
        p_viewer_id: req.mappedUserId,
        p_before_created_at: cursor?.createdAt ?? null,
        p_before_id: cursor?.id ?? null,
        p_limit: MESSAGE_HISTORY_PAGE_SIZE,
      });
      if (!Array.isArray(rows) || rows.length > MESSAGE_HISTORY_PAGE_SIZE + 1 || rows.some((row) =>
        !row ||
        row.conversation_id !== id.data ||
        typeof row.id !== "string" || !MESSAGE_ID_PATTERN.test(row.id) ||
        !(row.sender_id === null || (typeof row.sender_id === "string" && MESSAGE_ID_PATTERN.test(row.sender_id))) ||
        typeof row.content !== "string" ||
        typeof row.created_at !== "string" || !Number.isFinite(Date.parse(row.created_at))
      )) {
        unavailable(res);
        return;
      }
      const hasMore = rows.length > MESSAGE_HISTORY_PAGE_SIZE;
      const pageRows = rows.slice(0, MESSAGE_HISTORY_PAGE_SIZE);
      const nextCursor = hasMore && pageRows.length
        ? encodeMessageCursor(pageRows[pageRows.length - 1])
        : null;
      const senderIds = [...new Set(pageRows.map((row) => row.sender_id).filter((value): value is string => Boolean(value)))];
      const profiles = senderIds.length ? await supabase.get<ProfileRow>("profiles", {
        select: "id,username,display_name,avatar_url",
        filters: { id: inFilter(senderIds) },
        limit: senderIds.length,
      }) : [];
      const byId = new Map(profiles.map((profile) => [profile.id, profile]));
      const messages = pageRows.reverse().map((row) => mapMessage(row, row.sender_id ? byId.get(row.sender_id) : undefined, req.mappedUserId!));
      res.json({ messages, source: "supabase", hasMore, nextCursor });
    } catch (error) {
      if (isConversationMembershipDenied(error)) {
        res.status(404).json({ error: "Conversation not found", code: "CONVERSATION_NOT_FOUND" });
        return;
      }
      unavailable(res);
    }
  },
);

router.post(
  "/conversations/:conversationId/messages",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireSharedMessaging,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const id = SafeConversationId.safeParse(req.params.conversationId);
    const parsed = MessageSchema.safeParse(req.body);
    if (!id.success || !parsed.success) {
      res.status(400).json({ error: "Invalid message" });
      return;
    }
    try {
      // The RPC serializes sends on the conversation row, verifies current
      // membership inside the transaction, and makes the message ID globally
      // idempotent. Do not pre-check membership in a separate service-role
      // query: that would introduce a revocation race before the atomic write.
      const saved = await supabase.rpc<Record<string, unknown>>(
        "create_conversation_message_idempotent_v1",
        {
          p_message_id: parsed.data.id,
          p_conversation_id: id.data,
          p_sender_id: req.mappedUserId!,
          p_content: parsed.data.content,
        },
      );
      if (
        !saved ||
        typeof saved.id !== "string" ||
        typeof saved.conversation_id !== "string" ||
        typeof saved.sender_id !== "string" ||
        typeof saved.content !== "string" ||
        saved.id !== parsed.data.id ||
        saved.conversation_id !== id.data ||
        saved.sender_id !== req.mappedUserId ||
        saved.content !== parsed.data.content ||
        typeof saved.created_at !== "string" ||
        !Number.isFinite(Date.parse(saved.created_at)) ||
        typeof saved.replayed !== "boolean"
      ) {
        unavailable(res);
        return;
      }

      const row: MessageRow = {
        id: saved.id,
        conversation_id: saved.conversation_id,
        sender_id: saved.sender_id,
        content: saved.content,
        created_at: saved.created_at,
      };
      const profile = await supabase.getOne<ProfileRow>("profiles", {
        select: "id,username,display_name,avatar_url",
        filters: { id: `eq.${req.mappedUserId}` },
      });
      const replayed = saved.replayed;
      res.status(replayed ? 200 : 201).json({
        message: mapMessage(row, profile ?? undefined, req.mappedUserId!),
        replayed,
        source: "supabase",
      });
    } catch (error) {
      if (error instanceof SupabaseError && error.status === 409) {
        res.status(409).json({ error: "Message ID was already used", code: "MESSAGE_ID_CONFLICT" });
        return;
      }
      if (isConversationMembershipDenied(error)) {
        res.status(404).json({ error: "Conversation not found", code: "CONVERSATION_NOT_FOUND" });
        return;
      }
      // The client must refresh after an uncertain result before retrying.
      unavailable(res);
    }
  },
);

export default router;
