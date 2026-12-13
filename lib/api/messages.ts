import type { Conversation, Message } from "../types";
import { ApiError, api } from "../api-client";

export interface SharedConversationsResponse {
  conversations: Conversation[];
  source: "supabase";
}
export interface SharedMessagesPage {
  messages: Message[];
  source: "supabase";
  hasMore: boolean;
  nextCursor: string | null;
}
export interface SharedMessageWriteResponse {
  message: Message;
  replayed: boolean;
  source: "supabase";
}

function authHeaders(token: string) {
  if (!token.trim()) throw new Error("Authentication required.");
  return { Authorization: `Bearer ${token}` };
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function assertConversation(value: unknown): asserts value is Conversation {
  if (!isRecord(value) ||
      typeof value.id !== "string" ||
      !Array.isArray(value.participantIds) ||
      value.participantIds.some((id) => typeof id !== "string") ||
      typeof value.lastMessage !== "string" ||
      typeof value.lastMessageAt !== "number" ||
      !Number.isFinite(value.lastMessageAt) ||
      typeof value.unreadCount !== "number" ||
      value.isShared !== true) {
    throw new Error("Invalid shared conversation response.");
  }
}
function assertMessage(value: unknown, conversationId: string): asserts value is Message {
  if (!isRecord(value) ||
      typeof value.id !== "string" ||
      value.conversationId !== conversationId ||
      typeof value.senderId !== "string" ||
      typeof value.content !== "string" ||
      typeof value.createdAt !== "number" ||
      !Number.isFinite(value.createdAt) ||
      typeof value.isOwn !== "boolean") {
    throw new Error("Invalid shared message response.");
  }
}
export function isSharedMessagingFeatureDisabled(error: unknown): boolean {
  return error instanceof ApiError &&
    error.status === 404 &&
    isRecord(error.body) &&
    error.body.code === "FEATURE_DISABLED";
}

export async function listSharedConversations(token: string, signal?: AbortSignal): Promise<Conversation[]> {
  const response = await api.get<unknown>("/api/conversations", {
    cache: "no-store", retries: 0, signal, headers: authHeaders(token),
  });
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.conversations)) {
    throw new Error("Invalid shared conversations response.");
  }
  response.conversations.forEach(assertConversation);
  return response.conversations;
}

export async function createSharedConversation(recipientUsername: string, token: string): Promise<Conversation> {
  const response = await api.post<unknown>("/api/conversations", { recipientUsername }, {
    headers: authHeaders(token),
    timeoutMs: 15_000,
  });
  if (!isRecord(response) || response.source !== "supabase") throw new Error("Invalid shared conversation response.");
  assertConversation(response.conversation);
  return response.conversation;
}

export async function listSharedMessages(
  conversationId: string,
  token: string,
  options: { before?: string | null; signal?: AbortSignal } = {},
): Promise<SharedMessagesPage> {
  const before = options.before ? `?before=${encodeURIComponent(options.before)}` : "";
  const response = await api.get<unknown>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages${before}`,
    { cache: "no-store", retries: 0, signal: options.signal, headers: authHeaders(token) },
  );
  if (
    !isRecord(response) ||
    response.source !== "supabase" ||
    !Array.isArray(response.messages) ||
    typeof response.hasMore !== "boolean" ||
    !(response.nextCursor === null || typeof response.nextCursor === "string") ||
    (response.hasMore && typeof response.nextCursor !== "string")
  ) {
    throw new Error("Invalid shared messages response.");
  }
  response.messages.forEach((message) => assertMessage(message, conversationId));
  return response as unknown as SharedMessagesPage;
}

export async function sendSharedMessage(
  conversationId: string,
  input: { id: string; content: string },
  token: string,
): Promise<SharedMessageWriteResponse> {
  const response = await api.post<unknown>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    input,
    { headers: authHeaders(token), timeoutMs: 15_000 },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.replayed !== "boolean") {
    throw new Error("Invalid shared message response.");
  }
  assertMessage(response.message, conversationId);
  return response as unknown as SharedMessageWriteResponse;
}
