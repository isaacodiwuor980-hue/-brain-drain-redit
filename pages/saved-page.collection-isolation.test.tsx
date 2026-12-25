// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedPost } from "@/lib/saved-posts";
import type { Pin, Post } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  items: [] as SavedPost[],
  pins: [] as Pin[],
  posts: [] as Post[],
  boards: [{ id: "board-1", name: "Research", ownerId: "owner-1", createdAt: 1 }],
  loadPins: vi.fn(async () => mocks.pins),
  createBoard: vi.fn(async () => "board-1"),
  addPin: vi.fn(async () => undefined),
  toggleSaved: vi.fn(async () => true),
  remove: vi.fn(async () => undefined),
  refresh: vi.fn(async () => undefined),
  isSaved: () => true,
  toast: vi.fn(),
}));

vi.mock("wouter", () => ({ useLocation: () => ["/saved", vi.fn()] }));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "owner-1" } }),
}));
vi.mock("@/hooks/use-profile", () => ({
  useProfile: () => ({ profile: { id: "owner-1", bookmarkedPostIds: [] } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-saved-posts", () => ({
  useSavedPosts: () => ({
    items: mocks.items,
    isLoading: false,
    isSaved: mocks.isSaved,
    toggleSaved: mocks.toggleSaved,
    remove: mocks.remove,
    refresh: mocks.refresh,
  }),
}));
vi.mock("@/hooks/use-boards", () => ({
  useBoards: () => ({
    boards: mocks.boards,
    createBoard: mocks.createBoard,
    addPin: mocks.addPin,
    loadPins: mocks.loadPins,
    isLoading: false,
    refresh: mocks.refresh,
  }),
}));
vi.mock("@/lib/db", () => ({
  idb: {
    getAllStrict: vi.fn(async () => mocks.posts),
  },
}));
vi.mock("@/components/ui/tabs", async () => {
  const React = await import("react");
  const TabsCtx = React.createContext<{ value: string; setValue?: (v: string) => void }>({
    value: "items",
  });
  return {
    Tabs: ({
      value,
      onValueChange,
      children,
    }: {
      value: string;
      onValueChange?: (v: string) => void;
      children?: ReactNode;
    }) => <TabsCtx.Provider value={{ value, setValue: onValueChange }}>{children}</TabsCtx.Provider>,
    TabsList: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    TabsTrigger: ({ value, children }: { value: string; children?: ReactNode }) => {
      const { setValue } = React.useContext(TabsCtx);
      return (
        <button type="button" onClick={() => setValue?.(value)}>
          {children}
        </button>
      );
    },
    TabsContent: ({ value, children }: { value: string; children?: ReactNode }) => {
      const { value: current } = React.useContext(TabsCtx);
      return current === value ? <div>{children}</div> : null;
    },
  };
});

import { SavedPage } from "./SavedPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.items = [
    {
      id: "owner-1:post-snapshot",
      ownerId: "owner-1",
      postId: "post-snapshot",
      savedAt: 1_700_000_000_000,
      snapshot: {
        title: "Saved Snapshot Title",
        content: "Saved snapshot content body",
        postType: "post",
        authorName: "Isaac Aura",
        createdAt: 1_700_000_000_000,
      },
    },
  ];
  mocks.pins = [
    { id: "pin-1", boardId: "board-1", postId: "post-other", ownerId: "owner-1", createdAt: 1 },
    { id: "pin-2", boardId: "board-1", postId: "post-snapshot", ownerId: "owner-1", createdAt: 2 },
  ];
  mocks.posts = [
    {
      id: "post-other",
      userId: "other-user",
      localOwnerId: "other-user",
      topicId: "t1",
      title: "SECRET OTHER ACCOUNT POST",
      content: "Private content belonging to other-user",
      postType: "post",
      reactions: {},
      commentCount: 0,
      createdAt: 1_700_000_000_000,
    },
  ];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("SavedPage collection isolation and snapshot fallback", () => {
  it("never exposes another account's local posts and falls back to the saved snapshot", async () => {
    act(() => {
      root.render(<SavedPage />);
    });

    const collectionsTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Collections"),
    )!;
    act(() => collectionsTab.click());

    const boardBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Research"),
    )!;
    await act(async () => {
      boardBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const text = container.textContent ?? "";
    expect(text).not.toContain("SECRET OTHER ACCOUNT POST");
    expect(text).not.toContain("Private content belonging to other-user");
    expect(text).toContain("Saved Snapshot Title");
    expect(text).toContain("Isaac Aura");
  });
});
