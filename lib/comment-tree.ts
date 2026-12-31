import type { Comment } from "./types";

export interface CommentWithChildren extends Comment {
  children: CommentWithChildren[];
  /**
   * True when this reply's parent is outside the currently loaded keyset page.
   * It is shown as a reply with missing context, not silently treated as a root.
   */
  isOrphanedReply: boolean;
}

/** Build a stable visible tree from one or more comment pages. */
export function buildCommentTree(sourceComments: readonly Comment[]): CommentWithChildren[] {
  const commentMap = new Map<string, CommentWithChildren>();
  const roots: CommentWithChildren[] = [];

  for (const comment of sourceComments) {
    if (!commentMap.has(comment.id)) {
      commentMap.set(comment.id, {
        ...comment,
        children: [],
        isOrphanedReply: false,
      });
    }
  }

  for (const node of commentMap.values()) {
    // Self-referencing parent pointers are corrupt; surface as an orphaned root
    // instead of letting the node disappear from the tree.
    if (node.parentId && node.parentId !== node.id && commentMap.has(node.parentId)) {
      commentMap.get(node.parentId)!.children.push(node);
    } else {
      node.isOrphanedReply = Boolean(node.parentId);
      roots.push(node);
    }
  }

  // Parent pointers that form a loop are reachable from no root. Cut each loop
  // at one reply so none of them silently disappears.
  const reached = new Set<CommentWithChildren>();
  const walk = (node: CommentWithChildren) => {
    reached.add(node);
    node.children.forEach(walk);
  };
  roots.forEach(walk);
  for (const node of commentMap.values()) {
    if (reached.has(node)) continue;
    let top = node;
    const seen = new Set<CommentWithChildren>();
    while (!seen.has(top)) {
      seen.add(top);
      top = commentMap.get(top.parentId!)!;
    }
    const parent = commentMap.get(top.parentId!)!;
    parent.children = parent.children.filter((child) => child !== top);
    top.isOrphanedReply = true;
    roots.push(top);
    walk(top);
  }

  const sortNodes = (nodes: CommentWithChildren[]) => {
    nodes.sort((a, b) => {
      if (!!a.isPinned !== !!b.isPinned) return a.isPinned ? -1 : 1;
      return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
    });
    nodes.forEach((node) => sortNodes(node.children));
  };
  sortNodes(roots);

  return roots;
}
