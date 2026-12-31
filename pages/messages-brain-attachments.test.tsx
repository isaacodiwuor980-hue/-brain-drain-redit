/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain, Conversation, Message } from "@/lib/types";

const m = vi.hoisted(() => ({
  navigate: vi.fn(),
  setLocation: vi.fn(),
  toast: vi.fn(),
  addConversation: vi.fn(),
  addMessage: vi.fn(),
  conversations: [] as Conversation[],
  messages: [] as Message[],
  brains: [] as Brain[],
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/messages", m.setLocation],
}));
vi.mock("@/components/layout/navigation-context", () => ({
  useAppNavigation: () => m.navigate,
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", uid: "u1", displayName: "Alice" } }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: m.toast }),
}));
vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({ localBrains: m.brains }),
}));
vi.mock("@/hooks/use-messages", () => ({
  useMessages: () => ({
    conversations: m.conversations,
    messages: m.messages,
    addConversation: m.addConversation,
    addMessage: m.addMessage,
    isShared: false,
    isLoadingConversations: false,
    messagingError: null,
    hasOlderMessages: false,
    isLoadingOlderMessages: false,
    loadOlderMessages: vi.fn(),
  }),
}));

import { MessagesPage } from "./MessagesPage";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  vi.clearAllMocks();
  const uuidBrainId = "123e4567-e89b-12d3-a456-426614174000";
  const sampleBrainId = "sample-morning-triage_1";
  m.conversations = [
    {
      id: "conv-1",
      participantIds: ["u1", "Notes"],
      lastMessage: `Check [brain:${sampleBrainId}|Morning Triage]`,
      lastMessageAt: Date.now(),
      unreadCount: 0,
    },
  ];
  m.messages = [
    {
      id: "msg-1",
      conversationId: "conv-1",
      senderId: "u1",
      content: `See [brain:${sampleBrainId}|Morning Triage] and [brain:${uuidBrainId}|UUID Guide]`,
      createdAt: Date.now(),
    },
  ];
  m.brains = [];
  window.history.replaceState({}, "", "/messages?conversationId=conv-1");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState({}, "", "/");
});

describe("MessagesPage brain attachment rendering", () => {
  it("renders inline Brain cards and clean previews for both UUID and non-UUID Brain IDs", async () => {
    await act(async () => {
      root.render(<MessagesPage />);
    });

    expect(container.textContent).toContain("[Brain card]");
    expect(container.textContent).not.toContain("[brain:sample-morning-triage_1");

    const sampleBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Morning Triage"),
    );
    expect(sampleBtn).toBeDefined();
    await act(async () => sampleBtn?.click());
    expect(m.navigate).toHaveBeenCalledWith("/library?brainId=sample-morning-triage_1");

    const uuidBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("UUID Guide"),
    );
    expect(uuidBtn).toBeDefined();
    await act(async () => uuidBtn?.click());
    expect(m.navigate).toHaveBeenCalledWith(
      "/library?brainId=123e4567-e89b-12d3-a456-426614174000",
    );
  });
});
