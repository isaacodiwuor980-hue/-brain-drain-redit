/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice", displayName: "Alice", email: null, photoURL: null } as null | { id: string; uid: string; displayName: string; email: null; photoURL: null },
  getAllByIndex: vi.fn(),
  getAllStrict: vi.fn(),
  get: vi.fn(),
  getStrict: vi.fn(),
  put: vi.fn(),
  putStrict: vi.fn(),
  toast: vi.fn(),
  trackEvent: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/lib/analytics", () => ({ trackEvent: mock.trackEvent }));
vi.mock("@/lib/env", () => ({ env: { apiEnabled: false, features: { sharedComments: false } } }));
vi.mock("@/lib/hive-mind", () => ({ countSourceLinks: () => 0 }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));

import { useComments } from "./use-comments";
import { useAuth } from "../auth/AuthContext";

const ownComment = { id: "a1", postId: "post-1", parentId: null, content: "own", authorName: "Alice", authorId: "me", localOwnerId: "alice", reactions: {}, createdAt: 1 };
const otherComment = { ...ownComment, id: "b1", content: "other", localOwnerId: "bob" };
const legacyComment = { ...ownComment, id: "legacy", content: "legacy", localOwnerId: undefined };

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let api!: ReturnType<typeof useComments>;
let observedOwnerId: string | null = null;

function Probe() {
  const { user } = useAuth();
  const value = useComments("post-1");
  useEffect(() => { observedOwnerId = user?.uid ?? user?.id ?? null; api = value; });
  return null;
}
async function renderHook() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice", displayName: "Alice", email: null, photoURL: null };
  mock.getAllByIndex.mockResolvedValue([ownComment, otherComment, legacyComment]);
  mock.getAllStrict.mockResolvedValue([ownComment, otherComment, legacyComment]);
  mock.get.mockResolvedValue(undefined);
  mock.getStrict.mockResolvedValue(undefined);
  mock.put.mockResolvedValue(undefined);
  mock.putStrict.mockResolvedValue(undefined);
  mock.trackEvent.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  client?.clear();
});

describe("local comment ownership", () => {
  it("shows only comments written under the active account", async () => {
    await renderHook();
    expect(observedOwnerId).toBe("alice");
    expect(mock.getAllStrict).toHaveBeenCalledWith("comments");
    expect(await mock.getAllStrict.mock.results[0]?.value).toEqual([ownComment, otherComment, legacyComment]);
    expect(api.comments.map((comment) => comment.id)).toEqual(["a1"]);
  });

  it("uses an isolated query key after switching accounts", async () => {
    await renderHook();
    expect(api.comments.map((comment) => comment.id)).toEqual(["a1"]);
    await act(async () => root.unmount());
    mock.user = { id: "bob", uid: "bob", displayName: "Bob", email: null, photoURL: null };
    await renderHook();
    expect(api.comments.map((comment) => comment.id)).toEqual(["b1"]);
  });

  it("exposes failed comment reads and a retry function instead of treating them as empty", async () => {
    mock.getAllStrict.mockRejectedValueOnce(new Error("local comment storage unavailable"));
    await renderHook();
    expect(api.isCommentsError).toBe(true);
    expect(typeof api.refetchComments).toBe("function");
    expect(api.comments).toEqual([]);
  });

  it("stores new comments with the current account owner", async () => {
    await renderHook();
    await act(async () => {
      await api.addComment({ postId: "post-1", parentId: null, content: "New note", authorName: "Alice" });
    });
    expect(mock.putStrict).toHaveBeenCalledWith("comments", expect.objectContaining({ authorId: "alice", localOwnerId: "alice" }));
  });

  it("does not allow an account to edit another account's local comment", async () => {
    await renderHook();
    mock.getStrict.mockResolvedValueOnce(otherComment);
    await act(async () => {
      await expect(api.editComment({ id: "b1", postId: "post-1", content: "hijack" })).rejects.toThrow("Comment not found");
    });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("increments only a valid post owned by the active account", async () => {
    const ownPost = {
      id: "post-1",
      userId: "alice",
      localOwnerId: "alice",
      content: "Owned post",
      createdAt: 1,
      commentCount: 2,
      reactions: {},
    };
    mock.getStrict.mockImplementation(async (store: string) => store === "posts" ? ownPost : undefined);
    await renderHook();
    await act(async () => {
      await api.addComment({ postId: "post-1", parentId: null, content: "New note", authorName: "Alice" });
    });

    expect(mock.putStrict).toHaveBeenCalledWith("posts", expect.objectContaining({ id: "post-1", commentCount: 3 }));
  });

  it("does not increment another account's cached post", async () => {
    mock.getStrict.mockImplementation(async (store: string) => store === "posts" ? {
      id: "post-1",
      userId: "bob",
      localOwnerId: "bob",
      content: "Foreign post",
      createdAt: 1,
      commentCount: 2,
      reactions: {},
    } : undefined);
    await renderHook();
    await act(async () => {
      await api.addComment({ postId: "post-1", parentId: null, content: "New note", authorName: "Alice" });
    });

    expect(mock.putStrict).toHaveBeenCalledWith("comments", expect.objectContaining({ localOwnerId: "alice" }));
    expect(mock.putStrict.mock.calls.filter(([store]) => store === "posts")).toEqual([]);
  });

  it("does not increment a malformed cached post even if it has an owner tag", async () => {
    mock.getStrict.mockImplementation(async (store: string) => store === "posts" ? {
      id: "post-1",
      localOwnerId: "alice",
    } : undefined);
    await renderHook();
    await act(async () => {
      await api.addComment({ postId: "post-1", parentId: null, content: "New note", authorName: "Alice" });
    });

    expect(mock.putStrict.mock.calls.filter(([store]) => store === "posts")).toEqual([]);
  });
});
