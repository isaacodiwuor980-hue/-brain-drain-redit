/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Comment, Community } from "../lib/types";
import { CommentThread } from "../feed/CommentThread";
import { CommentThreadModal } from "../feed/CommentThreadModal";
import { CommunityPage } from "../pages/CommunityPage";
import CirclePage from "../pages/CirclePage";
import { CreateCircleDialog } from "../community/CreateCircleDialog";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  setLocation: vi.fn(),
  routeParamsId: "c1",
  addComment: vi.fn(),
  pinReply: vi.fn(),
  editComment: vi.fn(),
  deleteComment: vi.fn(),
  addCheckin: vi.fn(),
  joinCommunity: vi.fn(),
  leaveCommunity: vi.fn(),
  cancelJoinRequest: vi.fn(),
  addCommunity: vi.fn(),
  previewInvitation: vi.fn(),
  acceptInvitation: vi.fn(),
  fetchMembers: vi.fn(),
  comments: [] as Comment[],
  communities: [] as Community[],
  isShared: false,
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-alice", uid: "user-alice", displayName: "Alice", email: "alice@example.com" },
    isGuest: false,
    loading: false,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/community", mocks.setLocation],
  useSearch: () => "",
  useParams: () => ({ id: mocks.routeParamsId }),
  Link: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

vi.mock("@/hooks/use-comments", async () => {
  const { buildCommentTree } = await import("@/lib/comment-tree");
  return {
    useComments: () => ({
      comments: mocks.comments,
      isLoadingComments: false,
      isCommentsError: false,
      refetchComments: vi.fn(),
      hasMoreComments: false,
      isLoadingMoreComments: false,
      loadMoreComments: vi.fn(),
      buildCommentTree,
      addComment: mocks.addComment,
      pinReply: mocks.pinReply,
      editComment: mocks.editComment,
      deleteComment: mocks.deleteComment,
    }),
  };
});

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: mocks.communities,
    isLoading: false,
    isShared: mocks.isShared,
    joinCommunity: mocks.joinCommunity,
    leaveCommunity: mocks.leaveCommunity,
    cancelJoinRequest: mocks.cancelJoinRequest,
    addCommunity: mocks.addCommunity,
    isJoining: false,
    isLeaving: false,
    isCancelling: false,
    fetchMembers: mocks.fetchMembers,
    previewInvitation: mocks.previewInvitation,
    acceptInvitation: mocks.acceptInvitation,
    promoteToCurator: vi.fn(),
    demoteToContributor: vi.fn(),
    makeObserver: vi.fn(),
    transferStewardship: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-circle-data", () => ({
  ROOM_LIBRARY_ENABLED: false,
  useCheckins: () => ({ checkins: [], addCheckin: mocks.addCheckin }),
  useRoomLibrary: () => ({ entries: [], addLibraryEntry: vi.fn() }),
}));

vi.mock("@/components/community/CircleRootAdmin", () => ({
  CircleRootAdmin: () => <div data-testid="circle-root-admin" />,
}));

vi.mock("@/components/community/CircleEventsPanel", () => ({
  CircleEventsPanel: () => <div data-testid="circle-events-panel" />,
}));

vi.mock("@/components/community/CircleParityPanels", () => ({
  CircleChannelsAndSearchPanel: () => null,
  CircleMediaGalleryPanel: () => null,
  CircleRulesPanel: () => null,
}));

vi.mock("framer-motion", async () => {
  const actual = await vi.importActual<typeof import("framer-motion")>("framer-motion");
  return {
    ...actual,
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: new Proxy({}, {
      get: (_target, tag: string) => {
        const Component = ({
          children,
          initial: _initial,
          animate: _animate,
          exit: _exit,
          transition: _transition,
          variants: _variants,
          whileHover: _whileHover,
          whileTap: _whileTap,
          layout: _layout,
          ...rest
        }: Record<string, unknown>) => createElement(tag, rest, children as React.ReactNode);
        return Component;
      },
    }),
  };
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

function setControlledValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.isShared = false;
  mocks.routeParamsId = "c1";
  mocks.addComment.mockResolvedValue(undefined);
  mocks.addCheckin.mockResolvedValue(undefined);
  mocks.fetchMembers.mockResolvedValue([]);
  mocks.comments = [];
  mocks.communities = [
    {
      id: "c1",
      name: "AI Safety",
      description: "Safety discussions",
      memberCount: 3,
      active: true,
      privacy: "public",
      joinStatus: "member",
      charter: { mission: "Evaluate AI risk", scope: "Technical alignment" },
    },
    {
      id: "c2",
      name: "Founders Circle",
      description: "Invite-only",
      memberCount: 2,
      active: true,
      privacy: "private",
      joinStatus: "not_member",
    },
  ];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  window.history.replaceState(null, "", "/");
});

