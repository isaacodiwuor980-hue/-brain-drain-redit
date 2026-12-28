// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCommentTree } from "@/lib/comment-tree";
import type { Comment } from "@/lib/types";
import { CommentThread } from "./CommentThread";

const state = vi.hoisted(() => ({ comments: [] as unknown[] }));
vi.mock("@/hooks/use-comments", () => ({
  useComments: () => ({
    comments: state.comments, isLoadingComments: false, isCommentsError: false,
    refetchComments: vi.fn(), hasMoreComments: false, isLoadingMoreComments: false,
    loadMoreComments: vi.fn(), buildCommentTree, addComment: vi.fn(), pinReply: vi.fn(),
    editComment: vi.fn(), deleteComment: vi.fn(),
  }),
}));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: { uid: "me", displayName: "Me" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const comment = (over: Partial<Comment>): Comment => ({
  id: "a", postId: "p", parentId: null, content: "first", authorName: "Amina",
  reactions: {}, createdAt: 1, deliveryState: "shared", ...over,
} as Comment);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const render = async () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<CommentThread postId="p" />));
};
const replyBox = () => host.querySelector<HTMLTextAreaElement>('textarea[placeholder="Reply..."]');
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

vi.mock("@/hooks/use-mention-candidates", () => ({
  useMentionCandidates: () => ({ people: [], tags: [], isSearchingUsers: false, canSearchRemoteDirectory: false }),
}));

describe("comment thread", () => {
  it("keeps the same reply box while someone types in it", async () => {
    state.comments = [comment({})];
    await render();
    await act(async () => host.querySelector("svg.lucide-message-circle")!.closest("button")!.click());
    const box = replyBox()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "h");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(replyBox()).toBe(box);
    expect(box.value).toBe("h");
  });
});
