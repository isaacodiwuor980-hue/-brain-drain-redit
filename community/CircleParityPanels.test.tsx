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
});
