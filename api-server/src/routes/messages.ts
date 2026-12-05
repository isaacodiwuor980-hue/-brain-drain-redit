import { createHash } from "node:crypto";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { config } from "../lib/config";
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

interface ParticipantRow {
  conversation_id: string;
  user_id: string;
  role: string;
  joined_at: string;
}
interface ConversationRow {
  id: string;
  last_message: string | null;
  last_message_at: string | null;
  unread_count: number;
  is_brain: boolean;
  created_at: string;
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

async function requireSharedMessaging(_req: Request, res: Response, next: NextFunction): Promise<void> {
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

async function requireMembership(conversationId: string, userId: string): Promise<boolean> {
  const member = await supabase.getOne<ParticipantRow>("conversation_participants", {
    select: "conversation_id,user_id,role,joined_at",
    filters: {
      conversation_id: `eq.${conversationId}`,
      user_id: `eq.${userId}`,
    },
  });
  return Boolean(member && member.conversation_id === conversationId && member.user_id === userId);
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

async function conversationPayload(conversation: ConversationRow, viewerId: string) {
  const participants = await supabase.get<ParticipantRow>("conversation_participants", {
    select: "conversation_id,user_id,role,joined_at",
    filters: { conversation_id: `eq.${conversation.id}` },
    order: { column: "joined_at", ascending: true },
    limit: 20,
  });
  if (!participants.some((row) => row.user_id === viewerId)) {
    throw new Error("Conversation membership could not be confirmed");
  }
  const ids = [...new Set(participants.map((row) => row.user_id))];
  const profiles = ids.length ? await supabase.get<ProfileRow>("profiles", {
    select: "id,username,display_name,avatar_url",
    filters: { id: inFilter(ids) },
    limit: ids.length,
  }) : [];
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  return {
    id: conversation.id,
    participantIds: participants.map((participant) =>
      participant.user_id === viewerId ? "me" : (byId.get(participant.user_id)?.username ?? "member")),
    lastMessage: conversation.last_message ?? "",
    lastMessageAt: conversation.last_message_at ? Date.parse(conversation.last_message_at) : Date.parse(conversation.created_at),
    // The legacy schema has one conversation-wide unread counter, which
    // cannot safely represent per-recipient unread state. Keep it zero.
    unreadCount: 0,
    isBrain: conversation.is_brain === true,
    isShared: true,
  };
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
      const rows = await supabase.get<ParticipantRow>("conversation_participants", {
        select: "conversation_id,user_id,role,joined_at",
        filters: { user_id: `eq.${req.mappedUserId}` },
        order: { column: "joined_at", ascending: false },
        limit: 201,
      });
      const ids = [...new Set(rows.map((row) => row.conversation_id))];
      if (ids.some((id) => !SafeConversationId.safeParse(id).success)) {
        unavailable(res);
        return;
      }
      if (ids.length > 200) {
        res.status(503).json({ error: "Conversation list exceeds the current supported page size", code: "MESSAGING_PAGE_LIMIT" });
        return;
      }
      if (ids.length === 0) {
        res.json({ conversations: [], source: "supabase" });
        return;
      }
      const conversations = await supabase.get<ConversationRow>("conversations", {
        select: "id,last_message,last_message_at,unread_count,is_brain,created_at",
        filters: { id: inFilter(ids) },
        order: { column: "last_message_at", ascending: false },
        limit: ids.length,
      });
      if (conversations.length !== ids.length) {
        unavailable(res);
        return;
      }
      const mapped = await Promise.all(conversations.map((conversation) =>
        conversationPayload(conversation, req.mappedUserId!)));
      mapped.sort((a, b) => b.lastMessageAt - a.lastMessageAt || a.id.localeCompare(b.id));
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

      const [outgoing, incoming] = await Promise.all([
        supabase.getOne<{ follower_id: string }>("user_follows", {
          select: "follower_id",
          filters: { follower_id: `eq.${req.mappedUserId}`, following_id: `eq.${recipient.id}` },
        }),
        supabase.getOne<{ following_id: string }>("user_follows", {
          select: "following_id",
          filters: { follower_id: `eq.${recipient.id}`, following_id: `eq.${req.mappedUserId}` },
        }),
      ]);
      if (!outgoing && !incoming) {
        res.status(403).json({ error: "You can message users who follow you or whom you follow", code: "FOLLOW_RELATIONSHIP_REQUIRED" });
        return;
      }

      const orderedIds = [req.mappedUserId!, recipient.id].sort();
      const digest = createHash("sha256").update(orderedIds.join(":")).digest("hex").slice(0, 40);
      const conversationId = `dm-${digest}`;
      let conversation = await supabase.getOne<ConversationRow>("conversations", {
        select: "id,last_message,last_message_at,unread_count,is_brain,created_at",
        filters: { id: `eq.${conversationId}` },
      });
      if (!conversation) {
        try {
          await supabase.insert("conversations", {
            id: conversationId,
            last_message: null,
            last_message_at: null,
            unread_count: 0,
            is_brain: false,
            created_at: new Date().toISOString(),
          });
        } catch (error) {
          if (!(error instanceof SupabaseError) || error.status !== 409) throw error;
        }
        conversation = await supabase.getOne<ConversationRow>("conversations", {
          select: "id,last_message,last_message_at,unread_count,is_brain,created_at",
          filters: { id: `eq.${conversationId}` },
        });
      }
      if (!conversation) {
        unavailable(res);
        return;
      }

      await supabase.insert("conversation_participants", [
        { conversation_id: conversationId, user_id: req.mappedUserId, role: "member" },
        { conversation_id: conversationId, user_id: recipient.id, role: "member" },
      ], "resolution=ignore-duplicates");

      const members = await supabase.get<ParticipantRow>("conversation_participants", {
        select: "conversation_id,user_id,role,joined_at",
        filters: { conversation_id: `eq.${conversationId}` },
        limit: 21,
      });
      const memberIds = new Set(members.map((member) => member.user_id));
      if (members.length !== 2 || !memberIds.has(req.mappedUserId!) || !memberIds.has(recipient.id)) {
        res.status(409).json({ error: "Conversation membership is inconsistent", code: "CONVERSATION_CONFLICT" });
        return;
      }
      const payload = await conversationPayload(conversation, req.mappedUserId!);
      res.status(200).json({ conversation: payload, source: "supabase" });
    } catch (error) {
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
      if (!await requireMembership(id.data, req.mappedUserId!)) {
        res.status(404).json({ error: "Conversation not found", code: "CONVERSATION_NOT_FOUND" });
        return;
      }

      const filters: Record<string, string> = { conversation_id: `eq.${id.data}` };
      if (cursor) {
        // created_at plus the unique message ID form a strict total order.
        // The cursor is only a position; participant authorization is repeated
        // on every request and never derived from cursor contents.
        filters.or = `(created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id}))`;
      }

      const rows = await supabase.get<MessageRow>("messages", {
        select: "id,conversation_id,sender_id,content,created_at",
        filters,
        order: [
          { column: "created_at", ascending: false },
          { column: "id", ascending: false },
        ],
        limit: MESSAGE_HISTORY_PAGE_SIZE + 1,
      });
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
    } catch {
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
      if (!await requireMembership(id.data, req.mappedUserId!)) {
        res.status(404).json({ error: "Conversation not found", code: "CONVERSATION_NOT_FOUND" });
        return;
      }

      // The RPC serializes sends on the conversation row, verifies current
      // membership inside the transaction, and makes the message ID globally
      // idempotent. A retry never rewrites last_message_at.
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
      if (error instanceof SupabaseError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        res.status(404).json({ error: "Conversation not found", code: "CONVERSATION_NOT_FOUND" });
        return;
      }
      // The client must refresh after an uncertain result before retrying.
      unavailable(res);
    }
  },
);

export default router;
