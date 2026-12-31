/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Post, UserProfile } from "@/lib/types";
import { ProfilePage } from "./ProfilePage";

const mocks = vi.hoisted(() => ({
  user: { id: "u1", uid: "u1", displayName: "Alice", email: "alice@example.com", photoURL: null },
  profile: {
    id: "u1",
    username: "@alice",
    displayName: "Alice",
    bio: "Builder",
    followerCount: 0,
    followingCount: 0,
  } as UserProfile,
  posts: [] as Post[],
  removePost: vi.fn(async (): Promise<void> => undefined),
  refreshPosts: vi.fn(async (): Promise<void> => undefined),
  toast: vi.fn(),
  setLocation: vi.fn(),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: mocks.user, profile: mocks.profile, isGuest: false, loading: false }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/profile", mocks.setLocation],
  useSearch: () => "",
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/hooks/use-profile", () => ({
  useProfile: () => ({ profile: mocks.profile, isLoading: false, updateProfile: vi.fn() }),
}));
vi.mock("@/hooks/use-missions", () => ({
  useMissions: () => ({ missions: [], milestones: [], isLoading: false }),
}));
vi.mock("@/hooks/use-stories", () => ({
  useStories: () => ({ stories: [], isLoading: false, addStory: vi.fn(), deleteStory: vi.fn() }),
}));
vi.mock("@/hooks/use-my-posts", () => ({
  useMyPosts: () => ({
    posts: mocks.posts,
    isLoading: false,
    error: null,
    refresh: mocks.refreshPosts,
    remove: mocks.removePost,
  }),
}));

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.posts = [
    {
      id: "post-1",
      localOnly: true,
      localOwnerId: "u1",
      userId: "u1",
      authorName: "Alice",
      postType: "post",
      topicId: "general",
      title: "Architecture notes #systems",
      content: "Reviewing #systems with @bob",
      tags: ["systems", "design"],
      mentions: [{ id: "u2", username: "bob", displayName: "Bob Builder" }],
      communityId: "circle-ai",
      communityName: "AI Safety",
      createdAt: Date.UTC(2026, 11, 29),
      reactions: {},
      commentCount: 0,
    },
  ];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  vi.clearAllMocks();
});

function clickElement(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  });
}

describe("ProfilePage Posts tab tagging and delete dialog", () => {
  it("renders clickable Circle, mention, and hashtag tokens and confirms deletion via Dialog without window.confirm", async () => {
    const originalConfirm = Object.getOwnPropertyDescriptor(window, "confirm");
    const confirmMock = vi.fn(() => true);
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: confirmMock,
    });
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <ProfilePage />
          </QueryClientProvider>,
        );
      });

      const postsTab = [...container.querySelectorAll('[role="tab"]')].find((el) =>
        el.textContent?.trim() === "Posts",
      ) as HTMLElement | undefined;
      expect(postsTab).toBeDefined();
      clickElement(postsTab!);

      const circleBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("c/AI Safety"),
      );
      expect(circleBtn).toBeDefined();
      await act(async () => circleBtn?.click());
      expect(mocks.setLocation).toHaveBeenCalledWith("/circles/circle-ai");

      const mentionChip = [...container.querySelectorAll("button")].find((b) =>
        b.textContent === "Bob Builder",
      );
      expect(mentionChip).toBeDefined();
      await act(async () => mentionChip?.click());
      expect(mocks.setLocation).toHaveBeenCalledWith("/profile?userId=u2");

      const tagBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent === "#design",
      );
      expect(tagBtn).toBeDefined();
      await act(async () => tagBtn?.click());
      expect(mocks.setLocation).toHaveBeenCalledWith("/search?q=design");

      const deleteTrigger = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.trim() === "Delete",
      );
      expect(deleteTrigger).toBeDefined();
      await act(async () => deleteTrigger?.click());

      expect(confirmMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Delete this post?");

      const confirmDeleteBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.trim() === "Delete post",
      );
      expect(confirmDeleteBtn).toBeDefined();
      await act(async () => confirmDeleteBtn?.click());

      expect(mocks.removePost).toHaveBeenCalledWith("post-1");
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Post deleted" }));
    } finally {
      if (originalConfirm) Object.defineProperty(window, "confirm", originalConfirm);
      else Reflect.deleteProperty(window, "confirm");
    }
  });
});
