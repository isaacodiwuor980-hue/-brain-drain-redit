import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  dbFlagEnabled: true,
  configured: true,
  get: vi.fn(),
  getOne: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
  SupabaseError: class extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
  mappedId: "00000000-0000-4000-8000-000000000001",
  recipientId: "00000000-0000-4000-8000-000000000002",
  participants: [] as Array<Record<string, unknown>>,
  conversations: new Map<string, Record<string, unknown>>(),
  messages: new Map<string, Record<string, unknown>>(),
  lastMessageQuery: null as null | { filters?: Record<string, string>; limit?: number },
  lastHistoryQuery: null as null | Record<string, unknown>,
  lastConversationListQuery: null as null | Record<string, unknown>,
  lastConversationCreateQuery: null as null | Record<string, unknown>,
  follows: new Set<string>(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedPosts: true,
    sharedMessaging: true,
    sharedComments: true,
    sharedStories: true,
    sharedCircles: true,
    following: true,
    weightedVotes: true,
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get sharedMessagingEnabled() { return state.enabled; } } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    get: state.get,
    getOne: state.getOne,
    insert: state.insert,
    update: state.update,
    rpc: state.rpc,
  },
  SupabaseError: state.SupabaseError,
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "firebase-subject-123", displayName: "Firebase User" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));

import router from "./messages";

