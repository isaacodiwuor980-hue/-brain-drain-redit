/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  moderationQueue: false,
  communityContent: false,
  chatSearchBadges: false,
  listRules: vi.fn(async () => [
    {
      id: "10000000-0000-4000-8000-000000000001",
      sortOrder: 1,
      title: "Cite sources",
      description: "Provide references for empirical claims.",
      version: 2,
    },
  ]),
  listMedia: vi.fn(async () => [
    {
      id: "20000000-0000-4000-8000-000000000001",
      mediaKind: "file" as const,
      title: "CohortGuide.pdf",
      description: "Study guide",
      storagePath: "circle-1/cohort-guide.pdf",
      mimeType: "application/pdf",
      sizeBytes: 20480,
      isPinned: true,
      createdAt: "2026-12-22T00:00:00Z",
    },
  ]),
  listQueue: vi.fn(async () => [
    {
      id: "30000000-0000-4000-8000-000000000001",
      targetType: "post",
      targetId: "post-1",
      reasonCode: "spam",
      details: "Duplicate promo",
      status: "open",
      createdAt: "2026-12-22T00:00:00Z",
    },
  ]),
  decideReport: vi.fn(async () => "removed" as const),
  createChannel: vi.fn(async () => ({
    channelId: "40000000-0000-4000-8000-000000000001",
    maxParticipants: 50,
  })),
  joinChannel: vi.fn(async () => "active"),
  postChannelMessage: vi.fn(async () => ({
    id: "50000000-0000-4000-8000-000000000001",
    channelId: "40000000-0000-4000-8000-000000000001",
    content: "Welcome to Study Hall",
    createdAt: "2026-12-22T00:00:00Z",
  })),
  issueEnforcement: vi.fn(async () => ({
    id: "60000000-0000-4000-8000-000000000001",
    enforcementType: "mute",
    expiresAt: "2026-12-23T00:00:00Z",
    createdAt: "2026-12-22T00:00:00Z",
  })),
  revokeEnforcement: vi.fn(async () => true),
  saveAdminAssistRule: vi.fn(async () => "70000000-0000-4000-8000-000000000001"),
  toast: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: {
    apiEnabled: true,
    features: {
      get sharedCircleModerationQueue() {
        return state.moderationQueue;
      },
      get sharedCircleContent() {
        return state.communityContent;
      },
      get sharedCirclePlatform() {
        return state.chatSearchBadges;
      },
    },
  },
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { uid: "user-1" },
  }),
}));

vi.mock("@/lib/auth-token", () => ({
  getAuthSession: async () => ({ uid: "user-1", token: "token-1" }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: state.toast }),
}));

vi.mock("@/lib/api/circle-parity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/circle-parity")>();
  return {
    ...actual,
    listCircleRules: state.listRules,
    listCircleMedia: state.listMedia,
    listCircleModerationQueue: state.listQueue,
    decideCircleReport: state.decideReport,
    createCircleChatChannel: state.createChannel,
    joinCircleChatChannel: state.joinChannel,
    postCircleChatMessage: state.postChannelMessage,
    issueCircleEnforcement: state.issueEnforcement,
    revokeCircleEnforcement: state.revokeEnforcement,
    upsertCircleAdminAssistRule: state.saveAdminAssistRule,
  };
});

