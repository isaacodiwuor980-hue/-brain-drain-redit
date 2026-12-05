import type { Comment } from "./types";

/**
 * Merge authoritative shared comments with explicitly owner-scoped legacy
 * device comments. Shared IDs always win; confidential/device-private
 * comments never cross into the shared thread.
 */
export function mergeCommentSources(
  sharedComments: readonly Comment[],
  localComments: readonly Comment[],
  ownerId: string | null,
): Comment[] {
  const shared = sharedComments.map((comment) => ({
    ...comment,
    deliveryState: "shared" as const,
    reactions: {},
    isConfidential: false,
  }));
  const sharedIds = new Set(shared.map((comment) => comment.id));
  const deviceOnly = ownerId
    ? localComments.filter((comment) =>
        comment.localOwnerId === ownerId &&
        comment.isConfidential !== true &&
        !sharedIds.has(comment.id),
      )
    : [];
  return [...shared, ...deviceOnly].sort((a, b) => a.createdAt - b.createdAt);
}