let server: Server;
let baseUrl = "";
const now = "2026-12-05T06:00:00.000Z";
const selfProfile = { id: "00000000-0000-4000-8000-000000000001", username: "sender", display_name: "Sender", avatar_url: null };
const recipientProfile = { id: "00000000-0000-4000-8000-000000000002", username: "recipient", display_name: "Recipient", avatar_url: null };

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.dbFlagEnabled = true;
  state.configured = true;
  state.participants = [];
  state.conversations.clear();
  state.messages.clear();
  state.lastMessageQuery = null;
  state.lastHistoryQuery = null;
  state.lastConversationListQuery = null;
  state.lastConversationCreateQuery = null;
  state.follows.clear();
  state.follows.add(`${state.mappedId}:${state.recipientId}`);

  state.getOne.mockImplementation(async (table: string, options: { filters?: Record<string, string> } = {}) => {
    const filters = options.filters ?? {};
    if (table === "server_feature_flags") return { enabled: state.dbFlagEnabled };
    if (table === "profiles" && filters.username) return filters.username.toLowerCase().includes("recipient")
      ? recipientProfile : null;
    if (table === "profiles" && filters.id) return filters.id.includes(state.recipientId) ? recipientProfile : selfProfile;
    if (table === "user_follows") return state.follows.has(`${state.mappedId}:${state.recipientId}`) ||
      state.follows.has(`${state.recipientId}:${state.mappedId}`) ? { follower_id: state.mappedId } : null;
    if (table === "conversation_participants") {
      const conversationId = (filters.conversation_id ?? "").replace(/^eq\./, "");
      const userId = (filters.user_id ?? "").replace(/^eq\./, "");
      return state.participants.find((p) =>
        (!conversationId || p.conversation_id === conversationId) &&
        (!userId || p.user_id === userId)) ?? null;
    }
    if (table === "conversations") {
      const id = (filters.id ?? "").replace(/^eq\./, "");
      return state.conversations.get(id) ?? null;
    }
    if (table === "messages") {
      const id = (filters.id ?? "").replace(/^eq\./, "");
      return state.messages.get(id) ?? null;
    }
    return null;
  });

  state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string>; limit?: number } = {}) => {
    const filters = options.filters ?? {};
    if (table === "conversation_participants") {
      const id = (filters.conversation_id ?? "").replace(/^eq\./, "");
      const userId = (filters.user_id ?? "").replace(/^eq\./, "");
      return state.participants.filter((p) =>
        (!id || p.conversation_id === id) && (!userId || p.user_id === userId));
    }
    if (table === "conversations") {
      const raw = filters.id ?? "";
      const ids = raw.startsWith("in.(") ? raw.slice(4, -1).split(",").map(x => x.replace(/^"|"$/g, "")) : [];
      return ids.map(id => state.conversations.get(id)).filter(Boolean);
    }
    if (table === "messages") {
      state.lastMessageQuery = options;
      const idFilter = filters.conversation_id ?? "";
      const id = idFilter.startsWith("eq.") ? idFilter.slice(3) : idFilter;
      let rows = [...state.messages.values()].filter((row) => row.conversation_id === id);
      if (filters.or) {
        const filter = filters.or;
        const prefix = "(created_at.lt.";
        const andMarker = ",and(created_at.eq.";
        const idMarker = ",id.lt.";
        if (!filter.startsWith(prefix) || !filter.endsWith("))")) {
          throw new Error("Invalid synthetic cursor filter");
        }
        const interior = filter.slice(prefix.length, -2);
        const andIndex = interior.indexOf(andMarker);
        if (andIndex < 0) throw new Error("Invalid synthetic cursor filter");
        const beforeLt = interior.slice(0, andIndex);
        const remainder = interior.slice(andIndex + andMarker.length);
        const idIndex = remainder.indexOf(idMarker);
        if (idIndex < 0) throw new Error("Invalid synthetic cursor filter");
        const beforeEq = remainder.slice(0, idIndex);
        const beforeId = remainder.slice(idIndex + idMarker.length);
        if (beforeLt !== beforeEq || !beforeId) throw new Error("Invalid synthetic cursor boundary");
        rows = rows.filter((row) =>
          String(row.created_at) < beforeLt ||
          (String(row.created_at) === beforeLt && String(row.id) < beforeId));
      }
      rows.sort((a, b) =>
        String(b.created_at).localeCompare(String(a.created_at)) ||
        String(b.id).localeCompare(String(a.id)));
      return rows.slice(0, options.limit ?? rows.length);
    }
    if (table === "profiles") {
      const raw = filters.id ?? "";
      const ids = raw.startsWith("in.(") ? raw.slice(4, -1).split(",").map(x => x.replace(/^"|"$/g, "")) : [];
      return [selfProfile, recipientProfile].filter(profile => ids.includes(profile.id));
    }
    return [];
  });

  state.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "list_conversations_for_member_v1") {
      state.lastConversationListQuery = args;
      const viewerId = String(args.p_viewer_id);
      const ids = [...new Set(state.participants
        .filter(p => p.user_id === viewerId)
        .map(p => String(p.conversation_id)))];
      const rows = ids.map(id => {
        const conversation = state.conversations.get(id);
        if (!conversation) return null;
        return {
          id,
          last_message: conversation.last_message ?? null,
          last_message_at: conversation.last_message_at ?? null,
          is_brain: conversation.is_brain === true,
          created_at: conversation.created_at,
          participant_ids: state.participants
            .filter(p => p.conversation_id === id)
            .map(p => String(p.user_id)),
        };
      }).filter(Boolean) as Array<Record<string, unknown>>;
      rows.sort((a,b) => String(b.last_message_at ?? "").localeCompare(String(a.last_message_at ?? "")) ||
        String(b.created_at).localeCompare(String(a.created_at)) || String(a.id).localeCompare(String(b.id)));
      return rows.slice(0, Number(args.p_limit) + 1);
    }
    if (fn === "create_direct_conversation_v1") {
      state.lastConversationCreateQuery = args;
      const creatorId = String(args.p_creator_id);
      const recipientId = String(args.p_recipient_id);
      const conversationId = String(args.p_conversation_id);
      if (!state.follows.has(`${creatorId}:${recipientId}`) && !state.follows.has(`${recipientId}:${creatorId}`)) {
        throw new state.SupabaseError("follow relationship required", 403, JSON.stringify({ code: "42501" }));
      }
      const expectedMembers = [creatorId, recipientId].sort();
      const currentMembers = state.participants
        .filter(p => p.conversation_id === conversationId)
        .map(p => String(p.user_id))
        .sort();
      let created = false;
      if (state.conversations.has(conversationId)) {
        if (currentMembers.length !== 2 || currentMembers.some((id,index) => id !== expectedMembers[index])) {
          throw new state.SupabaseError("conversation membership is inconsistent", 409, JSON.stringify({ code: "23505" }));
        }
      } else {
        const conversation = {
          id: conversationId,
          last_message: null,
          last_message_at: null,
          unread_count: 0,
          is_brain: false,
          created_at: now,
        };
        state.conversations.set(conversationId, conversation);
        state.participants.push(
          { conversation_id: conversationId, user_id: creatorId, role: "member", joined_at: now },
          { conversation_id: conversationId, user_id: recipientId, role: "member", joined_at: now },
        );
        created = true;
      }
      const conversation = state.conversations.get(conversationId)!;
      return {
        id: conversationId,
        last_message: conversation.last_message ?? null,
        last_message_at: conversation.last_message_at ?? null,
        is_brain: conversation.is_brain === true,
        created_at: conversation.created_at,
        participant_ids: expectedMembers,
        created,
      };
    }
    if (fn === "read_conversation_messages_v1") {
      state.lastHistoryQuery = args;
      const conversationId = String(args.p_conversation_id);
      const viewerId = String(args.p_viewer_id);
      if (!state.participants.some(p => p.conversation_id === conversationId && p.user_id === viewerId)) {
        throw new state.SupabaseError("membership required", 403);
      }
      const beforeAt = args.p_before_created_at === null ? null : String(args.p_before_created_at);
      const beforeId = args.p_before_id === null ? null : String(args.p_before_id);
      const rows = [...state.messages.values()]
        .filter(row => row.conversation_id === conversationId)
        .filter(row => beforeAt === null || String(row.created_at) < beforeAt || (String(row.created_at) === beforeAt && String(row.id) < String(beforeId)))
        .sort((a,b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id)));
      return rows.slice(0, Number(args.p_limit) + 1);
    }
    if (fn !== "create_conversation_message_idempotent_v1") throw new Error("Unexpected RPC");
    const conversationId = String(args.p_conversation_id);
    const senderId = String(args.p_sender_id);
    const messageId = String(args.p_message_id);
    const content = String(args.p_content);
    if (!state.participants.some(p => p.conversation_id === conversationId && p.user_id === senderId)) {
      throw new state.SupabaseError("membership required", 403);
    }
    const existing = state.messages.get(messageId);
    if (existing) {
      if (existing.conversation_id !== conversationId || existing.sender_id !== senderId || existing.content !== content) {
        throw new state.SupabaseError("message id conflict", 409);
      }
      return { ...existing, replayed: true };
    }
    const created = {
      id: messageId,
      conversation_id: conversationId,
      sender_id: senderId,
      content,
      created_at: now,
    };
    state.messages.set(messageId, created);
    const conversation = state.conversations.get(conversationId);
    if (conversation) {
      conversation.last_message = content.slice(0, 500);
      conversation.last_message_at = now;
    }
    return { ...created, replayed: false };
  });

  state.insert.mockImplementation(async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const items = Array.isArray(rows) ? rows : [rows];
    if (table === "conversations") {
      for (const item of items) {
        if (state.conversations.has(String(item.id))) {
          const error = new Error("duplicate") as Error & { status: number };
          error.status = 409;
          throw error;
        }
        state.conversations.set(String(item.id), item);
      }
    } else if (table === "conversation_participants") {
      for (const item of items) {
        if (!state.participants.some(p => p.conversation_id === item.conversation_id && p.user_id === item.user_id)) {
          state.participants.push({ ...item, joined_at: now });
        }
      }
    } else if (table === "messages") {
      for (const item of items) state.messages.set(String(item.id), item);
    }
  });
  state.update.mockImplementation(async (_table: string, _match: Record<string, string>, changes: Record<string, unknown>) => {
    for (const row of state.conversations.values()) Object.assign(row, changes);
  });
});

