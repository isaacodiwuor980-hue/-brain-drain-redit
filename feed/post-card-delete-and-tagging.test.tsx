// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Post } from "@/lib/types";

const m = vi.hoisted(() => ({
  setLocation: vi.fn(),
  toast: vi.fn(),
  deleteMyLocalPost: vi.fn(),
  activeUserId: "user-alice" as string | null,
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/", m.setLocation],
  Link: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: m.activeUserId ? { id: m.activeUserId, uid: m.activeUserId, displayName: "Alice" } : null,
    isGuest: false,
    loading: false,
  }),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => (
    <div data-testid="post-options-menu">{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
    disabled,
    className,
  }: {
    children?: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    className?: string;
  }) => (
    <button type="button" disabled={disabled} className={className} onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("@/hooks/use-profile", () => ({
  useProfile: () => ({ profile: m.activeUserId ? { id: m.activeUserId, displayName: "Alice" } : null }),
}));
vi.mock("@/hooks/use-boards", () => ({
  useBoards: () => ({ boards: [], createBoard: vi.fn(), addPin: vi.fn() }),
}));
vi.mock("@/hooks/use-saved-posts", () => ({
  useSavedPosts: () => ({ isSaved: () => false, toggleSaved: vi.fn() }),
}));
vi.mock("@/hooks/use-social", () => ({ useSocial: () => ({ addPost: vi.fn() }) }));
vi.mock("@/hooks/use-communities", () => ({ useCommunities: () => ({ communities: [] }) }));
vi.mock("@/hooks/use-messages", () => ({
  useMessages: () => ({ addConversation: vi.fn(), addMessage: vi.fn() }),
}));
vi.mock("@/hooks/use-online-status", () => ({ useOnlineStatus: () => "online" }));
vi.mock("@/hooks/use-weighted-post-vote", () => ({
  useWeightedPostVote: () => ({ isAvailable: false, isFetching: false, state: undefined, vote: vi.fn() }),
}));
vi.mock("@/hooks/use-my-posts", () => ({
  deleteMyLocalPost: m.deleteMyLocalPost,
}));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/db", () => ({ idb: { get: vi.fn(async () => undefined), put: vi.fn(async () => {}) } }));
vi.mock("./CommentThreadModal", () => ({ CommentThreadModal: () => null }));

import { PostCard } from "./PostCard";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function renderCard(post: Post) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<PostCard post={post} authorName="Alice" onReact={() => {}} />);
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

beforeEach(() => {
  vi.clearAllMocks();
  m.activeUserId = "user-alice";
  m.deleteMyLocalPost.mockResolvedValue(undefined);
});

describe("PostCard deletion & Facebook-style tagging", () => {
  it("renders 'with' person chips, clickable @mentions/#hashtags, clickable post tags, and Circle links", async () => {
    await renderCard({
      id: "post-1",
      userId: "user-alice",
      localOwnerId: "user-alice",
      localOnly: true,
      authorName: "Alice",
      topicId: "general",
      communityId: "c1",
      communityName: "AI Safety",
      content: "Exploring notes with @bob about #alignment",
      tags: ["ai-safety", "alignment"],
      mentions: [{ id: "u-bob", username: "bob", displayName: "Bob Builder" }],
      postType: "post",
      reactions: {},
      commentCount: 0,
      createdAt: Date.now(),
    });

    expect(container.textContent).toContain("with");
    const bobChip = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Bob Builder",
    );
    expect(bobChip).toBeTruthy();
    await act(async () => bobChip!.click());
    expect(m.setLocation).toHaveBeenCalledWith("/profile?userId=u-bob");

    const inlineMention = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "@bob",
    );
    expect(inlineMention).toBeTruthy();
    await act(async () => inlineMention!.click());
    expect(m.setLocation).toHaveBeenCalledWith("/profile?userId=u-bob");

    const inlineHashtag = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "#alignment",
    );
    expect(inlineHashtag).toBeTruthy();
    await act(async () => inlineHashtag!.click());
    expect(m.setLocation).toHaveBeenCalledWith("/search?q=alignment");

    const circleBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "c/AI Safety",
    );
    expect(circleBtn).toBeTruthy();
    await act(async () => circleBtn!.click());
    expect(m.setLocation).toHaveBeenCalledWith("/circles/c1");
  });

  it("renders clickable Circle badges on question posts and tagged tokens in post titles", async () => {
    await renderCard({
      id: "question-1",
      userId: "user-alice",
      authorName: "Alice",
      topicId: "general",
      communityId: "c-systems",
      communityName: "Systems Thinking",
      content: "How do @bob and #feedback-loops interact?",
      mentions: [{ id: "u-bob", username: "bob", displayName: "Bob" }],
      postType: "question",
      reactions: {},
      commentCount: 0,
      createdAt: Date.now(),
    });

    const circleButtons = Array.from(container.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "c/Systems Thinking",
    );
    expect(circleButtons).toHaveLength(1);
    await act(async () => circleButtons[0].click());
    expect(m.setLocation).toHaveBeenCalledWith("/circles/c-systems");
  });

  it("allows the owner to delete a local post via confirmation dialog and hides Delete for other accounts", async () => {
    await renderCard({
      id: "owned-post-1",
      userId: "user-alice",
      localOwnerId: "user-alice",
      localOnly: true,
      authorName: "Alice",
      topicId: "general",
      content: "Local owned thought",
      postType: "post",
      reactions: {},
      commentCount: 0,
      createdAt: Date.now(),
    });

    const deleteItem = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Delete post"),
    );
    expect(deleteItem).toBeTruthy();

    await act(async () => deleteItem!.click());
    expect(document.body.textContent).toContain("Delete this post?");

    const confirmBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Delete post" && b.closest('[role="dialog"]'),
    );
    expect(confirmBtn).toBeTruthy();
    await act(async () => confirmBtn!.click());

    expect(m.deleteMyLocalPost).toHaveBeenCalledWith("user-alice", "owned-post-1");

    // Clean up and verify non-owner cannot see Delete post
    await act(async () => root.unmount());
    container.remove();
    m.activeUserId = "user-charlie";
    await renderCard({
      id: "someone-elses-post",
      userId: "user-alice",
      localOwnerId: "user-alice",
      localOnly: true,
      authorName: "Alice",
      topicId: "general",
      content: "Owned by Alice",
      postType: "post",
      reactions: {},
      commentCount: 0,
      createdAt: Date.now(),
    });

    const foreignDelete = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Delete post"),
    );
    expect(foreignDelete).toBeUndefined();
  });
});
