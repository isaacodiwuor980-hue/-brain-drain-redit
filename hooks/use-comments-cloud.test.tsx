/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: { id: "firebase-alice", uid: "firebase-alice", displayName: "Alice", email: null, photoURL: null } as null | { id: string; uid: string; displayName: string; email: null; photoURL: null },
  getAuthSession: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiRequest: vi.fn(),
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: {
  getAllStrict: mock.getAllStrict, getStrict: mock.getStrict, putStrict: mock.putStrict,
  get: mock.get, put: mock.put,
} }));
vi.mock("@/lib/api-client", () => ({ api: { get: mock.apiGet, post: mock.apiPost, request: mock.apiRequest } }));
vi.mock("@/lib/auth-token", () => ({ getAuthSession: mock.getAuthSession }));
vi.mock("@/lib/user-data", () => ({ isGuestUser: (user: { uid?: string } | null) => Boolean(user?.uid?.startsWith("guest-")) }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/lib/analytics", () => ({ trackEvent: mock.trackEvent }));
vi.mock("@/lib/hive-mind", () => ({ countSourceLinks: () => 0 }));
vi.mock("@/lib/vote-availability", () => ({ votingAvailable: () => false }));

import { useComments } from "./use-comments";

const mappedAlice = "00000000-0000-4000-8000-000000000001";
const remoteComment = {
  id: "00000000-0000-4000-8000-000000000099",
  postId: "post-1", parentId: null, authorId: mappedAlice, authorName: "Alice",
  content: "Remote reply", createdAt: 1796374800000, reactions: {},
  isOwnComment: true, viewerIsPostAuthor: true, isDeleted: false, isPinned: false,
};
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let client: QueryClient;
let value!: ReturnType<typeof useComments>;
function Probe() {
  const result = useComments("post-1");
  useEffect(() => { value = result; });
  return null;
}
async function renderHook() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
  await act(async () => { root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "firebase-alice", uid: "firebase-alice", displayName: "Alice", email: null, photoURL: null };
  mock.getAuthSession.mockResolvedValue({ uid: "firebase-alice", token: "firebase-id-token" });
  mock.apiGet.mockResolvedValue({ comments: [remoteComment] });
  mock.apiPost.mockResolvedValue({ comment: remoteComment });
  mock.apiRequest.mockResolvedValue(undefined);
  mock.getAllStrict.mockResolvedValue([]); mock.getStrict.mockResolvedValue(null);
  mock.putStrict.mockResolvedValue(undefined); mock.get.mockResolvedValue(undefined); mock.put.mockResolvedValue(undefined);
  mock.trackEvent.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove(); client?.clear();
});

describe("Firebase-authenticated comment persistence", () => {
  it("loads the remote thread using the token from the active Firebase account", async () => {
    await renderHook();
    expect(mock.apiGet).toHaveBeenCalledWith("/api/posts/post-1/comments", expect.objectContaining({
      headers: { Authorization: "Bearer firebase-id-token" }, cache: "no-store",
    }));
    expect(value.comments).toEqual([remoteComment]);
    expect(mock.getAllStrict).not.toHaveBeenCalled();
  });

  it("creates comments through the mapped server and does not write a local duplicate", async () => {
    await renderHook();
    await act(async () => {
      await value.addComment({ postId: "post-1", parentId: null, content: "New cloud reply", authorName: "Alice" });
    });
    expect(mock.apiPost).toHaveBeenCalledWith("/api/posts/post-1/comments", { parentId: null, content: "New cloud reply" }, {
      headers: { Authorization: "Bearer firebase-id-token" },
    });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("routes pin, edit, delete and restore through the Firebase-authenticated API", async () => {
    await renderHook();
    const id = remoteComment.id;
    await act(async () => {
      await value.pinReply({ id, postId: "post-1", parentId: null });
      await value.editComment({ id, postId: "post-1", content: "Edited" });
      await value.deleteComment({ id, postId: "post-1" });
      await value.deleteComment({ id, postId: "post-1", restore: true });
    });
    expect(mock.apiPost).toHaveBeenCalledWith("/api/comments/" + id + "/pin", {}, { headers: { Authorization: "Bearer firebase-id-token" } });
    expect(mock.apiRequest).toHaveBeenCalledWith("/api/comments/" + id, expect.objectContaining({ method: "PATCH", json: { content: "Edited" } }));
    expect(mock.apiRequest).toHaveBeenCalledWith("/api/comments/" + id, expect.objectContaining({ method: "DELETE" }));
    expect(mock.apiPost).toHaveBeenCalledWith("/api/comments/" + id + "/restore", {}, { headers: { Authorization: "Bearer firebase-id-token" } });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("rejects a stale token from another Firebase account before sending a write", async () => {
    await renderHook();
    mock.getAuthSession.mockResolvedValue({ uid: "firebase-bob", token: "bob-token" });
    await expect(value.addComment({ postId: "post-1", parentId: null, content: "Wrong account", authorName: "Alice" })).rejects.toThrow("Your sign-in changed or expired");
    expect(mock.apiPost).not.toHaveBeenCalled();
  });

  it("does not silently publish a confidential reply as a public comment", async () => {
    await renderHook();
    await expect(value.addComment({ postId: "post-1", parentId: null, content: "Private text", authorName: "Alice", isConfidential: true })).rejects.toThrow("Confidential replies are unavailable");
    expect(mock.apiPost).not.toHaveBeenCalled();
  });
});