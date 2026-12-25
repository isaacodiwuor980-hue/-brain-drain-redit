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
