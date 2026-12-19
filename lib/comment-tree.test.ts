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

  it("preserves comments involved in self-cycles and mutual cycles as orphaned replies", () => {
    const selfCycle = buildCommentTree([
      comment("self", "self", 2),
      comment("root", null, 1),
    ]);
    expect(selfCycle.map((n) => n.id)).toEqual(["self", "root"]);
    expect(selfCycle[0].isOrphanedReply).toBe(true);

    const mutual = buildCommentTree([
      comment("a", "b", 1),
      comment("b", "a", 2),
      comment("root", null, 3),
    ]);
    const flattenIds = (nodes: typeof mutual): string[] => {
      const ids: string[] = [];
      const stack = [...nodes];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        ids.push(cur.id);
        stack.push(...cur.children);
      }
      return ids.sort();
    };
    expect(flattenIds(mutual)).toEqual(["a", "b", "root"]);

    const threeWay = buildCommentTree([
      comment("a", "b", 1),
      comment("b", "c", 2),
      comment("c", "a", 3),
    ]);
    expect(flattenIds(threeWay)).toEqual(["a", "b", "c"]);
    expect(threeWay.some((n) => n.isOrphanedReply)).toBe(true);
  });

  it("sorts deeply nested threads iteratively without stack overflow", () => {
    const depth = 10_000;
    const chain = Array.from({ length: depth }, (_, i) =>
      comment(`c-${i}`, i === 0 ? null : `c-${i - 1}`, i),
    );
    const tree = buildCommentTree(chain);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe("c-0");
  });
});