describe("Comments & Circles UI regression fixes", () => {
  it("CommentThread exposes accessible Reply button, keeps inline textarea mounted across keystrokes, and toggles depth-3 replies on one click", async () => {
    const now = Date.now();
    mocks.comments = [
      { id: "r0", postId: "p1", parentId: null, content: "Root", authorName: "Bob", authorId: "u2", createdAt: now, reactions: {} },
      { id: "r1", postId: "p1", parentId: "r0", content: "Child 1", authorName: "Bob", authorId: "u2", createdAt: now + 1, reactions: {} },
      { id: "r2", postId: "p1", parentId: "r1", content: "Child 2", authorName: "Bob", authorId: "u2", createdAt: now + 2, reactions: {} },
      { id: "r3", postId: "p1", parentId: "r2", content: "Deep parent", authorName: "Bob", authorId: "u2", createdAt: now + 3, reactions: {} },
      { id: "r4", postId: "p1", parentId: "r3", content: "Hidden depth-4 reply", authorName: "Bob", authorId: "u2", createdAt: now + 4, reactions: {} },
    ];

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CommentThread postId="p1" postAuthorId="user-alice" />
        </QueryClientProvider>,
      );
    });

    const replyBtn = container.querySelector('button[aria-label="Reply to Bob"]') as HTMLButtonElement;
    expect(replyBtn).not.toBeNull();
    expect(replyBtn.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      replyBtn.click();
    });
    expect(
      container.querySelector('button[aria-label="Cancel reply to Bob"]')?.getAttribute("aria-expanded"),
    ).toBe("true");

    const inlineTextarea = container.querySelector('textarea[placeholder="Reply..."]') as HTMLTextAreaElement;
    expect(inlineTextarea).not.toBeNull();

    await act(async () => {
      setControlledValue(inlineTextarea, "A");
    });
    await act(async () => {
      setControlledValue(inlineTextarea, "AB");
    });
    // Must stay the exact same DOM element across keystrokes (no remount).
    expect(container.querySelector('textarea[placeholder="Reply..."]')).toBe(inlineTextarea);

    // Depth-3 auto-collapsed node ("Deep parent") should be collapsed (aria-expanded="false")
    // and expand on the very first click.
    expect(container.textContent).not.toContain("Hidden depth-4 reply");
    const toggleButtons = Array.from(container.querySelectorAll("button[aria-expanded]")).filter(
      (btn) => btn.textContent?.trim() === "1",
    ) as HTMLButtonElement[];
    const deepToggle = toggleButtons[toggleButtons.length - 1];
    expect(deepToggle.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      deepToggle.click();
    });
    expect(deepToggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Hidden depth-4 reply");
  });

  it("CommentThreadModal does not default postAuthorId to 'me' to falsely grant pin permissions", async () => {
    const now = Date.now();
    mocks.comments = [
      { id: "r0", postId: "p1", parentId: null, content: "Root", authorName: "Bob", authorId: "u2", createdAt: now, reactions: {} },
      { id: "r1", postId: "p1", parentId: "r0", content: "Reply", authorName: "Bob", authorId: "u2", createdAt: now + 1, reactions: {} },
    ];

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CommentThreadModal
            postId="p1"
            isOpen={true}
            onClose={vi.fn()}
            postAuthorName="Alice"
            postAuthorId="user-alice"
          />
        </QueryClientProvider>,
      );
    });

    expect(document.body.querySelector('button[aria-label="Pin"]')).not.toBeNull();
  });

  it("CommunityPage deduplicates the connections tab trigger, adds accessible mood buttons, submits check-ins via Enter, and isolates disabled card buttons", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CommunityPage />
        </QueryClientProvider>,
      );
    });

    const tabTriggers = Array.from(container.querySelectorAll('[role="tab"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(tabTriggers.length).toBe(3);

    const mood3 = container.querySelector('button[aria-label="Mood 3"]') as HTMLButtonElement;
    expect(mood3.type).toBe("button");
    expect(mood3.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      mood3.click();
    });
    expect(mood3.getAttribute("aria-pressed")).toBe("true");

    const input = container.querySelector(
      'input[placeholder="What are you focusing on today?"]',
    ) as HTMLInputElement;
    const form = input.closest("form") as HTMLFormElement;
    expect(form).not.toBeNull();
    await act(async () => {
      setControlledValue(input, "Shipping fixes");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(mocks.addCheckin).toHaveBeenCalledTimes(1);

    // Clicking the disabled "Invite-only" button wrapper must not bubble to openCircle.
    const inviteOnlyBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Invite-only"),
    ) as HTMLButtonElement;
    expect(inviteOnlyBtn.disabled).toBe(true);
    await act(async () => {
      inviteOnlyBtn.parentElement?.click();
    });
    expect(mocks.setLocation).not.toHaveBeenCalled();
  });

  it("CirclePage preserves #invite= token in memory after replaceState clears window.location.hash", async () => {
    mocks.isShared = true;
    mocks.routeParamsId = "invite-circle";
    mocks.communities = [];
    mocks.previewInvitation.mockResolvedValue({
      community: { name: "Shared Lab", description: "Invite lab", memberCount: 4, privacy: "private" },
      maxUses: 5,
      useCount: 1,
    });
    mocks.acceptInvitation.mockResolvedValue({ joinStatus: "member", alreadyMember: false });

    window.history.replaceState(null, "", "/circles/invite-circle#invite=tok-123");

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CirclePage />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    // URL hash should be cleared immediately for token safety...
    expect(window.location.hash).toBe("");
    // ...while the preview stays visible and Accept invitation works with tok-123!
    expect(container.textContent).toContain("Shared Lab");
    const acceptBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Accept invitation"),
    ) as HTMLButtonElement;
    expect(acceptBtn).toBeDefined();

    await act(async () => {
      acceptBtn.click();
    });
    expect(mocks.acceptInvitation).toHaveBeenCalledWith(
      expect.objectContaining({
        communityId: "invite-circle",
        invitationToken: "tok-123",
      }),
    );
  });

  it("CreateCircleDialog renders keyboard-accessible radio buttons for privacy selection", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CreateCircleDialog />
        </QueryClientProvider>,
      );
    });

    const trigger = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("New Circle"),
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });

    const radiogroup = document.body.querySelector('[role="radiogroup"]');
    expect(radiogroup).not.toBeNull();
    const radios = Array.from(radiogroup!.querySelectorAll('button[role="radio"]')) as HTMLButtonElement[];
    expect(radios.length).toBe(3);
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
    expect(radios[1].getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      radios[1].click();
    });
    expect(radios[1].getAttribute("aria-checked")).toBe("true");
    expect(radios[0].getAttribute("aria-checked")).toBe("false");
  });
});
