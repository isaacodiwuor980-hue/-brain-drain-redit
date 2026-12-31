/** @vitest-environment happy-dom */
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain, Community, Post } from "../lib/types";

const m = vi.hoisted(() => ({
  setLocation: vi.fn(),
  routeParamsId: "c-systems",
  brains: [] as Brain[],
  posts: [] as Post[],
  communities: [] as Community[],
  checkins: [] as Array<{ id: string; circleId: string; userId: string; message: string; moodScore: number; createdAt: number }>,
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-alice", uid: "user-alice", displayName: "Alice", email: "alice@example.com" },
    isGuest: false,
    loading: false,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("wouter", () => ({
  useLocation: () => ["/community", m.setLocation],
  useSearch: () => "",
  useParams: () => ({ id: m.routeParamsId }),
  Link: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));
vi.mock("@/lib/db", () => ({
  idb: {
    getAllStrict: vi.fn(async (store: string) => {
      if (store === "brains") return m.brains;
      if (store === "posts") return m.posts;
      return [];
    }),
    getAll: vi.fn(async (store: string) => (store === "posts" ? m.posts : [])),
    putStrict: vi.fn(async () => {}),
    get: vi.fn(async () => undefined),
    put: vi.fn(async () => {}),
  },
}));
vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: m.communities,
    isLoading: false,
    isShared: false,
    joinCommunity: vi.fn(async () => {}),
    leaveCommunity: vi.fn(async () => {}),
    cancelJoinRequest: vi.fn(async () => {}),
    addCommunity: vi.fn(async () => {}),
    isJoining: false,
    isLeaving: false,
    isCancelling: false,
    fetchMembers: vi.fn(async () => []),
    previewInvitation: vi.fn(),
    acceptInvitation: vi.fn(),
    promoteToCurator: vi.fn(),
    demoteToContributor: vi.fn(),
    makeObserver: vi.fn(),
    transferStewardship: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-circle-data", () => ({
  ROOM_LIBRARY_ENABLED: false,
  useCheckins: () => ({ checkins: m.checkins, addCheckin: vi.fn(async () => {}) }),
  useRoomLibrary: () => ({ entries: [], addLibraryEntry: vi.fn(async () => {}) }),
}));
vi.mock("@/components/community/CircleRootAdmin", () => ({
  CircleRootAdmin: () => null,
}));
vi.mock("@/components/community/CircleEventsPanel", () => ({
  CircleEventsPanel: () => null,
}));
vi.mock("@/components/community/CircleParityPanels", () => ({
  CircleChannelsAndSearchPanel: () => null,
  CircleMediaGalleryPanel: () => null,
  CircleRulesPanel: () => null,
}));
vi.mock("@/components/feed/PostCard", () => ({
  PostCard: ({ post }: { post: Post }) => (
    <article data-testid="circle-post-card">
      <span>{post.content}</span>
      {post.tags?.map((t) => <span key={t}>#{t}</span>)}
    </article>
  ),
}));
vi.mock("framer-motion", async () => {
  const actual = await vi.importActual<typeof import("framer-motion")>("framer-motion");
  return {
    ...actual,
    AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
    motion: new Proxy({}, {
      get: (_target, tag: string) => {
        const Component = ({ children, ...rest }: Record<string, unknown>) =>
          createElement(tag, rest, children as ReactNode);
        return Component;
      },
    }),
  };
});

import { CommunityPage } from "./CommunityPage";
import CirclePage from "./CirclePage";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  vi.clearAllMocks();
  sessionStorage.clear();
  m.routeParamsId = "c-systems";
  m.communities = [
    {
      id: "c-systems",
      name: "Systems Lab",
      description: "Feedback loops and resilience",
      category: "Systems",
      tags: ["systems", "resilience"],
      memberCount: 5,
      active: true,
      privacy: "public",
      joinStatus: "member",
    },
    {
      id: "c-bio",
      name: "Bio Notes",
      description: "Cellular engineering",
      category: "Biology",
      tags: ["biology"],
      memberCount: 2,
      active: true,
      privacy: "public",
      joinStatus: "not_member",
    },
  ];
  m.brains = [
    {
      id: "b-sys",
      localOwnerId: "user-alice",
      title: "Feedback Loop Decision Tree",
      category: "Systems",
      description: "Analyze bottlenecks",
      tags: ["resilience"],
      created_at: Date.now(),
      root_node_id: null,
    },
  ];
  m.posts = [
    {
      id: "circle-post-1",
      userId: "user-alice",
      localOwnerId: "user-alice",
      localOnly: true,
      authorName: "Alice",
      topicId: "general",
      communityId: "c-systems",
      communityName: "Systems Lab",
      content: "Mapped feedback delays in production",
      tags: ["resilience"],
      postType: "post",
      reactions: {},
      commentCount: 0,
      createdAt: Date.now(),
    },
  ];
  m.checkins = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  sessionStorage.clear();
});

describe("Topics & Knowledge integration inside Circles & Brains", () => {
  it("surfaces real focus areas in CommunityPage, applies legacy topic session filters, and links matching Brains", async () => {
    sessionStorage.setItem("mindspool-legacy-topic-filter", "systems");

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CommunityPage />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Legacy /topics/:id filter was consumed and filtered Circles to Systems Lab + surfaced matching Brain
    expect(container.textContent).toContain("Systems Lab");
    expect(container.textContent).not.toContain("Bio Notes");
    expect(container.textContent).toContain("Focus areas:");
    expect(container.textContent).toContain("Related Brains in your Library");
    expect(container.textContent).toContain("Feedback Loop Decision Tree");
    expect(sessionStorage.getItem("mindspool-legacy-topic-filter")).toBeNull();

    // Clear filter brings back Bio Notes
    const clearBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Clear filter",
    );
    expect(clearBtn).toBeTruthy();
    await act(async () => clearBtn!.click());
    expect(container.textContent).toContain("Bio Notes");
  });

  it("renders Circle-labeled posts, New Circle post action, and Related Brains inside CirclePage", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CirclePage />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Mapped feedback delays in production");
    expect(container.textContent).toContain("New Circle post");
    expect(container.textContent).toContain("Related Brains");
    expect(container.textContent).toContain("Feedback Loop Decision Tree");
  });
});