describe("Supabase shared messaging routes", () => {
  it("keeps the API disabled unless both server and database gates are on", async () => {
    state.enabled = false;
    let response = await fetch(`${baseUrl}/api/conversations`, { headers: { authorization: "Bearer token" } });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    state.enabled = true;
    state.dbFlagEnabled = false;
    response = await fetch(`${baseUrl}/api/conversations`, { headers: { authorization: "Bearer token" } });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
  });

  it("creates a deterministic DM only for a user in an existing follow relationship", async () => {
    const response = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ recipientUsername: "recipient" }),
    });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.source).toBe("supabase");
    expect(body.conversation.participantIds).toContain("me");
    expect(body.conversation.participantIds).toContain("recipient");
    expect(state.participants).toHaveLength(2);
    expect(state.rpc).toHaveBeenCalledWith("create_direct_conversation_v1", expect.objectContaining({
      p_creator_id: state.mappedId,
      p_recipient_id: state.recipientId,
    }));
    expect(state.insert).not.toHaveBeenCalled();
    expect(state.lastConversationCreateQuery?.p_conversation_id).toMatch(/^dm-[a-f0-9]{40}$/);

    const replay = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ recipientUsername: "recipient" }),
    });
    expect(replay.status).toBe(200);
    expect(state.participants).toHaveLength(2);
    
    state.follows.clear();
    const denied = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ recipientUsername: "recipient" }),
    });
    expect(denied.status).toBe(403);
  });

  it("lists conversations from a single member-authorized RPC using the mapped Supabase UUID", async () => {
    const conversationId = "dm-list";
    state.conversations.set(conversationId, {
      id: conversationId,
      last_message: "Private preview",
      last_message_at: now,
      unread_count: 8,
      is_brain: false,
      created_at: now,
    });
    state.participants.push(
      { conversation_id: conversationId, user_id: state.mappedId, role: "member", joined_at: now },
      { conversation_id: conversationId, user_id: state.recipientId, role: "member", joined_at: now },
    );
    const response = await fetch(`${baseUrl}/api/conversations`, { headers: { authorization: "Bearer token" } });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.conversations).toMatchObject([{
      id: conversationId,
      participantIds: ["me", "recipient"],
      lastMessage: "Private preview",
      unreadCount: 0,
      isShared: true,
    }]);
    expect(state.rpc).toHaveBeenCalledWith("list_conversations_for_member_v1", {
      p_viewer_id: state.mappedId,
      p_limit: 200,
    });
    expect(state.get).not.toHaveBeenCalledWith("conversation_participants", expect.anything());
    expect(state.get).not.toHaveBeenCalledWith("conversations", expect.anything());
    expect(state.insert).not.toHaveBeenCalled();
  });

  it("never creates a conversation with an arbitrary or self username", async () => {
    let response = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ recipientUsername: "sender" }),
    });
    expect(response.status).toBe(404);
    response = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ recipientUsername: "recipient", senderId: "spoofed" }),
    });
    expect(response.status).toBe(400);
  });

  it("uses the atomic message RPC for member writes and exact retries", async () => {
    const conversationId = "dm-test";
    state.conversations.set(conversationId, {
      id: conversationId, last_message: null, last_message_at: null, unread_count: 0, is_brain: false, created_at: now,
    });
    state.participants.push(
      { conversation_id: conversationId, user_id: state.mappedId },
      { conversation_id: conversationId, user_id: state.recipientId },
    );

    const denied = await fetch(`${baseUrl}/api/conversations/not-member/messages`, {
      headers: { authorization: "Bearer token" },
    });
    expect(denied.status).toBe(404);

    const send = (content = "Hello") => fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000099", content }),
    });
    const first = await send();
    expect(first.status).toBe(201);
    const originalLastMessageAt = state.conversations.get(conversationId)?.last_message_at;
    const replay = await send();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ replayed: true, message: { isOwn: true, content: "Hello" } });
    expect(state.messages.size).toBe(1);
    expect(state.rpc.mock.calls.filter(([name]) => name === "create_conversation_message_idempotent_v1")).toHaveLength(2);
    expect(state.rpc).toHaveBeenCalledWith("read_conversation_messages_v1", expect.objectContaining({
      p_conversation_id: "not-member",
      p_viewer_id: state.mappedId,
    }));
    expect(state.rpc).toHaveBeenCalledWith("create_conversation_message_idempotent_v1", {
      p_message_id: "00000000-0000-4000-8000-000000000099",
      p_conversation_id: conversationId,
      p_sender_id: state.mappedId,
      p_content: "Hello",
    });
    expect(state.insert).not.toHaveBeenCalledWith("messages", expect.anything());
    expect(state.update).not.toHaveBeenCalledWith("conversations", expect.anything(), expect.anything());
    expect(state.conversations.get(conversationId)?.last_message_at).toBe(originalLastMessageAt);

    const conflict = await send("Different payload");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "MESSAGE_ID_CONFLICT" });
    expect(state.messages.size).toBe(1);
  });

  it("handles simultaneous exact retries as one create plus one replay", async () => {
    const conversationId = "dm-concurrent";
    state.conversations.set(conversationId, {
      id: conversationId, last_message: null, last_message_at: null, unread_count: 0, is_brain: false, created_at: now,
    });
    state.participants.push({ conversation_id: conversationId, user_id: state.mappedId });
    const send = () => fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000100", content: "Concurrent hello" }),
    });
    const responses = await Promise.all([send(), send()]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
    expect(state.messages.size).toBe(1);
  });

  it("pages older messages with a stable timestamp-and-ID cursor", async () => {
    const conversationId = "dm-paginated";
    state.participants.push({ conversation_id: conversationId, user_id: state.mappedId });
    const base = Date.parse(now);
    const ids = Array.from({ length: 51 }, (_, index) =>
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
    ids.forEach((id, index) => {
      state.messages.set(id, {
        id,
        conversation_id: conversationId,
        sender_id: state.mappedId,
        content: `Message ${index + 1}`,
        // Two adjacent records share each timestamp to verify the ID tie-breaker.
        created_at: new Date(base + Math.floor(index / 2) * 1_000).toISOString(),
      });
    });

    const firstResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      headers: { authorization: "Bearer token" },
    });
    const first = await firstResponse.json();
    expect(firstResponse.status).toBe(200);
    expect(first.messages).toHaveLength(50);
    expect(first.messages[0].id).toBe(ids[1]);
    expect(first.messages[49].id).toBe(ids[50]);
    expect(first.hasMore).toBe(true);
    expect(typeof first.nextCursor).toBe("string");
    expect(state.lastHistoryQuery?.p_limit).toBe(50);
    expect(state.lastHistoryQuery?.p_viewer_id).toBe(state.mappedId);
    expect(state.lastHistoryQuery?.p_conversation_id).toBe(conversationId);

    const secondResponse = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/messages?before=${encodeURIComponent(first.nextCursor)}`,
      { headers: { authorization: "Bearer token" } },
    );
    const second = await secondResponse.json();
    expect(secondResponse.status).toBe(200);
    expect(second.messages.map((message: { id: string }) => message.id)).toEqual([ids[0]]);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
    expect(state.lastHistoryQuery?.p_before_id).toBe(ids[1]);
    expect(state.lastHistoryQuery?.p_before_created_at).toBe(new Date(base).toISOString());
  });

  it("rejects malformed message history cursors", async () => {
    const conversationId = "dm-invalid-cursor";
    const response = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/messages?before=not-a-valid-cursor`,
      { headers: { authorization: "Bearer token" } },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_MESSAGE_CURSOR" });
    expect(state.rpc).not.toHaveBeenCalledWith("read_conversation_messages_v1", expect.anything());
  });

  it("does not read message history for non-members", async () => {
    const response = await fetch(`${baseUrl}/api/conversations/not-member/messages`, {
      headers: { authorization: "Bearer token" },
    });
    expect(response.status).toBe(404);
    expect(state.rpc).toHaveBeenCalledWith("read_conversation_messages_v1", expect.objectContaining({
      p_conversation_id: "not-member",
      p_viewer_id: state.mappedId,
    }));
  });
});
