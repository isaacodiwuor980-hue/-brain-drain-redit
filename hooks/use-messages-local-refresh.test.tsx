/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: null as null | { id: string; uid: string },
  conversations: [] as Array<Record<string, unknown>>,
  messages: [] as Array<Record<string, unknown>>,
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  putAllStrict: vi.fn(),
  trackEvent: vi.fn(),
  getAuthSession: vi.fn(),
  createSharedConversation: vi.fn(),
  listSharedConversations: vi.fn(),
  listSharedMessages: vi.fn(),
  sendSharedMessage: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/lib/env", () => ({ env: { apiEnabled: false, features: { sharedMessaging: false } } }));
vi.mock("@/lib/user-data", () => ({
  isGuestUser: (user: { uid?: string } | null) => Boolean(user?.uid?.startsWith("guest-")),
}));
vi.mock("@/lib/analytics", () => ({ trackEvent: mock.trackEvent }));
vi.mock("@/lib/auth-token", () => ({ getAuthSession: mock.getAuthSession }));
vi.mock("@/lib/api/messages", () => ({
  createSharedConversation: mock.createSharedConversation,
  listSharedConversations: mock.listSharedConversations,
  listSharedMessages: mock.listSharedMessages,
  sendSharedMessage: mock.sendSharedMessage,
  isSharedMessagingFeatureDisabled: () => false,
}));

import { useMessages } from "./use-messages";

const conversation = {
  id: "conversation-a",
  participantIds: ["guest-alice", "friend"],
  lastMessage: "",
  lastMessageAt: 1,
  unreadCount: 0,
  isShared: false,
  localOwnerId: "guest-alice",
};

let api!: ReturnType<typeof useMessages>;
let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

function Probe() {
  const value = useMessages("conversation-a");
  useEffect(() => { api = value; });
  return null;
}

async function renderHook() {
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "guest-alice", uid: "guest-alice" };
  mock.conversations = [conversation];
  mock.messages = [];
  mock.getAllStrict.mockImplementation(async (store: string) =>
    store === "conversations" ? [...mock.conversations] : [...mock.messages],
  );
  mock.getStrict.mockImplementation(async (store: string, id: string) =>
    (store === "conversations" ? mock.conversations : mock.messages).find((item) => item.id === id),
  );
  mock.putStrict.mockImplementation(async (store: string, value: Record<string, unknown>) => {
    if (store === "messages") {
      mock.messages = [...mock.messages.filter((item) => item.id !== value.id), value];
    } else if (store === "conversations") {
      mock.conversations = [...mock.conversations.filter((item) => item.id !== value.id), value];
    }
  });
  mock.putAllStrict.mockResolvedValue(undefined);
  mock.trackEvent.mockResolvedValue(undefined);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  client?.clear();
});

describe("local message history refresh", () => {
  it("shows a locally persisted message immediately after a successful send", async () => {
    await renderHook();
    expect(api.isShared).toBe(false);
    expect(api.messages).toEqual([]);

    await act(async () => {
      await api.addMessage({
        id: "message-a",
        conversationId: "conversation-a",
        senderId: "guest-alice",
        content: "Hello from the local conversation",
        createdAt: 2,
      });
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

    expect(mock.putStrict).toHaveBeenCalledWith(
      "messages",
      expect.objectContaining({
        id: "message-a",
        localOwnerId: "guest-alice",
      }),
    );
    expect(api.messages).toEqual([
      expect.objectContaining({
        id: "message-a",
        content: "Hello from the local conversation",
        localOwnerId: "guest-alice",
      }),
    ]);
  });
});
