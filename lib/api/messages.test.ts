import { afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api-client", () => ({
  api: mock,
  ApiError: class MockApiError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
import { ApiError } from "../api-client";
import {
  createSharedConversation,
  isSharedMessagingFeatureDisabled,
  listSharedConversations,
  listSharedMessages,
  sendSharedMessage,
} from "./messages";
afterEach(() => vi.clearAllMocks());

const conversation = {
  id: "dm-abc",
  participantIds: ["me", "person"],
  lastMessage: "",
  lastMessageAt: 1796450400000,
  unreadCount: 0,
  isShared: true,
};
const message = {
  id: "00000000-0000-4000-8000-000000000001",
  conversationId: "dm-abc",
  senderId: "me",
  senderName: "Me",
  isOwn: true,
  content: "Hello",
  createdAt: 1796450400000,
};

describe("shared messaging client", () => {
  it("recognizes only the explicit server feature-off response", () => {
    expect(isSharedMessagingFeatureDisabled(new ApiError("off", 404, { code: "FEATURE_DISABLED" }))).toBe(true);
    expect(isSharedMessagingFeatureDisabled(new ApiError("not a member", 404, { code: "CONVERSATION_NOT_FOUND" }))).toBe(false);
    expect(isSharedMessagingFeatureDisabled(new ApiError("outage", 503, { code: "MESSAGING_UNAVAILABLE" }))).toBe(false);
  });
  it("loads conversations with a Supabase Auth bearer token and validates source", async () => {
    mock.get.mockResolvedValue({ conversations: [conversation], source: "supabase" });
    await expect(listSharedConversations("supabase-token")).resolves.toEqual([conversation]);
    expect(mock.get).toHaveBeenCalledWith("/api/conversations", expect.objectContaining({
      cache: "no-store", headers: { Authorization: "Bearer supabase-token" },
    }));
    mock.get.mockResolvedValueOnce({ conversations: [], source: "indexeddb" });
    await expect(listSharedConversations("supabase-token")).rejects.toThrow("Invalid shared conversations response");
  });
  it("creates a direct conversation by username, never by client-supplied participant IDs", async () => {
    mock.post.mockResolvedValue({ conversation, source: "supabase" });
    await expect(createSharedConversation("person", "supabase-token")).resolves.toEqual(conversation);
    expect(mock.post).toHaveBeenCalledWith("/api/conversations", { recipientUsername: "person" }, expect.any(Object));
  });
  it("reads a conversation's messages and sends a stable idempotent message", async () => {
    const page = { messages: [message], source: "supabase", hasMore: false, nextCursor: null };
    mock.get.mockResolvedValue(page);
    await expect(listSharedMessages("dm-abc", "supabase-token")).resolves.toEqual(page);
    expect(mock.get).toHaveBeenCalledWith("/api/conversations/dm-abc/messages", expect.objectContaining({
      cache: "no-store",
      headers: { Authorization: "Bearer supabase-token" },
    }));
    mock.post.mockResolvedValue({ message, source: "supabase", replayed: true });
    await expect(sendSharedMessage("dm-abc", { id: message.id, content: "Hello" }, "supabase-token"))
      .resolves.toMatchObject({ replayed: true, message });
  });
  it("requests an older page using the opaque cursor", async () => {
    mock.get.mockResolvedValue({
      messages: [],
      source: "supabase",
      hasMore: true,
      nextCursor: "next-page-cursor",
    });
    await expect(listSharedMessages("dm-abc", "supabase-token", {
      before: "previous-page-cursor",
    })).resolves.toMatchObject({ hasMore: true, nextCursor: "next-page-cursor" });
    expect(mock.get).toHaveBeenCalledWith(
      "/api/conversations/dm-abc/messages?before=previous-page-cursor",
      expect.objectContaining({ cache: "no-store", retries: 0 }),
    );
  });
  it("rejects messages whose conversation or ownership state does not match", async () => {
    mock.get.mockResolvedValue({
      messages: [{ ...message, conversationId: "other" }],
      source: "supabase",
      hasMore: false,
      nextCursor: null,
    });
    await expect(listSharedMessages("dm-abc", "supabase-token")).rejects.toThrow("Invalid shared message response");
  });
});
