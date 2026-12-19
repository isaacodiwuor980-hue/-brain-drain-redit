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

  // Break any mutual parentId cycles (e.g. A -> B -> A) so corrupted records
  // stay visible as orphaned replies instead of being silently dropped.
  const reachable = new Set<string>();
  const markReachable = (start: CommentWithChildren) => {
    const stack: CommentWithChildren[] = [start];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (reachable.has(current.id)) continue;
      reachable.add(current.id);
      for (const child of current.children) {
        if (!reachable.has(child.id)) stack.push(child);
      }
    }
  };
  for (const root of roots) markReachable(root);

  if (reachable.size < commentMap.size) {
    for (const node of commentMap.values()) {
      if (reachable.has(node.id)) continue;
      if (node.parentId && commentMap.has(node.parentId)) {
        const parent = commentMap.get(node.parentId)!;
        parent.children = parent.children.filter((child) => child.id !== node.id);
      }
      node.isOrphanedReply = true;
      roots.push(node);
      markReachable(node);
    }
  }

  // Iterative sort prevents call-stack overflow on deeply nested threads.
  const compareNodes = (a: CommentWithChildren, b: CommentWithChildren) => {
    if (!!a.isPinned !== !!b.isPinned) return a.isPinned ? -1 : 1;
    return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
  };
  const sortStack: CommentWithChildren[][] = [roots];
  while (sortStack.length > 0) {
    const nodes = sortStack.pop()!;
    nodes.sort(compareNodes);
    for (const node of nodes) {
      if (node.children.length > 0) sortStack.push(node.children);
    }
  }

  return roots;
}