import {
  CircleAdminParityControls,
  CircleChannelsAndSearchPanel,
  CircleMediaGalleryPanel,
  CircleRulesPanel,
} from "./CircleParityPanels";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function renderNode(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  act(() => {
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.moderationQueue = false;
  state.communityContent = false;
  state.chatSearchBadges = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("CircleParityPanels", () => {
  it("stays paused with zero API calls when release gates are closed", async () => {
    renderNode(
      <>
        <CircleRulesPanel communityId="circle-1" sharedCircle />
        <CircleChannelsAndSearchPanel communityId="circle-1" sharedCircle isMember />
        <CircleAdminParityControls communityId="circle-1" sharedCircle canModerate />
      </>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Ordered Circle rules stay paused");
    expect(container.textContent).toContain("50-member Circle sub-channels and scoped in-Circle search are paused");
    expect(container.textContent).toContain("Reported-content queues, Admin Assist rules");
    expect(state.listRules).not.toHaveBeenCalled();
    expect(state.listMedia).not.toHaveBeenCalled();
    expect(state.listQueue).not.toHaveBeenCalled();
  });

  it("renders rules, media, and resolves moderation queue reports when gates are enabled", async () => {
    state.communityContent = true;
    state.moderationQueue = true;

    renderNode(
      <>
        <CircleRulesPanel communityId="circle-1" sharedCircle />
        <CircleMediaGalleryPanel communityId="circle-1" sharedCircle canDelete />
        <CircleAdminParityControls communityId="circle-1" sharedCircle canModerate />
      </>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain("Cite sources");
    expect(container.textContent).toContain("CohortGuide.pdf");
    expect(container.textContent).toContain("Duplicate promo");

    const removeBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Remove" && btn.className.includes("destructive"),
    );
    expect(removeBtn).toBeDefined();
    await act(async () => {
      removeBtn?.click();
      await Promise.resolve();
    });
    expect(state.decideReport).toHaveBeenCalledWith(
      "circle-1",
      "30000000-0000-4000-8000-000000000001",
      { decision: "removed", decisionNote: undefined },
      "token-1",
    );
  });

  it("blocks duplicate moderation clicks while a report decision is in flight and exposes aria-busy", async () => {
    state.communityContent = true;
    state.moderationQueue = true;
    let resolveDecision!: (value: "removed") => void;
    state.decideReport.mockImplementationOnce(
      () =>
        new Promise<"removed">((resolve) => {
          resolveDecision = resolve;
        }),
    );

    renderNode(<CircleAdminParityControls communityId="circle-1" sharedCircle canModerate />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const removeBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Remove" && btn.className.includes("destructive"),
    ) as HTMLButtonElement | undefined;
    expect(removeBtn).toBeDefined();

    await act(async () => {
      removeBtn?.click();
      await Promise.resolve();
    });
    expect(removeBtn?.disabled).toBe(true);
    expect(removeBtn?.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      removeBtn?.click();
      await Promise.resolve();
    });
    expect(state.decideReport).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveDecision("removed");
      await Promise.resolve();
    });
    expect(removeBtn?.disabled).toBe(false);
    expect(removeBtn?.getAttribute("aria-busy")).toBeNull();
  });

  it("wires Admin Assist rule saving, enforcement issue/revoke, and sub-channel join/message when gates open", async () => {
    state.moderationQueue = true;
    state.chatSearchBadges = true;

    renderNode(
      <>
        <CircleChannelsAndSearchPanel communityId="circle-1" sharedCircle isMember />
        <CircleAdminParityControls communityId="circle-1" sharedCircle canModerate />
      </>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const saveRuleBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Save Admin Assist rule",
    ) as HTMLButtonElement | undefined;
    expect(saveRuleBtn).toBeDefined();
    await act(async () => {
      saveRuleBtn?.click();
      await Promise.resolve();
    });
    expect(state.saveAdminAssistRule).toHaveBeenCalledTimes(1);

    const targetInput = container.querySelector('input[aria-label="Target member username"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(targetInput, "neighbor");
      targetInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const issueBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Issue enforcement",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      issueBtn?.click();
      await Promise.resolve();
    });
    expect(state.issueEnforcement).toHaveBeenCalledWith(
      "circle-1",
      expect.objectContaining({ memberUsername: "neighbor", enforcementType: "mute" }),
      "token-1",
    );

    const revokeBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Revoke",
    ) as HTMLButtonElement | undefined;
    expect(revokeBtn).toBeDefined();
    await act(async () => {
      revokeBtn?.click();
      await Promise.resolve();
    });
    expect(state.revokeEnforcement).toHaveBeenCalledWith(
      "circle-1",
      "60000000-0000-4000-8000-000000000001",
      "token-1",
    );

    const channelIdInput = container.querySelector('input[aria-label="Sub-channel ID"]') as HTMLInputElement;
    const msgInput = container.querySelector('input[aria-label="Sub-channel message"]') as HTMLInputElement;
    await act(async () => {
      setter?.call(channelIdInput, "40000000-0000-4000-8000-000000000001");
      channelIdInput.dispatchEvent(new Event("input", { bubbles: true }));
      setter?.call(msgInput, "Welcome to Study Hall");
      msgInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const joinBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Join channel",
    ) as HTMLButtonElement | undefined;
    const sendBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Send",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      joinBtn?.click();
      await Promise.resolve();
    });
    await act(async () => {
      sendBtn?.click();
      await Promise.resolve();
    });
    expect(state.joinChannel).toHaveBeenCalledWith(
      "circle-1",
      "40000000-0000-4000-8000-000000000001",
      "token-1",
    );
    expect(state.postChannelMessage).toHaveBeenCalledWith(
      "circle-1",
      "40000000-0000-4000-8000-000000000001",
      { id: undefined, content: "Welcome to Study Hall" },
      "token-1",
    );
    expect(container.textContent).toContain("Welcome to Study Hall");
  });
});
