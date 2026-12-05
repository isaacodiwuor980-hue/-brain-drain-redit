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
  mappedId: "00000000-0000-4000-8000-000000000001",
  recipientId: "00000000-0000-4000-8000-000000000002",
  participants: [] as Array<Record<string, unknown>>,
  conversations: new Map<string, Record<string, unknown>>(),
  messages: new Map<string, Record<string, unknown>>(),
  follows: new Set<string>(),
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
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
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
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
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

  state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> } = {}) => {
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
      const id = (filters.conversation_id ?? "").replace(/^eq\./, "");
      return [...state.messages.values()].filter((row) => row.conversation_id === id);
    }
    if (table === "profiles") {
      const raw = filters.id ?? "";
      const ids = raw.startsWith("in.(") ? raw.slice(4, -1).split(",").map(x => x.replace(/^"|"$/g, "")) : [];
      return [selfProfile, recipientProfile].filter(profile => ids.includes(profile.id));
    }
    return [];
  });

  state.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "create_conversation_message_idempotent_v1") throw new Error("Unexpected RPC");
    const conversationId = String(args.p_conversation_id);
    const senderId = String(args.p_sender_id);
    const messageId = String(args.p_message_id);
    const content = String(args.p_content);
    if (!state.participants.some(p => p.conversation_id === conversationId && p.user_id === senderId)) {
      const error = new Error("membership required") as Error & { status: number };
      error.status = 403;
      throw error;
    }
    const existing = state.messages.get(messageId);
    if (existing) {
      if (existing.conversation_id !== conversationId || existing.sender_id !== senderId || existing.content !== content) {
        const error = new Error("message id conflict") as Error & { status: number };
        error.status = 409;
        throw error;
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

    state.follows.clear();
    const denied = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer token" },
      body: JSON.stringify({ recipientUsername: "recipient" }),
    });
    expect(denied.status).toBe(403);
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
    expect(state.rpc).toHaveBeenCalledTimes(2);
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

  it("does not read message history for non-members", async () => {
    const response = await fetch(`${baseUrl}/api/conversations/not-member/messages`, {
      headers: { authorization: "Bearer token" },
    });
    expect(response.status).toBe(404);
    expect(state.get).not.toHaveBeenCalledWith("messages", expect.anything());
  });
});
