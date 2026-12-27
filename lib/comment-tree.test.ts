import { describe, expect, it } from "vitest";
import type { Comment } from "./types";
import { buildCommentTree } from "./comment-tree";

function comment(id: string, parentId: string | null, createdAt: number): Comment {
  return {
    id,
    postId: "post-1",
    parentId,
    authorName: id,
    authorId: `author-${id}`,
    content: `content-${id}`,
    reactions: {},
    createdAt,
  };
}

describe("paginated comment tree", () => {
  it("keeps a reply marked as a reply when its parent belongs to an older page", () => {
    const firstPage = buildCommentTree([
      comment("reply-1", "root-1", 3),
      comment("root-2", null, 2),
    ]);

    expect(firstPage.map((node) => node.id)).toEqual(["reply-1", "root-2"]);
    expect(firstPage[0].isOrphanedReply).toBe(true);
    expect(firstPage[0].parentId).toBe("root-1");

    const mergedPages = buildCommentTree([
      comment("reply-1", "root-1", 3),
      comment("root-2", null, 2),
      comment("root-1", null, 1),
    ]);
    const root = mergedPages.find((node) => node.id === "root-1");
    expect(root?.isOrphanedReply).toBe(false);
    expect(root?.children.map((child) => child.id)).toEqual(["reply-1"]);
  });

  it("marks only genuinely missing ancestors and sorts sibling replies consistently", () => {
    const tree = buildCommentTree([
      comment("reply-new", "root", 5),
      comment("root", null, 1),
      comment("reply-old", "root", 2),
      comment("missing-parent-reply", "not-loaded", 4),
    ]);
    const root = tree.find((node) => node.id === "root");
    expect(root?.children.map((child) => child.id)).toEqual(["reply-new", "reply-old"]);
    expect(root?.isOrphanedReply).toBe(false);
    expect(tree.find((node) => node.id === "missing-parent-reply")?.isOrphanedReply).toBe(true);
  });

  it("does not duplicate repeated IDs when page merges overlap", () => {
    const tree = buildCommentTree([
      comment("root", null, 1),
      comment("root", null, 1),
      comment("reply", "root", 2),
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0].children.map((child) => child.id)).toEqual(["reply"]);
  });

  it("surfaces a self-referencing parent pointer instead of dropping the comment", () => {
    const tree = buildCommentTree([comment("corrupt", "corrupt", 1)]);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe("corrupt");
    expect(tree[0].isOrphanedReply).toBe(true);
  });
});

it("replies whose parents form a loop stay visible", () => {
  const comment = (id: string, parentId: string) => ({ id, parentId, createdAt: 1 }) as never;
  const ids: string[] = [];
  const walk = (nodes: ReturnType<typeof buildCommentTree>) => nodes.forEach((n) => { ids.push(n.id); walk(n.children); });
  walk(buildCommentTree([comment("a", "b"), comment("b", "a"), comment("c", "a")]));
  expect(ids.sort()).toEqual(["a", "b", "c"]);
});
